import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Gem, Loader2, Plus, Search, X } from "lucide-react";
import { useAuth } from "@/entities/session/AuthContext";
import { useServer } from "@/entities/server/ServerContext";
import { getCheckinScreenshotUrls } from "@/entities/checkin/checkin";
import { addKillDrop, fetchKillDrops, fetchKillScreenshots, removeKillDrop } from "@/entities/kill/killDrops";
import { resolveCatalogGame, searchGameCatalog, type CatalogItem } from "@/entities/item/catalog";
import { tr, trj } from "@/shared/i18n";

/**
 * In the kill window of History: the check-in screenshots players sent (every clan member sees
 * them) and the drop from the boss (every clan member sees it; only the leader, officers and site
 * admins add or remove items). Activities have screenshots but no drop.
 */
export function KillScreenshotsAndDrops({ deathRecordId, activityInstanceId, onOpenImage }: {
  deathRecordId?: string | null;
  activityInstanceId?: string | null;
  /** Opens the modal's full-screen viewer on these images */
  onOpenImage: (urls: string[], index: number) => void;
}) {
  const { user, isViewer, userRole } = useAuth();
  const { currentServer } = useServer();
  const qc = useQueryClient();
  const canManage = currentServer?.role === "owner" || currentServer?.role === "moderator" || userRole === "admin";
  const isKill = !!deathRecordId && !activityInstanceId;
  const canAdd = isKill && !!user && !isViewer && canManage;

  const shots = useQuery({
    queryKey: ["kill_screenshots", deathRecordId, activityInstanceId],
    enabled: !!user && !isViewer && (!!deathRecordId || !!activityInstanceId),
    queryFn: async () => {
      const list = await fetchKillScreenshots({ deathRecordId, activityInstanceId });
      const urls = await getCheckinScreenshotUrls(list.map(s => s.path));
      return list.filter(s => urls[s.path]).map(s => ({ ...s, url: urls[s.path] }));
    },
    staleTime: 30 * 60_000,
  });

  const drops = useQuery({
    queryKey: ["kill_drops", deathRecordId],
    enabled: isKill && !!user && !isViewer,
    queryFn: () => fetchKillDrops(deathRecordId!),
  });

  // ── adding a drop: search the game catalog, or keep the typed name ──
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<CatalogItem | null>(null);
  const [qty, setQty] = useState(1);
  const [results, setResults] = useState<CatalogItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gameRef = useRef<string | null>(null);

  useEffect(() => {
    if (!adding || picked) return;
    const q = query.trim();
    if (q.length < 2) { setResults([]); return; }
    let stale = false;
    const t = setTimeout(async () => {
      try {
        if (gameRef.current === null) gameRef.current = await resolveCatalogGame((currentServer as any)?.game || null);
        if (!gameRef.current) return;
        const found = await searchGameCatalog(gameRef.current, q, { limit: 8 });
        if (!stale) setResults(found);
      } catch { if (!stale) setResults([]); }
    }, 250);
    return () => { stale = true; clearTimeout(t); };
  }, [query, adding, picked, currentServer]);

  const reset = () => { setAdding(false); setQuery(""); setPicked(null); setQty(1); setResults([]); setError(null); };

  const save = async () => {
    const name = picked?.name ?? query.trim();
    if (!name || !deathRecordId) return;
    setBusy(true); setError(null);
    try {
      await addKillDrop(deathRecordId, { itemName: name, quantity: Math.max(1, Math.floor(qty) || 1), catalogItemId: picked?.id ?? null, imageUrl: picked?.image_url ?? null });
      await qc.invalidateQueries({ queryKey: ["kill_drops", deathRecordId] });
      reset();
    } catch (e: any) {
      setError(e?.message || tr("Could not save"));
    } finally { setBusy(false); }
  };

  const remove = async (id: string) => {
    try { await removeKillDrop(id); } catch { /* the list below shows what is really there */ }
    qc.invalidateQueries({ queryKey: ["kill_drops", deathRecordId] });
  };

  const shotList = shots.data ?? [];
  const dropList = drops.data ?? [];
  if (!user || isViewer) return null;

  return (
    <div className="space-y-3 mb-3">
      {/* Check-in screenshots */}
      {(shots.isLoading || shotList.length > 0) && (
        <div>
          <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider mb-1 flex items-center gap-1">
            <Camera className="w-3 h-3" />{trj("Check-in screenshots ({count})", { count: shotList.length })}
          </p>
          {shots.isLoading ? (
            <Loader2 className="w-4 h-4 animate-spin text-(--g-52525b)" />
          ) : (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {shotList.map((s, i) => (
                <button key={s.path} type="button" onClick={() => onOpenImage(shotList.map(x => x.url), i)}
                  className="shrink-0 text-left group" title={s.member_name}>
                  <img src={s.url} alt={s.member_name} loading="lazy"
                    className="h-20 w-32 rounded-lg object-cover border border-(--g-27272a) group-hover:border-(--g-52525b) transition" />
                  <span className="block w-32 truncate text-[10px] text-(--g-71717a) mt-0.5">{s.member_name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Drop from the boss */}
      {isKill && (
        <div>
          <div className="flex items-center justify-between mb-1">
            <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider flex items-center gap-1">
              <Gem className="w-3 h-3 text-amber-400" />{trj("Drop ({count})", { count: dropList.length })}
            </p>
            {canAdd && !adding && (
              <button type="button" onClick={() => setAdding(true)}
                className="flex items-center gap-1 text-[11px] font-medium text-(--g-a1a1aa) hover:text-(--g-fafafa) px-2 py-0.5 rounded-md border border-(--g-27272a) hover:bg-(--g-27272a) transition">
                <Plus className="w-3 h-3" />{tr("Add drop")}
              </button>
            )}
          </div>

          {dropList.length === 0 && !adding && !drops.isLoading && (
            <p className="text-xs text-(--g-52525b)">{tr("No drop recorded yet")}</p>
          )}
          {dropList.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {dropList.map(d => (
                <span key={d.id} className="group inline-flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-lg bg-(--g-09090b) border border-(--g-27272a) text-xs text-(--g-d4d4d8)">
                  {d.image_url
                    ? <img src={d.image_url} alt="" className="w-5 h-5 rounded object-contain" />
                    : <Gem className="w-4 h-4 text-amber-400 mx-0.5" />}
                  <span className="max-w-[180px] truncate">{d.item_name}</span>
                  {d.quantity > 1 && <span className="font-mono text-(--g-71717a)">×{d.quantity}</span>}
                  {canAdd && (
                    <button type="button" onClick={() => remove(d.id)} title={tr("Remove")}
                      className="ml-0.5 text-(--g-52525b) hover:text-red-400 transition">
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          {adding && (
            <div className="mt-2 p-2 rounded-lg border border-(--g-27272a) bg-(--g-09090b) space-y-2">
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-(--g-52525b)" />
                  <input autoFocus value={picked ? picked.name : query}
                    onChange={e => { setPicked(null); setQuery(e.target.value); }}
                    onKeyDown={e => { if (e.key === "Enter") save(); if (e.key === "Escape") reset(); }}
                    placeholder={tr("Item name")}
                    className="w-full pl-7 pr-2 py-1.5 rounded-md bg-(--g-18181b) border border-(--g-27272a) text-xs text-(--g-fafafa) outline-none focus:border-(--g-52525b)" />
                </div>
                <input type="number" min={1} value={qty} onChange={e => setQty(Number(e.target.value))} title={tr("Quantity")}
                  className="w-16 px-2 py-1.5 rounded-md bg-(--g-18181b) border border-(--g-27272a) text-xs text-(--g-fafafa) outline-none focus:border-(--g-52525b)" />
              </div>
              {!picked && results.length > 0 && (
                <div className="max-h-48 overflow-y-auto rounded-md border border-(--g-27272a) divide-y divide-(--g-27272a)">
                  {results.map(r => (
                    <button key={r.id} type="button" onClick={() => { setPicked(r); setResults([]); }}
                      className="w-full flex items-center gap-2 px-2 py-1.5 text-left text-xs text-(--g-d4d4d8) hover:bg-(--g-27272a) transition">
                      {r.image_url ? <img src={r.image_url} alt="" className="w-5 h-5 rounded object-contain" /> : <Gem className="w-4 h-4 text-amber-400" />}
                      <span className="truncate flex-1">{r.name}</span>
                      {r.grade && <span className="text-[10px] font-mono text-(--g-71717a)">{r.grade}</span>}
                    </button>
                  ))}
                </div>
              )}
              {error && <p className="text-[11px] text-red-400">{error}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={reset} className="px-2.5 py-1 rounded-md text-xs text-(--g-a1a1aa) hover:text-(--g-fafafa) transition">{tr("Cancel")}</button>
                <button type="button" onClick={save} disabled={busy || !(picked?.name ?? query.trim())}
                  className="px-2.5 py-1 rounded-md text-xs font-semibold bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) disabled:opacity-40 transition flex items-center gap-1">
                  {busy && <Loader2 className="w-3 h-3 animate-spin" />}{tr("Add")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
