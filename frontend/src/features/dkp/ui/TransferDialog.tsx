import { useMemo, useState } from "react";
import { Loader2, X } from "lucide-react";
import { useEscapeKey } from "@/shared/hooks/useEscapeKey";
import { useTransferDkp } from "../model/useDkpTransfers";
import { validateTransfer } from "../model/transferRules";
import type { TransferKind } from "@/entities/dkp/transfers";

import { tr, trj } from "@/shared/i18n";

interface Props {
  open: boolean;
  onClose: () => void;
  serverId: string;
  myMemberId: string;
  recipients: { member_id: string; member_name: string; balance: number }[];
  allowedKinds: string[];
  maxPoints: number;
  requireProof: boolean;
  onDone?: () => void;
}

const KIND_LABEL: Record<TransferKind, string> = {
  gift: "Gift",
  game_currency: "Game currency",
  real_money: "Real money",
};

export function TransferDialog({ open, onClose, serverId, myMemberId, recipients, allowedKinds, maxPoints, requireProof, onDone }: Props) {
  const [to, setTo] = useState("");
  const [points, setPoints] = useState<number>(0);
  const [kind, setKind] = useState<TransferKind>("gift");
  const [currency, setCurrency] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [proofUrl, setProofUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  // ключ на одну сессию формы: двойной клик не создаст вторую сделку
  const [idemKey] = useState(() => (globalThis.crypto?.randomUUID?.() ?? `t-${Date.now()}`));
  const transfer = useTransferDkp(serverId);
  useEscapeKey(onClose, open);

  const options = useMemo(
    () => recipients.filter((r) => r.member_id !== myMemberId),
    [recipients, myMemberId],
  );
  const kinds = useMemo(
    () => (["gift", "game_currency", "real_money"] as TransferKind[]).filter((k) => allowedKinds.includes(k)),
    [allowedKinds],
  );
  const isSale = kind !== "gift";

  if (!open) return null;

  const submit = async () => {
    const invalid = validateTransfer(
      { toMemberId: to, myMemberId, points, kind, currency, amount, description, proofUrl },
      { allowedKinds, maxPoints, requireProof },
    );
    if (invalid) return setError(tr(invalid));

    setError(null);
    try {
      await transfer.mutateAsync({
        serverId,
        toMemberId: to,
        points,
        kind,
        currency: isSale ? currency.trim() : null,
        amount: isSale ? Number(amount) : null,
        description: description.trim(),
        proofUrl: proofUrl.trim() || null,
        idempotencyKey: idemKey,
      });
      onDone?.();
      onClose();
    } catch (e: any) {
      setError(e?.message || tr("Transfer failed."));
    }
  };

  const field = "w-full bg-(--g-0d0d11) border border-(--g-27272a) rounded px-2 py-1.5 text-xs text-(--g-d4d4d8) outline-none focus:border-(--g-52525b)";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div
        className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-5 w-full max-w-sm shadow-xl max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-1">
          <h3 className="text-sm font-semibold text-(--g-fafafa)">{tr("Transfer DKP")}</h3>
          <button onClick={onClose} className="text-(--g-52525b) hover:text-(--g-fafafa) transition" aria-label={tr("Close")}>
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-[11px] text-(--g-71717a) mb-4">{tr("Points move between players of your clan. Record what was paid and how.")}</p>

        <div className="space-y-3">
          <div>
            <label className="block text-[11px] text-(--g-a1a1aa) mb-1">{tr("Recipient")}</label>
            <select value={to} onChange={(e) => setTo(e.target.value)} className={field}>
              <option value="">{tr("Choose a player")}</option>
              {options.map((r) => (
                <option key={r.member_id} value={r.member_id}>
                  {r.member_name} · {trj("{balance} DKP", { balance: r.balance })}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-(--g-a1a1aa) mb-1">{tr("DKP")}</label>
            <input
              type="text"
              inputMode="numeric"
              placeholder={tr("How many DKP")}
              value={points || ""}
              onChange={(e) => setPoints(parseInt(e.target.value, 10) || 0)}
              className={field}
            />
          </div>

          <div>
            <label className="block text-[11px] text-(--g-a1a1aa) mb-1">{tr("How it was paid")}</label>
            <select value={kind} onChange={(e) => setKind(e.target.value as TransferKind)} className={field}>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {tr(KIND_LABEL[k])}
                </option>
              ))}
            </select>
          </div>

          {isSale && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-(--g-a1a1aa) mb-1">{tr("Currency")}</label>
                <input
                  type="text"
                  placeholder={kind === "real_money" ? "RUB" : tr("aden")
                  }
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className={field}
                />
              </div>
              <div>
                <label className="block text-[11px] text-(--g-a1a1aa) mb-1">{tr("Amount")}</label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className={field}
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-[11px] text-(--g-a1a1aa) mb-1">{tr("What for")}</label>
            <input
              type="text"
              placeholder={tr("e.g. raid help with the altar")}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className={field}
            />
          </div>

          {isSale && (
            <div>
              <label className="block text-[11px] text-(--g-a1a1aa) mb-1">
                {tr("Payment proof")} {requireProof ? "" : `(${tr("optional")})`}
              </label>
              <input
                type="text"
                placeholder="https://"
                value={proofUrl}
                onChange={(e) => setProofUrl(e.target.value)}
                className={field}
              />
            </div>
          )}

          {error && <p className="text-[11px] text-red-400">{error}</p>}

          <div className="flex gap-2 pt-1">
            <button onClick={onClose} className="flex-1 py-2 rounded text-sm bg-(--g-27272a) text-(--g-d4d4d8)">
              {tr("Cancel")}
            </button>
            <button
              onClick={submit}
              disabled={transfer.isPending}
              className="flex-1 py-2 rounded text-sm bg-amber-500/20 text-amber-400 font-medium disabled:opacity-40 flex items-center justify-center gap-1.5"
            >
              {transfer.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {isSale ? tr("Sell DKP") : tr("Gift DKP")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
