import { supabase, supabaseUrl, supabaseKey, getCurrentServerId, getCurrentViewerKey, functionToken } from "@/shared/api/client";
import { writeAuditEntry, AuditAction } from "@/entities/audit/audit";
import type { AttendanceRecord } from "@/shared/types";

import { tr } from "@/shared/i18n";
// ── Attendance ──────────────────────────────────────────────

export async function fetchAttendanceForDeath(deathRecordId: string): Promise<AttendanceRecord[]> {
  const sid = getCurrentServerId();

  // Try edge function first (bypasses RLS for viewers)
  try {
    const resp = await fetch(`${supabaseUrl}/functions/v1/get-attendance`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${await functionToken()}`,
        "apikey": supabaseKey,
      },
      body: JSON.stringify({ death_record_ids: [deathRecordId], server_id: sid }),
    });
    if (resp.ok) return await resp.json();
  } catch (err) { console.error("[attendance] edge function fetch failed, falling back to direct query:", err); }

  // Fallback: direct query (works for authenticated users)
  const { data, error } = await supabase
    .from("attendance_records")
    .select("*")
    .eq("death_record_id", deathRecordId);

  if (error) throw error;
  return data as AttendanceRecord[];
}

export async function addAttendance(
  deathRecordId: string,
  memberId: string,
  memberName?: string,
  bossName?: string
): Promise<AttendanceRecord> {
  const sid = getCurrentServerId();
  const { data: { session } } = await supabase.auth.getSession();

  // Auto-resolve names from DB when not provided (for audit readability)
  if (!memberName || !bossName) {
    try {
      const [memRes, drRes] = await Promise.all([
        !memberName ? supabase.from("members").select("name").eq("id", memberId).single() : Promise.resolve(null),
        !bossName ? supabase.from("death_records").select("boss_id").eq("id", deathRecordId).single() : Promise.resolve(null),
      ]);
      if (!memberName && memRes?.data) memberName = (memRes.data as any).name;
      if (!bossName && drRes?.data) {
        const bid = (drRes.data as any).boss_id;
        if (bid) {
          const { data: b } = await supabase.from("bosses").select("name").eq("id", bid).single();
          if (b) bossName = (b as any).name;
        }
      }
    } catch { /* non-critical */ }
  }

  // Fetch death time for audit detail (store as ISO, UI formats with server timezone)
  let deathTime: string | undefined;
  try {
    const { data: dr } = await supabase.from("death_records").select("death_time").eq("id", deathRecordId).single();
    if (dr && (dr as any).death_time) deathTime = (dr as any).death_time;
  } catch { /* non-critical */ }
  if (session?.user) {
    const { data, error } = await supabase
      .from("attendance_records")
      .upsert({
        death_record_id: deathRecordId,
        member_id: memberId,
        server_id: sid,
      }, { onConflict: "death_record_id,member_id" })
      .select()
      .single();
    if (error) throw error;
    writeAuditEntry({ action: AuditAction.ATTENDANCE_ADD, server_id: sid!, target_id: deathRecordId, details: { member_name: memberName || memberId, boss_name: bossName || deathRecordId, death_time: deathTime } });
    return data as AttendanceRecord;
  }

  const viewerKey = getCurrentViewerKey();
  if (viewerKey) {
    const { data, error } = await supabase
      .rpc("viewer_add_attendance", {
        p_death_record_id: deathRecordId,
        p_member_id: memberId,
        p_viewer_key: viewerKey,
      });
    if (error) throw error;
    writeAuditEntry({ action: AuditAction.ATTENDANCE_ADD, server_id: sid!, target_id: deathRecordId, details: { member_name: memberName || memberId, boss_name: bossName || deathRecordId, death_time: deathTime }, viewer_key: viewerKey });
    return (data as any[])[0] as AttendanceRecord;
  }

  throw new Error(tr("Not authenticated"));
}

export async function removeAttendance(attendanceId: string, memberName?: string, bossName?: string): Promise<void> {
  const sid = getCurrentServerId();
  const { data: { session } } = await supabase.auth.getSession();
  // Fetch death time for audit detail (look up via attendance record, store as ISO)
  let deathTime: string | undefined;
  try {
    const { data: att } = await supabase.from("attendance_records").select("death_record_id").eq("id", attendanceId).single();
    if (att) {
      const { data: dr } = await supabase.from("death_records").select("death_time").eq("id", (att as any).death_record_id).single();
      if (dr && (dr as any).death_time) deathTime = (dr as any).death_time;
    }
  } catch { /* non-critical */ }
  if (session?.user) {
    const { error } = await supabase
      .from("attendance_records")
      .delete()
      .eq("id", attendanceId);
    if (error) throw error;
    writeAuditEntry({ action: AuditAction.ATTENDANCE_REMOVE, server_id: sid!, target_id: attendanceId, details: { member_name: memberName || "Unknown", boss_name: bossName || "Unknown", death_time: deathTime } });
    return;
  }

  const viewerKey = getCurrentViewerKey();
  if (viewerKey) {
    const { error } = await supabase
      .rpc("viewer_remove_attendance", {
        p_attendance_id: attendanceId,
        p_viewer_key: viewerKey,
      });
    if (error) throw error;
    writeAuditEntry({ action: AuditAction.ATTENDANCE_REMOVE, server_id: sid!, target_id: attendanceId, details: { member_name: memberName || "Unknown", boss_name: bossName || "Unknown", death_time: deathTime }, viewer_key: viewerKey });
    return;
  }

  throw new Error(tr("Not authenticated"));
}

export async function clearAllData(): Promise<void> {
  const { error: attErr } = await supabase
    .from("attendance_records")
    .delete()
    .neq("id", "00000000-0000-0000-0000-000000000000");
  if (attErr) throw attErr;

  const { error: drErr } = await supabase
    .from("death_records")
    .delete()
    .neq("id", "00000000-0000-0000-0000-000000000000");
  if (drErr) throw drErr;

  const { error: memErr } = await supabase
    .from("members")
    .delete()
    .neq("id", "00000000-0000-0000-0000-000000000000");
  if (memErr) throw memErr;
}

/**
 * Copy all attendance records from one death record to another.
 * Skips members that already have attendance on the target.
 * Returns the number of records copied.
 */
/** Party leaders a copy should carry over: the source's per-guild leader map
 *  filtered down to guilds the target has no leader for. Never overwrites a
 *  leader someone set on the target deliberately. Pure — unit tested. */
export function mergePartyLeaders(
  source: Record<string, string> | null | undefined,
  target: Record<string, string> | null | undefined,
): Record<string, string> {
  const add: Record<string, string> = {};
  for (const [guildId, memberId] of Object.entries(source ?? {})) {
    if (memberId && !(target ?? {})[guildId]) add[guildId] = memberId;
  }
  return add;
}

export async function copyAttendanceToDeath(
  sourceDeathRecordId: string,
  targetDeathRecordId: string,
): Promise<{ copied: number; skipped: number; leadersCopied: number }> {
  const sid = getCurrentServerId();

  // Fetch source attendance
  const sourceAttendance = await fetchAttendanceForDeath(sourceDeathRecordId);
  if (!sourceAttendance.length) return { copied: 0, skipped: 0, leadersCopied: 0 };

  // Fetch existing target attendance to avoid duplicates
  const targetAttendance = await fetchAttendanceForDeath(targetDeathRecordId);
  const existingMemberIds = new Set(targetAttendance.map(a => a.member_id));

  // Filter out members already on target
  const toInsert = sourceAttendance.filter(a => !existingMemberIds.has(a.member_id));
  const skipped = sourceAttendance.length - toInsert.length;

  const rows = toInsert.map(a => ({
    death_record_id: targetDeathRecordId,
    member_id: a.member_id,
    server_id: sid,
  }));

  const { data: { session } } = await supabase.auth.getSession();

  // Fetch boss names, death times (audit) and party-leader maps (carried over
  // below — the leader lives on the death record, not on attendance rows).
  let sourceBoss = sourceDeathRecordId, targetBoss = targetDeathRecordId, sourceTime = "", targetTime = "";
  let sourceLeaders: Record<string, string> = {}, targetLeaders: Record<string, string> = {};
  try {
    const { data: drs } = await supabase.from("death_records").select("id,death_time,boss_id,party_leaders,bosses(name)").in("id", [sourceDeathRecordId, targetDeathRecordId]);
    for (const dr of (drs || [])) {
      const bossName = (dr as any).bosses?.name || "?";
      const dt = (dr as any).death_time ? new Date((dr as any).death_time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
      if (dr.id === sourceDeathRecordId) { sourceBoss = bossName; sourceTime = dt; sourceLeaders = (dr as any).party_leaders ?? {}; }
      if (dr.id === targetDeathRecordId) { targetBoss = bossName; targetTime = dt; targetLeaders = (dr as any).party_leaders ?? {}; }
    }
  } catch { /* non-critical */ }

  if (session?.user) {
    if (rows.length) {
      const { error } = await supabase
        .from("attendance_records")
        .insert(rows);
      if (error) throw error;
    }

    // Carry the source's party leaders onto the target death record, filling
    // only guilds with no leader yet. Runs even when every member was skipped
    // (a re-copy after a partial state should still complete the leaders).
    // Non-critical: a failure here must not undo a successful attendance copy.
    let leadersCopied = 0;
    const leadersToAdd = mergePartyLeaders(sourceLeaders, targetLeaders);
    if (Object.keys(leadersToAdd).length) {
      try {
        const { error: leaderErr } = await supabase
          .from("death_records")
          .update({ party_leaders: { ...targetLeaders, ...leadersToAdd } })
          .eq("id", targetDeathRecordId);
        if (!leaderErr) leadersCopied = Object.keys(leadersToAdd).length;
      } catch { /* non-critical */ }
    }

    writeAuditEntry({ action: AuditAction.ATTENDANCE_COPY, server_id: sid!, details: { copied: rows.length, skipped, party_leaders_copied: leadersCopied, from_boss: sourceBoss, from_time: sourceTime, to_boss: targetBoss, to_time: targetTime } });
    return { copied: rows.length, skipped, leadersCopied };
  }

  if (!rows.length) return { copied: 0, skipped, leadersCopied: 0 };

  const viewerKey = getCurrentViewerKey();
  if (viewerKey) {
    // Insert one at a time via viewer RPC (there's no bulk viewer RPC).
    // Viewers cannot update death_records, so party leaders are not carried
    // over on this path — in practice the copy UI is staff-only anyway.
    let copied = 0;
    for (const r of rows) {
      const { error } = await supabase
        .rpc("viewer_add_attendance", {
          p_death_record_id: r.death_record_id,
          p_member_id: r.member_id,
          p_viewer_key: viewerKey,
        });
      if (!error) copied++;
    }
    writeAuditEntry({ action: AuditAction.ATTENDANCE_COPY, server_id: sid!, details: { copied, skipped: rows.length - copied, from_boss: sourceBoss, from_time: sourceTime, to_boss: targetBoss, to_time: targetTime }, viewer_key: viewerKey });
    return { copied, skipped: rows.length - copied, leadersCopied: 0 };
  }

  throw new Error(tr("Not authenticated"));
}
