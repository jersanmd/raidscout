import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { searchGameCatalog, type CatalogItem } from "@/entities/item/catalog";

import { tr } from "@/shared/i18n";

export type { CatalogItem };

export function useCatalogSearch(game: string, query: string, enabled: boolean) {
  const [debounced, setDebounced] = useState(query);

  // без задержки список пересобирается на каждую букву и модалка подпрыгивает
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 250);
    return () => clearTimeout(t);
  }, [query]);

  return useQuery({
    queryKey: ["catalog_search", game, debounced],
    queryFn: () => searchGameCatalog(game, debounced, { limit: 40 }),
    // пустой запрос = режим списка: при добавлении сразу видны предметы базы, а не заглушка
    enabled: enabled && !!game,
    staleTime: 60_000,
  });
}

interface Props {
  game: string;
  onPick: (item: CatalogItem) => void;
}

export function CatalogPicker({ game, onPick }: Props) {
  const [q, setQ] = useState("");
  const { data = [], isFetching } = useCatalogSearch(game, q, true);

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-(--g-52525b) absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tr("Search the game database...")}
          className="w-full bg-(--g-0d0d11) border border-(--g-27272a) rounded-lg pl-8 pr-2 py-2 text-xs text-(--g-d4d4d8) outline-none focus:border-(--g-52525b)"
        />
      </div>

      {/* высота зафиксирована: блок не прыгает, когда результаты приходят и уходят */}
      <div className="h-64 overflow-y-auto border border-(--g-1e1e2a) rounded-lg bg-(--g-0d0d11)/40">
        {!game && (
          <p className="text-[11px] text-(--g-52525b) p-3">{tr("The item database is not loaded on this server yet.")}</p>
        )}
        {game && isFetching && data.length === 0 && (
          <div className="flex justify-center py-6">
            <Loader2 className="w-4 h-4 text-(--g-52525b) animate-spin" />
          </div>
        )}
        {game && !isFetching && data.length === 0 && (
          <p className="text-[11px] text-(--g-52525b) p-3">
            {q.trim() ? tr("Nothing found in the database. You can add it manually below.") : tr("The item database is not loaded on this server yet.")}
          </p>
        )}
        {data.length > 0 && (
          <div className="divide-y divide-(--g-1e1e2a)">
            {data.map((it) => (
              <button
                key={it.id}
                type="button"
                onClick={() => onPick(it)}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left hover:bg-(--g-18181b) transition"
              >
                {it.image_url ? (
                  <img src={it.image_url} alt="" className="w-8 h-8 rounded object-contain bg-(--g-09090b) shrink-0" />
                ) : (
                  <span className="w-8 h-8 rounded bg-(--g-09090b) shrink-0" />
                )}
                <span className="min-w-0 flex-1">
                  {/* в каталоге игры редкости нет: [RARE] и цвет — свойство копии клана */}
                  <span className="block text-xs text-(--g-d4d4d8) truncate">{it.name}</span>
                  <span className="block text-[10px] text-(--g-52525b)">
                    {[it.grade, it.category || it.gear_type, it.slot].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
