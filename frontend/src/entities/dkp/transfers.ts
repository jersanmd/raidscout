import { supabase } from "@/shared/api/client";

export type TransferKind = "gift" | "game_currency" | "real_money";

export interface DkpTransfer {
  id: string;
  server_id: string;
  points: number;
  kind: TransferKind;
  currency: string | null;
  amount: number | null;
  description: string;
  proof_url: string | null;
  status: "completed" | "cancelled";
  created_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  from_name: string;
  to_name: string;
}

export interface TransferInput {
  serverId: string;
  toMemberId: string;
  points: number;
  kind: TransferKind;
  currency?: string | null;
  amount?: number | null;
  description: string;
  proofUrl?: string | null;
  idempotencyKey?: string;
}

export async function getDkpTransfers(
  serverId: string,
  opts: { limit?: number; offset?: number; search?: string } = {},
): Promise<{ rows: DkpTransfer[]; total: number }> {
  const limit = opts.limit ?? 20;
  const offset = opts.offset ?? 0;

  let query = supabase
    .from("dkp_transfers")
    .select(
      "id, server_id, points, kind, currency, amount, description, proof_url, status, created_at, cancelled_at, cancel_reason, from:members!dkp_transfers_from_member_id_fkey(name), to:members!dkp_transfers_to_member_id_fkey(name)",
      { count: "exact" },
    )
    .eq("server_id", serverId)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  const search = opts.search?.trim();
  if (search) query = query.ilike("description", `%${search}%`);

  const { data, error, count } = await query;
  if (error) throw error;

  return {
    rows: (data ?? []).map((t: any) => ({
      id: t.id,
      server_id: t.server_id,
      points: t.points,
      kind: t.kind,
      currency: t.currency ?? null,
      amount: t.amount == null ? null : Number(t.amount),
      description: t.description,
      proof_url: t.proof_url ?? null,
      status: t.status,
      created_at: t.created_at,
      cancelled_at: t.cancelled_at ?? null,
      cancel_reason: t.cancel_reason ?? null,
      from_name: t.from?.name ?? "—",
      to_name: t.to?.name ?? "—",
    })),
    total: count ?? 0,
  };
}

export async function transferDkp(input: TransferInput): Promise<string> {
  const { data, error } = await supabase.rpc("transfer_dkp", {
    p_server_id: input.serverId,
    p_to_member_id: input.toMemberId,
    p_points: input.points,
    p_kind: input.kind,
    p_currency: input.currency ?? null,
    p_amount: input.amount ?? null,
    p_description: input.description,
    p_proof_url: input.proofUrl ?? null,
    p_idempotency_key: input.idempotencyKey ?? null,
  });
  if (error) throw error;
  return data as string;
}

export async function cancelDkpTransfer(transferId: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc("cancel_dkp_transfer", {
    p_transfer_id: transferId,
    p_reason: reason || null,
  });
  if (error) throw error;
}
