import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, PackageSearch, Search } from "lucide-react";
import { supabase } from "@/shared/api/client";
import { isStackable } from "@/entities/item/stack";
import { GradeBadge } from "@/features/item/ui/ItemStatsPopup";

import { tr, trj } from "@/shared/i18n";

const PAGE = 10;
const COLS = "id, name, image_url, grade, is_rare, stackable, dkp_quantity, is_up_for_bid, dkp_cost";

export interface WarehouseItem {
  id: string;
  name: string;
  image_url: string | null;
  grade: string | null;
  is_rare: boolean | null;
  stackable: boolean | null;
  dkp_quantity: number | null;
  is_up_for_bid: boolean | null;
  dkp_cost: number | null;
}

/** Сколько можно выставить: не больше остатка, а нестек — ровно одну штуку. */
export const maxBidQuantity = (i: WarehouseItem) => (isStackable(i) ? Math.max(1, i.dkp_quantity ?? 1) : 1);

interface Props {
  serverId: string;
  selectedId: string | null;
  onPick: (item: WarehouseItem) => void;
}

export function WarehouseBidPicker({ serverId, selectedId, onPick }: Props) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(PAGE);

  // без задержки список пересобирается на каждую букву и модалка подпрыгивает
  useEffect(() => {
    const t = setTimeout(() => { setFilter(q.trim()); setLimit(PAGE); }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const { data, isFetching } = useQuery({
    queryKey: ["warehouse_items_for_bid", serverId, filter, limit],
    queryFn: async () => {
      // склад клана: строки каталога игры (server_id is null) здесь не появляются
      let query = supabase.from("items").select(COLS, { count: "exact" })
        .eq("server_id", serverId).neq("status", "rejected").gt("dkp_quantity", 0);
      if (filter) query = query.ilike("name", `%${filter}%`);
      const { data, count, error } = await query.order("name").range(0, limit - 1);
      if (error) throw error;
      return { items: (data ?? []) as WarehouseItem[], total: count ?? 0 };
    },
    staleTime: 15_000,
  });

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const more = items.length < total;

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-(--g-52525b) absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tr("Search the clan warehouse...")}
          className="w-full bg-(--g-0d0d11) border border-(--g-27272a) rounded-lg pl-8 pr-2 py-2 text-xs text-(--g-d4d4d8) outline-none focus:border-(--g-52525b)"
        />
      </div>

      {/* высота зафиксирована: блок не прыгает, когда результаты приходят и уходят */}
      <div className={`h-72 overflow-y-auto border border-(--g-1e1e2a) rounded-lg bg-(--g-0d0d11)/40 ${isFetching && items.length > 0 ? "opacity-60" : ""}`}>
        {isFetching && items.length === 0 && (
          <div className="flex justify-center py-6"><Loader2 className="w-4 h-4 text-(--g-52525b) animate-spin" /></div>
        )}
        {!isFetching && items.length === 0 && (
          <p className="text-[11px] text-(--g-52525b) p-3">
            {filter ? tr("Nothing in the warehouse matches \"{filter}\".", { filter }) : tr("The clan warehouse is empty. Add items there first.")}
          </p>
        )}
        {items.length > 0 && (
          <div className="divide-y divide-(--g-1e1e2a)">
            {items.map((it) => {
              const onAuction = !!it.is_up_for_bid;
              const selected = selectedId === it.id;
              return (
                <button
                  key={it.id}
                  type="button"
                  disabled={onAuction}
                  onClick={() => onPick(it)}
                  title={onAuction ? tr("Already on auction") : undefined}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 text-left border-l-2 transition ${
                    selected ? "bg-amber-500/10 border-l-amber-500" : "border-l-transparent"
                  } ${onAuction ? "opacity-40 cursor-not-allowed" : "hover:bg-(--g-18181b)"}`}
                >
                  {it.image_url ? (
                    <img src={it.image_url} alt="" className="w-9 h-9 rounded object-contain bg-(--g-09090b) border border-(--g-1e1e2a) shrink-0" />
                  ) : (
                    <span className="w-9 h-9 rounded bg-(--g-18181b) border border-(--g-27272a) flex items-center justify-center shrink-0">
                      <PackageSearch className="w-4 h-4 text-(--g-52525b)" />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1">
                      <span className="text-xs text-(--g-d4d4d8) truncate">{it.name}</span>
                      {it.is_rare && <span className="text-[10px] shrink-0" style={{ color: "#d97706" }}>[RARE]</span>}
                    </span>
                    <span className="block text-[10px] text-(--g-52525b)">
                      {onAuction ? tr("Already on auction") : trj("{count} in stock", { count: Math.max(1, it.dkp_quantity ?? 1) })}
                    </span>
                  </span>
                  {it.grade && <GradeBadge grade={it.grade} size={18} />}
                </button>
              );
            })}
            {more && (
              <div className="p-2 flex justify-center">
                <button
                  type="button"
                  onClick={() => setLimit((l) => l + PAGE)}
                  disabled={isFetching}
                  className="px-3 py-1 rounded-lg text-[11px] bg-(--g-18181b) border border-(--g-27272a) text-(--g-a1a1aa) hover:text-(--g-fafafa) transition disabled:opacity-50"
                >
                  {isFetching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : trj("Show more ({v1} remaining)", { v1: total - items.length })}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
