import { useState, useEffect, useRef, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X, Crown, Timer, Users, Loader2 } from "lucide-react";
import { getActiveAuctions, getAuctionBids, type DkpBid } from "@/entities/dkp/dkp";
import { supabase } from "@/entities";
import { rarityColor, rarityGlow, fetchItemRarities } from "@/entities/boss/rarity";
import { useServerNowSec, serverRemainingMs } from "@/shared/hooks/useSharedTick";

import { tr, trj } from "@/shared/i18n";
const FEED_PAGE = 100;

export default function AuctionTheater({
  auctionId,
  serverId,
  onClose,
}: {
  auctionId: string;
  serverId: string;
  onClose: () => void;
}) {
  const bidScrollRef = useRef<HTMLDivElement>(null);

  // Server-corrected shared ticker drives the countdown (one interval
  // app-wide; renders server time, not the device clock).
  const now = useServerNowSec();

  // Initial load only — after that, every bid arrives as a broadcast event and
  // applyBidEvent writes it into these exact cache keys. The long staleTime is
  // deliberate: a remount must not refetch what events keep current.
  const { data: auction } = useQuery({
    queryKey: ["dkp_theater_auction", serverId, auctionId],
    queryFn: async () => {
      const auctions = await getActiveAuctions(serverId);
      return auctions.find(a => a.auction_id === auctionId) ?? null;
    },
    staleTime: 60_000,
  });

  // Per-auction, keyset-paginated feed — the old get_active_bids call pulled
  // every bid on the server (7k+ rows on busy servers) to render one auction.
  const queryClient = useQueryClient();
  const { data: bids = [] } = useQuery({
    queryKey: ["dkp_theater_bids", serverId, auctionId],
    queryFn: () => getAuctionBids(auctionId, FEED_PAGE),
    staleTime: 60_000,
  });

  // "Load older": append the next page below the oldest loaded bid. maybeMore
  // heuristic: a page shorter than the limit means the history is exhausted.
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const maybeMore = !exhausted && bids.length >= FEED_PAGE;
  const loadOlder = async () => {
    if (loadingOlder || bids.length === 0) return;
    setLoadingOlder(true);
    try {
      const oldest = bids.reduce((min: DkpBid, b: DkpBid) => (b.created_at < min.created_at ? b : min), bids[0]);
      const older = await getAuctionBids(auctionId, FEED_PAGE, oldest.created_at);
      if (older.length < FEED_PAGE) setExhausted(true);
      if (older.length > 0) {
        queryClient.setQueryData<DkpBid[]>(["dkp_theater_bids", serverId, auctionId], (cur) => {
          const seen = new Set((cur ?? []).map((b) => b.id));
          return [...(cur ?? []), ...older.filter((b) => !seen.has(b.id))];
        });
      }
    } finally { setLoadingOlder(false); }
  };

  const relevantBids = useMemo(() =>
    [...bids].sort((a: DkpBid, b: DkpBid) => b.bid_amount - a.bid_amount),
    [bids]
  );

  // Fetch game rarities for color lookups
  const { data: rarities = [] } = useQuery({
    queryKey: ["auction_rarities", serverId],
    queryFn: async () => {
      const { data: srv } = await supabase.from("servers").select("game").eq("id", serverId).single();
      if (!srv?.game) return [];
      return fetchItemRarities(srv.game);
    },
    staleTime: 60_000,
  });

  // Track new bids for slide-up animation via persistent version counter
  const recentBidIds = useRef<Set<string>>(new Set());
  const animVersion = useRef(0);
  const bidAnimMap = useRef<Map<string, number>>(new Map());

  const currentIds = new Set(relevantBids.map(b => b.id));
  for (const id of currentIds) {
    if (!recentBidIds.current.has(id) && !bidAnimMap.current.has(id)) {
      animVersion.current++;
      bidAnimMap.current.set(id, animVersion.current);
    }
  }
  recentBidIds.current = currentIds;
  for (const id of bidAnimMap.current.keys()) {
    if (!currentIds.has(id)) bidAnimMap.current.delete(id);
  }

  const isNew = (bidId: string) => bidAnimMap.current.has(bidId) && bidAnimMap.current.get(bidId)! === animVersion.current;

  const topTwo = relevantBids.slice(0, 2);
  const bidHistory = relevantBids.slice(2);

  // Auto-scroll bid history to top (newest/highest bids first)
  useEffect(() => {
    if (bidScrollRef.current) {
      bidScrollRef.current.scrollTop = 0;
    }
  }, [bids.length]);

  // Compute time remaining, per the server's clock
  const endTime = auction ? new Date(auction.bid_end_time).getTime() : now;
  const remainingMs = auction ? serverRemainingMs(auction.bid_end_time, now) : 0;
  const ended = remainingMs <= 0;
  const totalMs = auction ? endTime - new Date(auction.created_at).getTime() : 3600_000;
  const pctRemaining = totalMs > 0 ? Math.min(100, Math.max(0, (remainingMs / totalMs) * 100)) : 0;
  const mins = Math.floor(remainingMs / 60_000);
  const secs = Math.floor((remainingMs % 60_000) / 1000);
  const timeStr = ended ? "Ended" : `${mins}:${secs.toString().padStart(2, "0")}`;

  const rarity = auction?.rarity ?? "common";
  const rarityColStr = rarityColor(rarity, rarities as any[]);
  const rarityGlStr = rarityGlow(rarity, rarities as any[]);
  const rarityLabel = rarity;

  const barColor = remainingMs < 60_000 ? "#71717a"
    : remainingMs < 300_000 ? "#ef4444"
    : remainingMs < 900_000 ? "#f59e0b"
    : "#22c55e";

  if (!auction) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80" onClick={onClose}>
        <div className="text-(--g-71717a) text-sm">{tr("Auction not found or already resolved.")}</div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85" onClick={onClose}>
      <div
        className="relative w-full max-w-2xl mx-4 rounded-2xl border overflow-hidden flex flex-col"
        style={{
          background: "linear-gradient(180deg, #0c0a09 0%, #09090b 100%)",
          borderColor: rarityColStr + "40",
          boxShadow: `0 0 80px ${rarityGlStr}, 0 0 200px ${rarityGlStr}`,
          maxHeight: "90vh",
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* Close button */}
        <button onClick={onClose} className="absolute top-4 right-4 z-10 p-1.5 rounded-lg bg-black/40 text-(--g-71717a) hover:text-(--g-fafafa) transition-colors">
          <X className="w-5 h-5" />
        </button>

        {/* Header */}
        <div className="flex items-center justify-center gap-2 px-6 pt-6 pb-2">
          <Crown className="w-5 h-5 text-amber-400" />
          <h2 className="text-sm font-bold text-amber-400 uppercase tracking-widest">{tr("Auction Theater")}</h2>
        </div>

        {/* Item showcase */}
        <div className="flex flex-col items-center px-6 py-4">
          {auction.image_url && (
            <div
              className="w-24 h-24 rounded-2xl overflow-hidden mb-3"
              style={{ boxShadow: `0 0 40px ${rarityGlStr}`, backgroundColor: rarityColStr + "18" }}
            >
              <img src={auction.image_url} alt="" className="w-full h-full object-cover" />
            </div>
          )}
          <h1
            className="text-2xl font-extrabold text-center"
            style={{ color: rarityColStr, textShadow: `0 0 20px ${rarityGlStr}` }}
          >
            {auction.item_name}
          </h1>
          <div className="flex items-center gap-2 mt-1">
            <span
              className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full"
              style={{ background: rarityColStr + "20", color: rarityColStr }}
            >
              {rarityLabel}
            </span>
            {auction.guild_name && (
              <span className="text-[11px] text-(--g-71717a)">{trj("· {guild_name} only", { guild_name: auction.guild_name })}</span>
            )}
            {auction.quantity > 1 && (
              <span className="text-[11px] text-(--g-71717a)">{trj("· x{quantity}", { quantity: auction.quantity })}</span>
            )}
          </div>
        </div>

        {/* Countdown */}
        <div className="px-6 pb-1">
          <div className="flex items-center justify-between text-[11px] text-(--g-71717a) mb-1">
            <span className="flex items-center gap-1"><Timer className="w-3 h-3" />{ended ? tr("Ended") : tr("Remaining")}</span>
            <span className={`font-mono font-bold ${ended ? "text-red-400 animate-pulse" : ""}`} style={{ color: ended ? undefined : barColor }}>{timeStr}</span>
          </div>
          <div className="h-2 rounded-full bg-(--g-27272a) overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-1000"
              style={{ width: `${pctRemaining}%`, background: barColor }}
            />
          </div>
        </div>

        {/* Top 2 bidders */}
        <div className={`grid gap-3 px-6 py-4 ${topTwo.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
          {topTwo.length > 0 ? (
            topTwo.map((b: DkpBid, i: number) => (
              <div
                key={b.member_id}
                className={`relative rounded-xl p-4 text-center overflow-hidden ${isNew(b.id) ? "animate-slide-up" : ""} ${topTwo.length === 1 ? "max-w-[240px] mx-auto w-full" : ""}`}
                style={{
                  background: i === 0 ? rarityColStr + "10" : "#18181b",
                  border: `1px solid ${i === 0 ? rarityColStr + "40" : "#27272a"}`,
                }}
              >
                {i === 0 && (
                  <div className="absolute top-2 left-1/2 -translate-x-1/2">
                    <Crown className="w-4 h-4" style={{ color: rarityColStr }} />
                  </div>
                )}
                <p className="text-[13px] font-bold text-(--g-fafafa) mt-2 truncate">{b.member_name}</p>
                <p
                  className="text-2xl font-extrabold mt-1 tabular-nums"
                  style={{ color: i === 0 ? rarityColStr : "#a1a1aa" }}
                >
                  {b.bid_amount}
                </p>
                <p className="text-[11px] text-(--g-52525b)">{tr("DKP")}</p>
              </div>
            ))
          ) : (
            <div className="col-span-2 text-center py-6 text-(--g-52525b) text-sm">
              <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />{tr("No bids yet — be the first!")}</div>
          )}
        </div>

        {/* Bid history */}
        {bidHistory.length > 0 && (
          <div ref={bidScrollRef} className="flex-1 overflow-y-auto px-6 pb-2 max-h-32">
            <p className="text-[11px] text-(--g-52525b) uppercase tracking-wider mb-2">{tr("Bid History")}</p>
            <div className="space-y-1">
              {bidHistory.map((b: DkpBid) => (
                <div key={b.id} className={`flex items-center justify-between text-[11px] ${isNew(b.id) ? "animate-slide-up" : ""}`}>
                  <span className="text-(--g-a1a1aa) truncate flex-1">{b.member_name}</span>
                  <span className="font-bold tabular-nums text-(--g-71717a) ml-2">{b.bid_amount}</span>
                </div>
              ))}
            </div>
            {maybeMore && (
              <button onClick={loadOlder} disabled={loadingOlder}
                className="w-full mt-2 py-1 text-[11px] text-(--g-52525b) hover:text-(--g-a1a1aa) transition disabled:opacity-50">
                {loadingOlder ? <Loader2 className="w-3 h-3 animate-spin mx-auto" /> : tr("Load older bids")}
              </button>
            )}
          </div>
        )}

      </div>
    </div>
  );
}

