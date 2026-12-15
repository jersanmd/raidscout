import { supabase } from "@/shared/api/client";

// Migration: supabase/migrations/20261221000000_kill_screenshots_and_drops.sql

export interface KillDrop {
  id: string;
  item_name: string;
  image_url: string | null;
  quantity: number;
  catalog_item_id: string | null;
  added_by: string | null;
  created_at: string;
}

export interface KillScreenshot {
  member_name: string;
  path: string;
  at: string;
}

/** Items that dropped from one boss kill, oldest first. */
export async function fetchKillDrops(deathRecordId: string): Promise<KillDrop[]> {
  const { data, error } = await supabase
    .from("kill_drops" as any)
    .select("id, item_name, image_url, quantity, catalog_item_id, added_by, created_at")
    .eq("death_record_id", deathRecordId)
    .order("created_at");
  if (error) throw error;
  return (data ?? []) as unknown as KillDrop[];
}

export async function addKillDrop(
  deathRecordId: string,
  drop: { itemName: string; quantity: number; catalogItemId?: string | null; imageUrl?: string | null },
): Promise<void> {
  const { error } = await supabase.from("kill_drops" as any).insert({
    death_record_id: deathRecordId,
    item_name: drop.itemName.trim(),
    quantity: drop.quantity,
    catalog_item_id: drop.catalogItemId ?? null,
    image_url: drop.imageUrl ?? null,
  } as any);
  if (error) throw error;
}

export async function removeKillDrop(id: string): Promise<void> {
  const { error } = await supabase.from("kill_drops" as any).delete().eq("id", id);
  if (error) throw error;
}

/** Check-in screenshots players sent for a boss kill or an activity; any clan member may see them. */
export async function fetchKillScreenshots(ids: { deathRecordId?: string | null; activityInstanceId?: string | null }): Promise<KillScreenshot[]> {
  const { data, error } = await supabase.rpc("kill_screenshots" as any, {
    p_death_record_id: ids.deathRecordId || null,
    p_activity_instance_id: ids.activityInstanceId || null,
  } as any);
  if (error) throw error;
  return (data ?? []) as KillScreenshot[];
}
