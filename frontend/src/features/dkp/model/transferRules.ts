import type { TransferKind } from "@/entities/dkp/transfers";

export interface TransferDraft {
  toMemberId: string;
  myMemberId: string;
  points: number;
  kind: TransferKind;
  currency: string;
  amount: string;
  description: string;
  proofUrl: string;
}

export interface TransferLimits {
  allowedKinds: string[];
  maxPoints: number;
  requireProof: boolean;
}

// Те же правила, что проверяет transfer_dkp: фронту нужно показать причину до запроса,
// сервер остаётся последней инстанцией.
export function validateTransfer(draft: TransferDraft, limits: TransferLimits): string | null {
  if (!draft.toMemberId) return "Pick who receives the points.";
  if (draft.toMemberId === draft.myMemberId) return "You cannot transfer to yourself.";
  if (!Number.isFinite(draft.points) || draft.points < 1) return "Enter how many DKP to transfer.";
  if (draft.points > limits.maxPoints) return `Only up to ${limits.maxPoints} DKP per transfer.`;
  if (!limits.allowedKinds.includes(draft.kind)) return "This payment method is not allowed.";
  if (!draft.description.trim()) return "Write what the points are for.";

  if (draft.kind !== "gift") {
    if (!draft.currency.trim() || !Number(draft.amount) || Number(draft.amount) <= 0) {
      return "This is a sale: set the currency and the amount.";
    }
    if (limits.requireProof && !draft.proofUrl.trim()) return "Add a link to the payment confirmation.";
  }
  return null;
}
