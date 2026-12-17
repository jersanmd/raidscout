import { supabase, getCurrentServerId, getCurrentViewerKey } from "@/shared/api/client";
import { writeAuditEntry, AuditAction } from "@/entities/audit/audit";
import type { Member } from "@/shared/types";

import { tr } from "@/shared/i18n";
// ── Members ─────────────────────────────────────────────────

export async function fetchMembers(serverId?: string | null, opts?: { includeInactive?: boolean }): Promise<Member[]> {
  const sid = serverId ?? getCurrentServerId();
  if (!sid) return [];

  const all: Member[] = [];
  const pageSize = 1000;
  let page = 0;

  while (true) {
    let query = supabase.from("members").select("*").order("name")
      .range(page * pageSize, (page + 1) * pageSize - 1);
    if (sid) query = query.eq("server_id", sid);
    if (!opts?.includeInactive) query = query.eq("is_active", true);
    const { data, error } = await query;
    if (error) throw error;
    if (!data || data.length === 0) break;
    all.push(...(data as Member[]));
    if (data.length < pageSize) break;
    page++;
  }

  return all;
}

export async function upsertMember(name: string, guildId?: string | null, combatPower?: number | null, memberClass?: string | null, guildName?: string): Promise<Member> {
  const trimmed = name.trim();

  // Prefer direct upsert when user has a valid session
  const { data: { session } } = await supabase.auth.getSession();
  if (session?.user) {
    const { data: existing } = await supabase
      .from("members")
      .select("*")
      .eq("name", trimmed)
      .eq("server_id", getCurrentServerId())
      .maybeSingle();

    if (existing) return existing as Member;

    const { data, error } = await supabase
      .from("members")
      .insert({ name: trimmed, server_id: getCurrentServerId(), guild_id: guildId || null, combat_power: combatPower ?? null, class: memberClass ?? null })
      .select()
      .single();

    if (error) throw error;
    writeAuditEntry({ action: AuditAction.MEMBER_ADD, server_id: getCurrentServerId()!, target_id: data.id, details: { member_name: trimmed, class: memberClass, cp: combatPower, guild_name: guildName } });
    return data as Member;
  }

  // Fall back to viewer RPC
  const viewerKey = getCurrentViewerKey();
  if (viewerKey) {
    const { data, error } = await supabase
      .rpc("viewer_upsert_member", {
        p_name: trimmed,
        p_server_id: getCurrentServerId(),
        p_viewer_key: viewerKey,
      });
    if (error) throw error;
    const member = (data as any[])[0] as Member;
    if (member && getCurrentServerId()) writeAuditEntry({ action: AuditAction.MEMBER_ADD, server_id: getCurrentServerId()!, target_id: member.id, details: { member_name: trimmed, class: memberClass, cp: combatPower, guild_name: guildName } });
    return member;
  }

  throw new Error(tr("Not authenticated"));
}

export async function bulkAddMembers(names: string[], guildId?: string | null, guildName?: string): Promise<number> {
  const sid = getCurrentServerId();
  const rows = names.map((name) => ({
    name: name.trim(),
    server_id: sid,
    guild_id: guildId || null,
  }));

  const { data: { session } } = await supabase.auth.getSession();
  if (session?.user) {
    const { data, error } = await supabase
      .from("members")
      .insert(rows)
      .select("id");
    if (error) throw error;
    const count = data?.length ?? 0;
    if (sid) writeAuditEntry({ action: AuditAction.MEMBER_BULK_ADD, server_id: sid, details: { count, names: rows.map(r => r.name), guild_name: guildName } });
    return count;
  }

  // Viewer fallback — insert one at a time via RPC
  const viewerKey = getCurrentViewerKey();
  if (viewerKey) {
    let added = 0;
    for (const row of rows) {
      try {
        await supabase.rpc("viewer_upsert_member", {
          p_name: row.name,
          p_server_id: sid,
          p_viewer_key: viewerKey,
          p_guild_id: row.guild_id,
        });
        added++;
      } catch { /* skip duplicates */ }
    }
    return added;
  }

  throw new Error(tr("Not authenticated"));
}

export async function updateMemberName(id: string, name: string, oldName?: string): Promise<void> {
  const { error } = await supabase
    .from("members")
    .update({ name: name.trim() })
    .eq("id", id);

  if (error) throw error;
  const sid = getCurrentServerId();
  if (sid) writeAuditEntry({ action: AuditAction.MEMBER_NAME_EDIT, server_id: sid, target_id: id, details: { old_name: oldName || id, new_name: name.trim() } });
}

export async function deleteMember(id: string, serverId?: string, memberName?: string): Promise<void> {
  const { error } = await supabase.from("members").delete().eq("id", id);
  if (error) throw error;
  if (serverId) writeAuditEntry({ action: AuditAction.MEMBER_REMOVE, server_id: serverId, target_id: id, details: { member_name: memberName || id } });
}
