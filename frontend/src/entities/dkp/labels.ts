import { tr } from "@/shared/i18n";

// Подписи значений из базы: в интерфейсе не должно быть earn_adjustment, transfer_out и т.п.
const TXN_TYPES: Record<string, string> = {
  accrual: "Earned from raid",
  kill_award: "Boss kill",
  auction_win: "Auction won",
  bid_place: "Bid placed",
  bid_refund: "Bid refunded",
  adjustment: "Manual adjustment",
  earn_adjustment: "Manual adjustment",
  distribution: "Item received",
  transfer_out: "Transferred out",
  transfer_in: "Transferred in",
  transfer_undo: "Transfer cancelled",
  decay: "Decay",
  reset: "Reset",
};

export function txnTypeLabel(type: string | null | undefined): string {
  if (!type) return "—";
  return tr(TXN_TYPES[type] ?? "Other movement");
}

const WAITLIST_STATUS: Record<string, string> = {
  waiting: "Waiting",
  fulfilled: "Fulfilled",
  cancelled: "Cancelled request",
};

export function waitlistStatusLabel(status: string): string {
  return tr(WAITLIST_STATUS[status] ?? "Other movement");
}

const ITEM_STATUS: Record<string, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
};

export function itemStatusLabel(status: string | null | undefined): string {
  if (!status) return "—";
  return tr(ITEM_STATUS[status.toLowerCase()] ?? "Other movement");
}
