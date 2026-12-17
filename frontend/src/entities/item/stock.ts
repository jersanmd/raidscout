import { supabase } from "@/shared/api/client";

// Выдача со склада живёт в RPC, а не прямым insert: только база проверит, что предмет
// не на аукционе, что остатка хватает и что просит персонал (distribute_item, 20261212000021).

export async function distributeItem(input: {
  itemId: string;
  memberId: string;
  quantity?: number;
  reason?: string;
  auctionId?: string | null;
}): Promise<string> {
  const { data, error } = await supabase.rpc("distribute_item", {
    p_item_id: input.itemId,
    p_member_id: input.memberId,
    p_quantity: input.quantity ?? 1,
    p_reason: input.reason ?? null,
    p_auction_id: input.auctionId ?? null,
  });
  if (error) throw error;
  return data as string;
}

/** Откат выдачи: вещь возвращается на склад, запись удаляется, DKP-проводки истории не трогаются. */
export async function undistributeItem(distributionId: string): Promise<void> {
  const { error } = await supabase.rpc("undistribute_item", { p_distribution_id: distributionId });
  if (error) throw error;
}
