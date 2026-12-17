import { supabase, getCurrentServerId } from "@/shared/api/client";
import { writeAuditEntry, AuditAction } from "@/entities/audit/audit";
import type { Guild, BossAssist } from "@/shared/types";

// ── Guilds ──────────────────────────────────────────────────

export async function fetchGuilds(serverId?: string | null): Promise<Guild[]> {
  const sid = serverId ?? getCurrentServerId();
  if (!sid) return [];
  const { data, error } = await supabase
    .from("guilds")
    .select("*")
    .eq("server_id", sid)
    .order("name");
  if (error) throw error;
  return data as Guild[];
}

export async function createGuild(name: string, serverId: string): Promise<Guild> {
  const { data, error } = await supabase
    .from("guilds")
    .insert({ name: name.trim(), server_id: serverId })
    .select()
    .single();
  if (error) throw error;
  return data as Guild;
}

export async function updateGuildName(id: string, name: string): Promise<void> {
  const { error } = await supabase
    .from("guilds")
    .update({ name: name.trim() })
    .eq("id", id);
  if (error) throw error;
}

export async function deleteGuild(id: string): Promise<void> {
  const { error } = await supabase.from("guilds").delete().eq("id", id);
  if (error) throw error;
}

export async function setMemberGuild(memberId: string, guildId: string | null, memberName?: string, oldGuild?: string, newGuild?: string): Promise<void> {
  const { error } = await supabase
    .from("members")
    .update({ guild_id: guildId })
    .eq("id", memberId);
  if (error) throw error;
  const sid = getCurrentServerId();
  if (sid) writeAuditEntry({ action: AuditAction.MEMBER_GUILD_CHANGE, server_id: sid, target_id: memberId, details: { member_name: memberName || memberId, old_guild: oldGuild || "(none)", new_guild: newGuild || "(none)" } });
}

// ── Boss Assists ────────────────────────────────────────────

export async function fetchBossAssists(serverId?: string | null): Promise<BossAssist[]> {
  const sid = serverId ?? getCurrentServerId();
  if (!sid) return [];
  const { data, error } = await supabase
    .from("boss_assists")
    .select("*")
    .eq("server_id", sid);
  if (error) throw error;
  return (data || []) as BossAssist[];
}

export async function toggleBossAssist(
  bossId: string,
  ownerGuildId: string,
  assistantGuildId: string,
  serverId: string,
): Promise<boolean> {
  // .maybeSingle() ERRORS when more than one row matches. The old code
  // destructured only `data` and dropped the error, so once duplicate rows
  // existed every click read "no assist yet" and inserted another duplicate —
  // including clicks on the × meant to remove one. Read with limit(1) instead,
  // and check errors.
  const { data: existing, error: readError } = await supabase
    .from("boss_assists")
    .select("id")
    .eq("boss_id", bossId)
    .eq("owner_guild_id", ownerGuildId)
    .eq("assistant_guild_id", assistantGuildId)
    .limit(1);
  if (readError) throw readError;

  if (existing?.length) {
    // Delete by the composite key, not a single id: one click also clears any
    // stray duplicates left from before the unique constraint existed.
    const { error } = await supabase
      .from("boss_assists")
      .delete()
      .eq("boss_id", bossId)
      .eq("owner_guild_id", ownerGuildId)
      .eq("assistant_guild_id", assistantGuildId);
    if (error) throw error;
    return false;
  }

  const { error } = await supabase
    .from("boss_assists")
    .insert({ boss_id: bossId, owner_guild_id: ownerGuildId, assistant_guild_id: assistantGuildId, server_id: serverId });
  // 23505 = the unique constraint caught a concurrent insert of the same pair.
  // The assist exists, which is what this branch wanted — not an error.
  if (error && error.code !== "23505") throw error;
  return true;
}
