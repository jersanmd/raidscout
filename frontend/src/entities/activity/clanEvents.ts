import { supabase } from "@/shared/api/client";
import { SELF_HOSTED } from "@/shared/config/selfHosted";
import type { ClanEvent } from "@/shared/lib/attendanceRate";

// ── The clan's events ───────────────────────────────────────
// A clan's events are the boss kills it owns or assisted on and the activities it takes part in.
// On a self-hosted site a kill or activity that no clan owns belongs to every clan of the site:
// with one clan, nobody has to assign each kill to it for attendance to count. A member who is
// in no clan there is measured against every event of the site.

const PAGE = 1000;

async function eventSources(serverId: string, guildId: string | null): Promise<{ killFilter: string | null; activityIds: string[] }> {
  if (!guildId) {
    if (!SELF_HOSTED) return { killFilter: "id.is.null", activityIds: [] };
    const { data: acts } = await supabase.from("activities").select("id").eq("server_id", serverId);
    return { killFilter: null, activityIds: (acts || []).map((a: any) => a.id as string) };
  }
  const [{ data: assists }, { data: links }, { data: acts }] = await Promise.all([
    supabase.from("boss_assists").select("boss_id").eq("assistant_guild_id", guildId),
    supabase.from("activity_guilds").select("activity_id, guild_id, activities!inner(server_id)").eq("activities.server_id", serverId),
    SELF_HOSTED ? supabase.from("activities").select("id").eq("server_id", serverId) : Promise.resolve({ data: [] as { id: string }[] }),
  ]);
  const assistBosses = [...new Set((assists || []).map((a: any) => a.boss_id as string))];
  const killFilter = [
    `owner_guild_id.eq.${guildId}`,
    SELF_HOSTED ? "owner_guild_id.is.null" : null,
    assistBosses.length ? `boss_id.in.(${assistBosses.join(",")})` : null,
  ].filter(Boolean).join(",");

  const linked = new Set<string>(), mine = new Set<string>();
  for (const l of (links || []) as any[]) {
    linked.add(l.activity_id);
    if (l.guild_id === guildId) mine.add(l.activity_id);
  }
  if (SELF_HOSTED) for (const a of (acts || []) as any[]) if (!linked.has(a.id)) mine.add(a.id);
  return { killFilter, activityIds: [...mine] };
}

const kills = (select: string, opts: { count?: "exact"; head?: boolean } | undefined, serverId: string, since: string, killFilter: string | null) => {
  const q = supabase.from("death_records").select(select, opts).eq("server_id", serverId).gte("death_time", since);
  return killFilter ? q.or(killFilter) : q;
};

/** How many events the clan had since `since` (ISO). `guildId` null: the member is in no clan. */
export async function countClanEvents(serverId: string, guildId: string | null, since: string): Promise<number> {
  const { killFilter, activityIds } = await eventSources(serverId, guildId);
  const [{ count: killCount }, acts] = await Promise.all([
    kills("*", { count: "exact", head: true }, serverId, since, killFilter),
    activityIds.length
      ? supabase.from("activity_instances").select("*", { count: "exact", head: true })
          .in("activity_id", activityIds).gte("end_time", since)
      : Promise.resolve({ count: 0 }),
  ]);
  return (killCount ?? 0) + (acts.count ?? 0);
}

/** The clan's events since `since` (ISO), each with its id and time. `guildId` null: the member is in no clan. */
export async function fetchClanEvents(serverId: string, guildId: string | null, since: string): Promise<ClanEvent[]> {
  const { killFilter, activityIds } = await eventSources(serverId, guildId);
  const out: ClanEvent[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await kills("id, death_time", undefined, serverId, since, killFilter)
      .order("death_time").order("id").range(from, from + PAGE - 1);
    if (error) throw error;
    for (const d of (data || []) as any[]) out.push({ id: d.id, time: new Date(d.death_time).getTime() });
    if (!data || data.length < PAGE) break;
  }
  if (activityIds.length) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase.from("activity_instances").select("id, end_time")
        .in("activity_id", activityIds).gte("end_time", since)
        .order("end_time").order("id").range(from, from + PAGE - 1);
      if (error) throw error;
      for (const a of data || []) if (a.end_time) out.push({ id: a.id, time: new Date(a.end_time).getTime() });
      if (!data || data.length < PAGE) break;
    }
  }
  return out;
}
