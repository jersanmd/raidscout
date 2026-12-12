import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockRpc, mockChain } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockChain: {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(),
    ilike: vi.fn().mockReturnThis(),
  },
}));

vi.mock("@/shared/api/client", () => ({
  supabase: {
    rpc: mockRpc,
    from: vi.fn(() => mockChain),
  },
  getCurrentServerId: vi.fn().mockReturnValue("server-1"),
}));

import { cancelDkpTransfer, getDkpTransfers, transferDkp } from "./transfers";

describe("DKP transfers API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("разбирает сделку с именами обеих сторон", async () => {
    const rows = [
      {
        id: "t1", server_id: "s1", points: 40, kind: "real_money", currency: "RUB", amount: "300.00",
        description: "за помощь в рейде", proof_url: "https://pay/1", status: "completed",
        created_at: "2026-12-12T10:00:00Z", cancelled_at: null, cancel_reason: null,
        from: { name: "Kaedrin" }, to: { name: "Vexra" },
      },
    ];
    mockChain.select.mockImplementation((_cols: string, opts: any) => {
      expect(opts).toEqual({ count: "exact" });
      return {
        eq: () => ({
          order: () => ({
            range: () => Promise.resolve({ data: rows, error: null, count: 1 }),
            ilike: () => Promise.resolve({ data: rows, error: null, count: 1 }),
          }),
        }),
      };
    });

    const res = await getDkpTransfers("s1", { limit: 20, offset: 0 });
    expect(res.total).toBe(1);
    expect(res.rows[0].from_name).toBe("Kaedrin");
    expect(res.rows[0].to_name).toBe("Vexra");
    expect(res.rows[0].amount).toBe(300);
  });

  it("бросает ошибку выборки", async () => {
    mockChain.select.mockReturnValue({
      eq: () => ({ order: () => ({ range: () => Promise.resolve({ data: null, error: new Error("nope"), count: 0 }) }) }),
    });
    await expect(getDkpTransfers("s1")).rejects.toThrow("nope");
  });

  it("transferDkp передаёт именованные параметры и ключ", async () => {
    mockRpc.mockResolvedValueOnce({ data: "id-1", error: null });
    const id = await transferDkp({
      serverId: "s1", toMemberId: "m2", points: 40, kind: "real_money",
      currency: "RUB", amount: 300, description: "за помощь", proofUrl: "https://pay/1", idempotencyKey: "k1",
    });
    expect(id).toBe("id-1");
    expect(mockRpc).toHaveBeenCalledWith("transfer_dkp", {
      p_server_id: "s1", p_to_member_id: "m2", p_points: 40, p_kind: "real_money",
      p_currency: "RUB", p_amount: 300, p_description: "за помощь", p_proof_url: "https://pay/1", p_idempotency_key: "k1",
    });
  });

  it("подарок идёт без валюты и суммы", async () => {
    mockRpc.mockResolvedValueOnce({ data: "id-2", error: null });
    await transferDkp({ serverId: "s1", toMemberId: "m2", points: 5, kind: "gift", description: "спасибо" });
    expect(mockRpc.mock.calls[0][1].p_currency).toBeNull();
    expect(mockRpc.mock.calls[0][1].p_amount).toBeNull();
  });

  it("ошибка сервера долетает до вызывающего", async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: "Не хватает DKP: есть 70, нужно 5000" } });
    await expect(
      transferDkp({ serverId: "s1", toMemberId: "m2", points: 5000, kind: "gift", description: "много" }),
    ).rejects.toThrow(/Не хватает DKP/);
  });

  it("cancelDkpTransfer зовёт RPC и бросает на ошибке", async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(cancelDkpTransfer("t1", "договорились иначе")).resolves.toBeUndefined();
    expect(mockRpc).toHaveBeenCalledWith("cancel_dkp_transfer", { p_transfer_id: "t1", p_reason: "договорились иначе" });

    mockRpc.mockResolvedValueOnce({ data: null, error: { message: "Сделка уже отменена" } });
    await expect(cancelDkpTransfer("t1", "")).rejects.toThrow("Сделка уже отменена");
  });
});
