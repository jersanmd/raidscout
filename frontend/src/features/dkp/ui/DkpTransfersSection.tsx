import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Loader2, Search, ShieldOff, X } from "lucide-react";
import { useCancelDkpTransfer, useDkpTransfers } from "../model/useDkpTransfers";
import { TransferDialog } from "./TransferDialog";
import { getServerDkpRankings } from "@/entities/dkp/dkp";

import { tr, trj, LOCALE } from "@/shared/i18n";

interface Props {
  serverId: string;
  myMemberId: string;
  isStaff: boolean;
  enabled: boolean;
  allowedKinds: string[];
  maxPoints: number;
  requireProof: boolean;
}

const KIND_LABEL: Record<string, string> = {
  gift: "Gift",
  game_currency: "Game currency",
  real_money: "Real money",
};

const money = (currency: string | null, amount: number | null) =>
  amount == null ? "" : `${amount.toLocaleString(LOCALE)} ${currency ?? ""}`.trim();

export function DkpTransfersSection({ serverId, myMemberId, isStaff, enabled, allowedKinds, maxPoints, requireProof }: Props) {
  const [search, setSearch] = useState("");
  const [pages, setPages] = useState(1);
  const [open, setOpen] = useState(false);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const { data, isLoading, isFetching } = useDkpTransfers(serverId, search, pages);
  const cancel = useCancelDkpTransfer(serverId);
  // тот же ключ, что у рейтинга: вторая выборка не делается
  const { data: ranking = [] } = useQuery({
    queryKey: ["dkp_rankings", serverId],
    queryFn: () => getServerDkpRankings(serverId),
    enabled: !!serverId,
    staleTime: 10_000,
  });
  const recipients = ranking.map((r) => ({ member_id: r.member_id, member_name: r.member_name, balance: r.balance }));

  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;

  if (!enabled) {
    return (
      <div className="bg-(--g-0d0d11) border border-(--g-1e1e2a) rounded-xl p-5 text-center space-y-2">
        <ShieldOff className="w-6 h-6 text-(--g-52525b) mx-auto" />
        <p className="text-xs text-(--g-71717a)">{tr("Transfers are off")}</p>
        <p className="text-[11px] text-(--g-52525b) leading-relaxed">
          {isStaff ? tr("Turn them on in DKP settings to let players trade points.") : tr("Ask an officer to enable DKP transfers in the server settings.")}
        </p>
      </div>
    );
  }

  return (
    <div className="bg-(--g-0d0d11) border border-(--g-1e1e2a) rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-(--g-1e1e2a) flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 shrink-0">
          <ArrowLeftRight className="w-4 h-4 text-(--g-52525b)" />
          <span className="text-xs font-semibold text-(--g-71717a) uppercase tracking-wider">{tr("DKP Transfers")}</span>
          {total > 0 && <span className="text-[11px] text-(--g-52525b) tabular-nums">{total}</span>}
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-(--g-52525b) absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder={tr("Search by what for...")}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPages(1);
              }}
              className="bg-(--g-18181b) border border-(--g-27272a) rounded pl-7 pr-2 py-1 text-xs text-(--g-d4d4d8) outline-none focus:border-(--g-52525b) w-32 sm:w-44"
            />
          </div>
          <button
            onClick={() => setOpen(true)}
            className="shrink-0 text-[11px] px-2.5 py-1 rounded border border-amber-500/30 text-amber-400 hover:bg-amber-500/10 transition"
          >
            {tr("Transfer DKP")}
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="w-5 h-5 text-(--g-52525b) animate-spin" />
        </div>
      ) : rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-[11px] text-(--g-52525b)">{tr("No transfers yet.")}</p>
      ) : (
        <div className="divide-y divide-(--g-1e1e2a)">
          {rows.map((t) => (
            <div key={t.id} className="px-4 py-2.5 hover:bg-(--g-18181b) transition">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-(--g-d4d4d8)">
                    <span className="text-(--g-71717a)">{t.from_name}</span>
                    <span className="mx-1.5 text-(--g-52525b)">→</span>
                    <span className="text-(--g-71717a)">{t.to_name}</span>
                    <span className="ml-2 font-bold text-amber-400 tabular-nums">{trj("{points} DKP", { points: t.points })}</span>
                  </p>
                  <p className="text-[11px] text-(--g-a1a1aa) mt-0.5 break-words">{t.description}</p>
                  <p className="text-[10px] text-(--g-52525b) mt-0.5">
                    {new Date(t.created_at).toLocaleString(LOCALE, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                    {t.kind !== "gift" && ` · ${tr(KIND_LABEL[t.kind] ?? t.kind)}`}
                    {t.amount != null && ` · ${money(t.currency, t.amount)}`}
                    {t.proof_url && (
                      <>
                        {" · "}
                        <a href={t.proof_url} target="_blank" rel="noreferrer" className="text-blue-400 hover:text-blue-300 underline">
                          {tr("proof")}
                        </a>
                      </>
                    )}
                  </p>
                </div>
                <span
                  className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded border ${
                    t.status === "cancelled" ? "border-red-500/30 text-red-400 bg-red-500/10" : "border-emerald-500/30 text-emerald-400 bg-emerald-500/10"
                  }`}
                >
                  {t.status === "cancelled" ? tr("Cancelled deal") : tr("Completed")}                </span>
                {isStaff && t.status === "completed" && (
                  <button
                    onClick={() => {
                      setCancelId(t.id);
                      setReason("");
                    }}
                    className="shrink-0 text-[11px] px-1.5 py-0.5 rounded border border-(--g-27272a) text-(--g-71717a) hover:text-red-400 hover:border-red-500/40 transition"
                    title={tr("Cancel transfer")}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              {cancelId === t.id && (
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="text"
                    autoFocus
                    placeholder={tr("Reason for cancelling")}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="flex-1 bg-(--g-0d0d11) border border-(--g-27272a) rounded px-2 py-1 text-xs text-(--g-d4d4d8) outline-none focus:border-(--g-52525b)"
                  />
                  <button
                    onClick={() => setCancelId(null)}
                    className="text-[11px] px-2 py-1 rounded bg-(--g-27272a) text-(--g-d4d4d8)"
                  >
                    {tr("Cancel")}
                  </button>
                  <button
                    disabled={cancel.isPending}
                    onClick={async () => {
                      await cancel.mutateAsync({ id: t.id, reason });
                      setCancelId(null);
                    }}
                    className="text-[11px] px-2 py-1 rounded bg-red-500/20 text-red-400 disabled:opacity-40"
                  >
                    {cancel.isPending ? tr("Saving...") : tr("Confirm cancel")}
                  </button>
                </div>
              )}
            </div>
          ))}
          {rows.length < total && (
            <button
              onClick={() => setPages((p) => p + 1)}
              disabled={isFetching}
              className="w-full px-4 py-2 text-xs text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-18181b) transition"
            >
              {isFetching ? "..." : tr("Show more...")}
            </button>
          )}
        </div>
      )}

      <TransferDialog
        open={open}
        onClose={() => setOpen(false)}
        serverId={serverId}
        myMemberId={myMemberId}
        recipients={recipients}
        allowedKinds={allowedKinds}
        maxPoints={maxPoints}
        requireProof={requireProof}
      />
    </div>
  );
}
