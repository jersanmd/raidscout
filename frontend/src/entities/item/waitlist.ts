import { supabase } from "@/shared/api/client";

export type WaitlistStatus = "waiting" | "fulfilled" | "cancelled";

export interface WaitlistEntry {
  id: string;
  item_name: string;
  note: string | null;
  quantity: number;
  status: WaitlistStatus;
  created_at: string;
  closed_at: string | null;
  close_note: string | null;
  catalog_item_id: string | null;
  image_url: string | null;
  grade: string | null;
  member_name: string;
}

export async function getWaitlist(serverId: string, status?: WaitlistStatus): Promise<WaitlistEntry[]> {
  let query = supabase
    .from("item_waitlist")
    .select("id, item_name, note, quantity, status, created_at, closed_at, close_note, catalog_item_id, member:members!item_waitlist_member_id_fkey(name), catalog:items!item_waitlist_catalog_item_id_fkey(image_url, grade)")
    .eq("server_id", serverId)
    .order("created_at", { ascending: false });
  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    id: r.id,
    item_name: r.item_name,
    note: r.note ?? null,
    quantity: r.quantity,
    status: r.status,
    created_at: r.created_at,
    closed_at: r.closed_at ?? null,
    close_note: r.close_note ?? null,
    catalog_item_id: r.catalog_item_id ?? null,
    image_url: r.catalog?.image_url ?? null,
    grade: r.catalog?.grade ?? null,
    member_name: r.member?.name ?? "—",
  }));
}

export async function addToWaitlist(input: {
  serverId: string;
  itemName: string;
  catalogItemId?: string | null;
  note?: string | null;
  quantity?: number;
}): Promise<string> {
  const { data, error } = await supabase.rpc("add_to_waitlist", {
    p_server_id: input.serverId,
    p_item_name: input.itemName,
    p_catalog_item_id: input.catalogItemId ?? null,
    p_note: input.note ?? null,
    p_quantity: input.quantity ?? 1,
  });
  if (error) throw error;
  return data as string;
}

export async function closeWaitlist(id: string, status: Exclude<WaitlistStatus, "waiting">, note?: string): Promise<void> {
  const { error } = await supabase.rpc("close_waitlist", {
    p_waitlist_id: id,
    p_status: status,
    p_note: note ?? null,
  });
  if (error) throw error;
}
