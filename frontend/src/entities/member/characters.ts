import { supabase } from "@/shared/api/client";
import { tr } from "@/shared/i18n";
import { writeAuditEntry, AuditAction } from "@/entities/audit/audit";
import type { Subclass } from "@/shared/lib/l2Classes";

// ── Characters and constant parties ─────────────────────────
// set_member_character: a player edits the character linked to their account, the clan's owner
// and officers anyone's. Party changes are for the owner and officers only (checked in the DB).

export interface RosterMember {
  id: string;
  name: string;
  class: string | null;
  level: number | null;
  subclasses: Subclass[];
  character_updated_at: string | null;
  user_id: string | null;
  guild_id: string | null;
  avatar_path?: string | null;
}

export interface PartyRow {
  id: string;
  name: string;
  leader_id: string | null;
  guild_id: string | null;
  boss_id: string | null;
  activity_id: string | null;
  created_at: string;
  member_ids: string[];
}

function friendly(error: any): Error {
  const hint = error?.hint ?? "";
  const msg = error?.message ?? String(error);
  if (hint === "party_full") return new Error(tr("The party is full: 12 members at most."));
  if (hint === "party_leader_not_member") return new Error(tr("The leader must be in the party."));
  if (hint === "party_name") return new Error(tr("Party name must be 1 to 40 characters."));
  if (hint === "party_name_taken" || error?.code === "23505") return new Error(tr("A party with this name already exists."));
  if (hint === "character_level") return new Error(tr("Level must be from 1 to 99."));
  if (hint === "character_subclasses") return new Error(tr("At most 3 subclasses."));
  if (hint === "character_class") return new Error(tr("Class name is too long."));
  if (/Staff access required/.test(msg)) return new Error(tr("Only the clan leader and officers can do this."));
  return new Error(msg);
}

export async function fetchRoster(serverId: string): Promise<RosterMember[]> {
  const { data, error } = await supabase.from("members")
    .select("id, name, class, level, subclasses, character_updated_at, user_id, guild_id")
    .eq("server_id", serverId).eq("is_active", true).order("name");
  if (error) throw error;
  return ((data || []) as any[]).map(m => ({ ...m, subclasses: Array.isArray(m.subclasses) ? m.subclasses : [] }));
}

export async function fetchParties(serverId: string): Promise<PartyRow[]> {
  const { data: parties, error } = await supabase.from("static_parties")
    .select("id, name, leader_id, guild_id, boss_id, activity_id, created_at")
    .eq("server_id", serverId).order("created_at");
  if (error) throw error;
  const ids = (parties || []).map((p: any) => p.id);
  const members: Record<string, string[]> = {};
  if (ids.length) {
    const { data: rows, error: e2 } = await supabase.from("static_party_members").select("party_id, member_id").in("party_id", ids);
    if (e2) throw e2;
    for (const r of (rows || []) as any[]) (members[r.party_id] ??= []).push(r.member_id);
  }
  return ((parties || []) as any[]).map(p => ({ ...p, member_ids: members[p.id] ?? [] }));
}

/** Names for the audit log entry; the change itself goes by ids. */
export interface AuditNames { serverId: string; memberName?: string; partyName?: string }

const audit = (a: AuditNames | undefined, action: string, target: string, details: Record<string, any>) => {
  if (a?.serverId) writeAuditEntry({ action, server_id: a.serverId, target_id: target, details });
};

export async function setMemberCharacter(memberId: string, cls: string | null, level: number | null, subclasses: Subclass[], names?: AuditNames): Promise<void> {
  const subs = subclasses.filter(s => s.class);
  const { error } = await supabase.rpc("set_member_character", {
    p_member_id: memberId,
    p_class: cls ?? "",
    p_level: level as any,
    p_subclasses: subs as any,
  });
  if (error) throw friendly(error);
  audit(names, AuditAction.MEMBER_CLASS_SET, memberId, {
    member_name: names?.memberName, class: cls || "none", level: level ?? "—",
    subclasses: subs.map(s => `${s.class} ${s.level ?? "?"}`).join(", ") || "—",
  });
}

export async function createStaticParty(serverId: string, name: string): Promise<string> {
  const { data, error } = await supabase.rpc("create_static_party", { p_server_id: serverId, p_name: name.trim() });
  if (error) throw friendly(error);
  audit({ serverId }, AuditAction.PARTY_CREATE, data as string, { party_name: name.trim() });
  return data as string;
}

export async function renameStaticParty(partyId: string, name: string): Promise<void> {
  const { error } = await supabase.rpc("rename_static_party", { p_party_id: partyId, p_name: name });
  if (error) throw friendly(error);
}

export async function deleteStaticParty(partyId: string, names?: AuditNames): Promise<void> {
  const { error } = await supabase.rpc("delete_static_party", { p_party_id: partyId });
  if (error) throw friendly(error);
  audit(names, AuditAction.PARTY_DELETE, partyId, { party_name: names?.partyName });
}

export async function putInParty(partyId: string, memberId: string, names?: AuditNames): Promise<void> {
  const { error } = await supabase.rpc("add_member_to_party", { p_party_id: partyId, p_member_id: memberId });
  if (error) throw friendly(error);
  audit(names, AuditAction.PARTY_MEMBER_ADD, partyId, { member_name: names?.memberName, party_name: names?.partyName });
}

export async function takeOutOfParty(memberId: string, names?: AuditNames): Promise<void> {
  const { error } = await supabase.rpc("remove_member_from_party", { p_member_id: memberId });
  if (error) throw friendly(error);
  audit(names, AuditAction.PARTY_MEMBER_REMOVE, memberId, { member_name: names?.memberName, party_name: names?.partyName });
}

export async function setPartyLeader(partyId: string, memberId: string | null, names?: AuditNames): Promise<void> {
  const { error } = await supabase.rpc("set_party_leader", { p_party_id: partyId, p_member_id: memberId as any });
  if (error) throw friendly(error);
  audit(names, AuditAction.PARTY_LEADERS_SET, partyId, { party_name: names?.partyName, leaders: names?.memberName ?? "—" });
}
