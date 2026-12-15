import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, ListPlus, Loader2, Check, X, Package } from "lucide-react";
import { addToWaitlist, closeWaitlist, getWaitlist, type WaitlistStatus } from "@/entities/item/waitlist";
import { CatalogPicker } from "./CatalogPicker";

import { tr, trj, LOCALE } from "@/shared/i18n";

interface Props {
  serverId: string;
  game: string;
  isStaff: boolean;
}

const FILTERS: { key: WaitlistStatus | "all"; label: string }[] = [
  { key: "all", label: "All" },
  { key: "waiting", label: "Waiting" },
  { key: "fulfilled", label: "Fulfilled" },
  { key: "cancelled", label: "Cancelled request" },
];

const STATUS_STYLE: Record<WaitlistStatus, string> = {
  waiting: "border-amber-500/30 text-amber-400 bg-amber-500/10",
  fulfilled: "border-emerald-500/30 text-emerald-400 bg-emerald-500/10",
  cancelled: "border-red-500/30 text-red-400 bg-red-500/10",
};

export function WaitlistSection({ serverId, game, isStaff }: Props) {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<WaitlistStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [catalogId, setCatalogId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [qty, setQty] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const { data = [], isLoading } = useQuery({
    queryKey: ["waitlist", serverId, filter === "all" ? null : filter],
    queryFn: () => getWaitlist(serverId, filter === "all" ? undefined : filter),
    enabled: !!serverId,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["waitlist", serverId] });

  const add = useMutation({
    mutationFn: () => addToWaitlist({ serverId, itemName: name, catalogItemId: catalogId, note, quantity: qty }),
    onSuccess: () => {
      setAdding(false);
      setName("");
      setNote("");
      setCatalogId(null);
      setQty(1);
      setError(null);
      invalidate();
    },
    onError: (e: any) => setError(e?.message || tr("Could not add to the waitlist.")),
  });

  const close = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "fulfilled" | "cancelled" }) => closeWaitlist(id, status),
    onSuccess: invalidate,
  });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return data;
    return data.filter((r) => r.item_name.toLowerCase().includes(q) || r.member_name.toLowerCase().includes(q));
  }, [data, search]);

  const chip = "bg-(--g-18181b) border border-(--g-27272a) rounded px-2 py-1 text-[11px] text-(--g-d4d4d8) outline-none focus:border-(--g-52525b)";

  return (
    <div className="bg-(--g-0d0d11) border border-(--g-1e1e2a) rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-(--g-1e1e2a) flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 shrink-0">
          <Clock className="w-4 h-4 text-(--g-52525b)" />
          <span className="text-xs font-semibold text-(--g-71717a) uppercase tracking-wider">{tr("Waitlist")}</span>
          <span className="text-[11px] text-(--g-52525b) tabular-nums">{data.length}</span>
        </div>
        <div className="flex items-center gap-1 ml-auto">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={`text-[11px] px-2 py-1 rounded border transition ${
                filter === f.key ? "border-(--g-52525b) text-(--g-fafafa) bg-(--g-18181b)" : "border-(--g-27272a) text-(--g-71717a) hover:text-(--g-d4d4d8)"
              }`}
            >
              {tr(f.label)}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={tr("Search items or players...")}
          className={chip}
        />
        <button
          onClick={() => setAdding((v) => !v)}
          className="text-[11px] px-2.5 py-1 rounded border border-amber-500/30 text-amber-400 hover:bg-amber-500/10 transition flex items-center gap-1.5"
        >
          <ListPlus className="w-3.5 h-3.5" />
          {tr("Add to waitlist")}
        </button>
      </div>

      {adding && (
        <div className="px-4 py-3 border-b border-(--g-1e1e2a) space-y-3">
          {/* список базы показываем всегда: сам пикер скажет, если игра не определена или каталог пуст */}
          <CatalogPicker game={game} onPick={(it) => { setName(it.name); setCatalogId(it.id); }} />
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr("Item name")}
              className={`${chip} flex-1 min-w-40`}
            />
            <input
              type="text"
              inputMode="numeric"
              value={qty || ""}
              onChange={(e) => setQty(parseInt(e.target.value, 10) || 0)}
              placeholder={tr("Qty")}
              className={`${chip} w-16`}
            />
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={tr("Why you need it")}
              className={`${chip} flex-1 min-w-40`}
            />
            <button
              onClick={() => add.mutate()}
              disabled={add.isPending || !name.trim()}
              className="text-[11px] px-3 py-1 rounded bg-amber-500/20 text-amber-400 font-medium disabled:opacity-40 flex items-center gap-1.5"
            >
              {add.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {tr("Add")}
            </button>
          </div>
          {error && <p className="text-[11px] text-red-400">{error}</p>}
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center py-6">
          <Loader2 className="w-5 h-5 text-(--g-52525b) animate-spin" />
        </div>
      ) : rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-[11px] text-(--g-52525b)">{tr("The waitlist is empty.")}</p>
      ) : (
        <div className="divide-y divide-(--g-1e1e2a)">
          {rows.map((r) => (
            <div key={r.id} className="px-4 py-2.5 flex items-start gap-3 hover:bg-(--g-18181b) transition">
              {/* картинка из каталога; для введённого руками — заглушка */}
              <span className="w-9 h-9 shrink-0 rounded-lg border border-(--g-1e1e2a) bg-(--g-0d0d11) flex items-center justify-center overflow-hidden">
                {r.image_url ? (
                  <img src={r.image_url} alt="" className="w-full h-full object-contain" loading="lazy" />
                ) : (
                  <Package className="w-4 h-4 text-(--g-3f3f46)" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-(--g-d4d4d8)">
                  <span className="font-medium">{r.item_name}</span>
                  {r.quantity > 1 && <span className="ml-1.5 text-[11px] text-amber-400 tabular-nums">{trj("x{qty}", { qty: r.quantity })}</span>}
                </p>
                {r.note && <p className="text-[11px] text-(--g-a1a1aa) mt-0.5 break-words">{r.note}</p>}
                <p className="text-[10px] text-(--g-52525b) mt-0.5">
                  {r.member_name} · {new Date(r.created_at).toLocaleString(LOCALE, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                  {r.close_note ? ` · ${r.close_note}` : ""}
                </p>
              </div>
              <span className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded border ${STATUS_STYLE[r.status]}`}>
                {tr(r.status === "waiting" ? "Waiting" : r.status === "fulfilled" ? "Fulfilled" : "Cancelled request")}
              </span>
              {isStaff && r.status === "waiting" && (
                <div className="shrink-0 flex items-center gap-1">
                  <button
                    onClick={() => close.mutate({ id: r.id, status: "fulfilled" })}
                    className="text-[11px] px-1.5 py-0.5 rounded border border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/10 transition"
                    title={tr("Mark as fulfilled")}
                  >
                    <Check className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => close.mutate({ id: r.id, status: "cancelled" })}
                    className="text-[11px] px-1.5 py-0.5 rounded border border-(--g-27272a) text-(--g-71717a) hover:text-red-400 hover:border-red-500/40 transition"
                    title={tr("Reject")}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
