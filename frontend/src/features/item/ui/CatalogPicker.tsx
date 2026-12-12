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
    queryFn: () => searchGameCatalog(game, debounced, { limit: 30 }),
    enabled: enabled && !!game && debounced.trim().length > 0,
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
        <Search className="w-3.5 h-3.5 text-[#52525b] absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tr("Search the game database...")}
          className="w-full bg-[#0d0d11] border border-[#27272a] rounded-lg pl-8 pr-2 py-2 text-xs text-[#d4d4d8] outline-none focus:border-[#52525b]"
        />
      </div>

      {/* высота зафиксирована: блок не прыгает, когда результаты приходят и уходят */}
      <div className="h-52 overflow-y-auto border border-[#1e1e2a] rounded-lg bg-[#0d0d11]/40">
        {!game && (
          <p className="text-[11px] text-[#52525b] p-3">{tr("Set the server game in settings to search the database.")}</p>
        )}
        {game && !q.trim() && (
          <p className="text-[11px] text-[#52525b] p-3">{tr("Type a few letters to search the database.")}</p>
        )}
        {game && q.trim() && isFetching && data.length === 0 && (
          <div className="flex justify-center py-6">
            <Loader2 className="w-4 h-4 text-[#52525b] animate-spin" />
          </div>
        )}
        {game && q.trim() && !isFetching && data.length === 0 && (
          <p className="text-[11px] text-[#52525b] p-3">{tr("Nothing found in the database. You can add it manually below.")}</p>
        )}
        {data.length > 0 && (
          <div className="divide-y divide-[#1e1e2a]">
            {data.map((it) => (
              <button
                key={it.id}
                type="button"
                onClick={() => onPick(it)}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left hover:bg-[#18181b] transition"
              >
                {it.image_url ? (
                  <img src={it.image_url} alt="" className="w-8 h-8 rounded object-contain bg-[#09090b] shrink-0" />
                ) : (
                  <span className="w-8 h-8 rounded bg-[#09090b] shrink-0" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block text-xs truncate" style={{ color: it.is_rare ? "#d97706" : "#d4d4d8" }}>
                    {it.is_rare && <span className="mr-1 text-[10px] tracking-wide">[RARE]</span>}
                    {it.name}
                  </span>
                  <span className="block text-[10px] text-[#52525b]">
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
