import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useLeaderboard, type LeaderboardPeriod } from "@/features/checkin/model/useAttendance";
import { useLeaderboardSnapshots } from "@/features/leaderboard/model/useLeaderboardSnapshots";
import { useEscapeKey } from "@/shared/hooks/useEscapeKey";
import { guildColor } from "@/shared/config/constants";
import { useAuth } from "@/entities/session/AuthContext";
import { useToast } from "@/shared/ui/ToastContext";
import { useServerId, useServer, useHasPermission } from "@/entities/server/ServerContext";
import { useServerTimezone } from "@/entities/server/useServerTimezone";
import { useUserTimezone } from "@/shared/hooks/useUserTimezone";
import { fetchMemberKills, fetchMemberActivityHistory, type MemberBossKill, type MemberActivityAttendance, isSupabaseConfigured, fetchGuilds, adjustMemberPoints, fetchPointAdjustments, fetchPointRules, resetGuildPoints, supabase, uniqueChannelName } from "@/entities";
import { useAttendance } from "@/features/checkin/model/useAttendance";
import { useMembers } from "@/features/member/model/useMembers";
import type { Guild, LeaderboardSnapshot, PointAdjustment } from "@/shared/types";
import { Trophy, Medal, Crown, Users, Loader2, X, Skull, CheckCheck, History, ChevronRight, ChevronLeft, Search, Shield, Plus, Minus, Edit3, RotateCcw, Calendar, Sword, Swords, ShieldHalf, ShieldCheck, Crosshair, Wand, Heart, Zap, Flame, Snowflake, Star, Anchor, Gavel, Axe, Target, Footprints, HandMetal, Tag, AlertTriangle } from "lucide-react";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { BossImage } from "@/features/boss/ui/BossImage";
import { ExpiredGate } from "@/features/server/ui/ExpiredGate";

import { tr, trj, LOCALE } from "@/shared/i18n";
const rankColors: Record<number, { icon: React.ReactNode; text: string; bg: string }> = {
  1: {
    icon: <Crown className="w-5 h-5 text-(--g-fafafa)" />,
    text: "text-(--g-fafafa)",
    bg: "bg-(--g-18181b) border-(--g-27272a)",
  },
  2: {
    icon: <Medal className="w-5 h-5 text-(--g-d4d4d8)" />,
    text: "text-(--g-d4d4d8)",
    bg: "bg-(--g-18181b) border-(--g-27272a)",
  },
  3: {
    icon: <Medal className="w-5 h-5 text-(--g-a1a1aa)" />,
    text: "text-(--g-a1a1aa)",
    bg: "bg-(--g-18181b) border-(--g-27272a)",
  },
};

/** Convert a YYYY-MM-DD date range to UTC ISO strings, interpreting dates in the given timezone */
function getUtcDayRange(startDateStr: string, endDateStr: string, timezone: string): { start: string; end: string } {
  const toUtc = (dateStr: string, isEnd: boolean): string => {
    const [y, m, d] = dateStr.split("-").map(Number);
    // Use noon UTC on that date to determine the timezone offset (handles DST)
    const utcNoon = Date.UTC(y, m - 1, d, 12, 0, 0);
    const tzTime = new Date(utcNoon).toLocaleTimeString("en-US" /* fixed: parsed below */, {
      timeZone: timezone, hour: "2-digit", minute: "2-digit", hour12: false,
    });
    const [tzH, tzM] = tzTime.split(":").map(Number);
    // Offset in ms: positive = target timezone is ahead of UTC
    const offsetMs = ((tzH - 12) * 60 + tzM) * 60000;
    // Midnight in target timezone = midnight UTC - offset
    const startMs = Date.UTC(y, m - 1, d) - offsetMs;
    return new Date(isEnd ? startMs + 86400000 - 1 : startMs).toISOString();
  };
  return { start: toUtc(startDateStr, false), end: toUtc(endDateStr, true) };
}

/** The expiry gate sits in a wrapper so it can never change the hook count of the
 *  view below it. `currentServer` resolves asynchronously, so an early return inside
 *  the view drops every hook after it on the second render and crashes React with
 *  "rendered fewer hooks than expected". */
export function LeaderboardView() {
  const { currentServer } = useServer();
  if (currentServer?.isExpired) return <ExpiredGate page={tr("Leaderboard")} />;
  return <LeaderboardViewContent />;
}

function LeaderboardViewContent() {
  // ── Period tabs (synced to URL) ──
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const period = (searchParams.get("period") as LeaderboardPeriod) || "weekly";
  const setPeriod = (p: LeaderboardPeriod) => {
    if (p === "all") {
      navigate("/leaderboard?period=all", { replace: true });
    } else {
      navigate("/leaderboard", { replace: true });
    }
  };
  const { data: entries = [], isLoading } = useLeaderboard(period);
  const { user, isViewer, userRole } = useAuth();
  const isAdmin = userRole === "admin";
  const { toast } = useToast();
  const serverId = useServerId();
  const queryClient = useQueryClient();
  const configured = isSupabaseConfigured();

  // Helper: fetch all rows with pagination to avoid PostgREST 1000-row limit

  // Selected member for kill history modal
  const [selectedMember, setSelectedMember] = useState<{ id: string; name: string } | null>(null);
  const [memberKills, setMemberKills] = useState<MemberBossKill[]>([]);
  const [memberActivities, setMemberActivities] = useState<MemberActivityAttendance[]>([]);
  const [memberAdjustments, setMemberAdjustments] = useState<PointAdjustment[]>([]);
  const [killsLoading, setKillsLoading] = useState(false);

  // Participant modal (when clicking a boss in kill history)
  const [participantDeathId, setParticipantDeathId] = useState<string | null>(null);
  const [participantActivityInstanceId, setParticipantActivityInstanceId] = useState<string | null>(null);
  const [participantBossName, setParticipantBossName] = useState("");
  const [participantDeathTime, setParticipantDeathTime] = useState("");

  // Leaderboard snapshots
  const { snapshots, finalizeResults, deleteSnapshot, viewingSnapshot, loadSnapshot, clearViewing } =
    useLeaderboardSnapshots();
  const [finalizing, setFinalizing] = useState(false);
  const [showSnapshots, setShowSnapshots] = useState<string | null>(null);
  const prevShowSnapshots = useRef<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [guildFilter, setGuildFilter] = useState<string>("all");
  const [showFinalizeConfirm, setShowFinalizeConfirm] = useState<string | null>(null);
  const [finalizeTime, setFinalizeTime] = useState("");
  const [showUnfinalizeConfirm, setShowUnfinalizeConfirm] = useState<{ id: string; period: string; label: string } | null>(null);
  const [unfinalizing, setUnfinalizing] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState<string | null>(null);
  const [resetLoading, setResetLoading] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);

  // Attendance export state
  const { currentServer } = useServer();
  const serverTimezone = useServerTimezone();
  const todayInServerTz = (() => { const d = new Date(); return d.toLocaleDateString("en-CA", { timeZone: serverTimezone }); })();
  const weekAgoInServerTz = (() => { const d = new Date(Date.now() - 6 * 86400000); return d.toLocaleDateString("en-CA", { timeZone: serverTimezone }); })();
  const [showExport, setShowExport] = useState<string | null>(null);
  const [exportStartDate, setExportStartDate] = useState(weekAgoInServerTz);
  const [exportEndDate, setExportEndDate] = useState(todayInServerTz);
  const [exportLoading, setExportLoading] = useState(false);
  const [exportRankingsOnly, setExportRankingsOnly] = useState(false);

  // Point adjustment modal state
  const { timezone: userTz } = useUserTimezone(currentServer?.timezone);
  const canAdjustPoints = useHasPermission("can_manage_points");
  const canExportAttendance = useHasPermission("can_manage_points");
  const isStaff = !isViewer && (currentServer?.role === "owner" || currentServer?.role === "moderator");
  const [carouselPage, setCarouselPage] = useState(0);
  const touchStartX = useRef(0);
  const touchDeltaX = useRef(0);
  const isSwiping = useRef(false);

  // Responsive items per page: 2 on lg+ screens, 1 on smaller
  const [itemsPerPage, setItemsPerPage] = useState(() => window.innerWidth >= 1024 ? 2 : 1);
  useEffect(() => {
    const update = () => setItemsPerPage(window.innerWidth >= 1024 ? 2 : 1);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const [adjustMember, setAdjustMember] = useState<{ id: string; name: string; points: number } | null>(null);
  const [adjustValue, setAdjustValue] = useState(0);
  const [adjustReason, setAdjustReason] = useState("");
  const [adjustLoading, setAdjustLoading] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);
  const [adjustHistory, setAdjustHistory] = useState<PointAdjustment[]>([]);
  const [showAdjustHistory, setShowAdjustHistory] = useState<string | null>(null);
  useEscapeKey(() => {
    setSelectedMember(null);
    setShowSnapshots(null);
    setShowFinalizeConfirm(null);
    setShowResetConfirm(null);
    setShowExport(null);
    setShowAdjustHistory(null);
  });

  // Fetch guilds and members for filtering
  const { data: members = [] } = useMembers();
  const [guilds, setGuilds] = useState<Guild[]>([]);
  const [guildsLoading, setGuildsLoading] = useState(true);
  useEffect(() => {
    if (!currentServer?.id) return;
    setGuildsLoading(true);
    fetchGuilds(currentServer.id)
      .then(setGuilds)
      .catch(() => setGuilds([]))
      .finally(() => setGuildsLoading(false));
  }, [currentServer?.id]);

  // Build member-guild lookup
  const memberGuildMap = new Map(members.map(m => [m.id, m.guild_id]));
  const memberGuildNameMap = new Map(members.map(m => { const g = guilds.find(g => g.id === m.guild_id); return [m.id, g?.name ?? null] as const; }));

  // ── Class system (icons + colors from server_classes table) ──
  const [classes, setClasses] = useState<string[]>([]);
  const [classIcons, setClassIcons] = useState<Record<string, string>>({});
  const [classColors, setClassColors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!serverId) return;
    supabase.from("server_classes")
      .select("name, icon, color")
      .eq("server_id", serverId)
      .order("name")
      .then(({ data }) => {
        if (data) {
          setClasses((data as any[]).map(r => r.name));
          const icons: Record<string, string> = {};
          const colors: Record<string, string> = {};
          (data as any[]).forEach(r => { icons[r.name] = r.icon; colors[r.name] = r.color; });
          setClassIcons(icons);
          setClassColors(colors);
        }
      });
  }, [serverId]);

  const CLASS_ICONS: { name: string; icon: React.ElementType; label: string }[] = [
    { name: "Sword", icon: Sword, label: tr("Sword / Greatsword") },
    { name: "Swords", icon: Swords, label: tr("Dual Daggers / Blades") },
    { name: "HandMetal", icon: HandMetal, label: tr("Knuckles / Fist") },
    { name: "ShieldIcon", icon: Shield, label: tr("Tank / Defense") },
    { name: "ShieldHalf", icon: ShieldHalf, label: tr("Sword & Shield") },
    { name: "ShieldCheck", icon: ShieldCheck, label: tr("Battle Shield / Paladin") },
    { name: "Gavel", icon: Gavel, label: tr("Hammer / Warhammer") },
    { name: "Axe", icon: Axe, label: tr("Axe / Great Axe") },
    { name: "Crosshair", icon: Crosshair, label: tr("Ranger / Crossbow") },
    { name: "Target", icon: Target, label: tr("Bow / Marksman") },
    { name: "Wand", icon: Wand, label: tr("Staff / Battlestaff") },
    { name: "Heart", icon: Heart, label: tr("Healer / Support") },
    { name: "Zap", icon: Zap, label: tr("Lightning / Elemental") },
    { name: "Flame", icon: Flame, label: tr("Fire Mage / Pyro") },
    { name: "Snowflake", icon: Snowflake, label: tr("Ice Mage / Cryo") },
    { name: "SkullIcon", icon: Skull, label: tr("Dark / Necromancer") },
    { name: "Star", icon: Star, label: tr("Rare / Special") },
    { name: "Crown", icon: Crown, label: tr("Leader / Officer") },
    { name: "Anchor", icon: Anchor, label: tr("Defense / Anchor") },
    { name: "Footprints", icon: Footprints, label: tr("Scout / Rogue") },
  ];
  const getClassIcon = (iconName: string) => {
    const entry = CLASS_ICONS.find(c => c.name === iconName);
    return entry ? entry.icon : Tag;
  };

  // Build member name → class lookup
  const memberClassMap = useMemo(() => {
    const map: Record<string, string | null> = {};
    members.forEach(m => { map[m.name] = m.class ?? null; });
    return map;
  }, [members]);

  const renderClassBadge = (memberName: string) => {
    const cls = memberClassMap[memberName];
    if (!cls) return null;
    const iconName = classIcons[cls];
    const color = classColors[cls];
    const IconComp = iconName ? getClassIcon(iconName) : null;
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium shrink-0"
        style={{ backgroundColor: color ? `${color}20` : undefined, color: color ?? undefined, border: color ? `1px solid ${color}40` : undefined }}
        title={cls}
      >
        {IconComp && <IconComp className="w-3 h-3" />}
        {cls}
      </span>
    );
  };

  const filteredEntries = (() => { let r = entries; if (searchQuery.trim()) { const q = searchQuery.toLowerCase(); r = r.filter(e => e.name.toLowerCase().includes(q)); } return r; })();

  const guildGroups = (() => { const g = new Map<string | null, typeof entries>(); for (const e of filteredEntries) { const n = memberGuildNameMap.get(e.id) ?? null; if (!g.has(n)) g.set(n, []); g.get(n)!.push(e); } return [...g.entries()].sort(([a],[b]) => a === null ? 1 : b === null ? -1 : a.localeCompare(b)); })();

  // Group guild groups into carousel pages (2 per page on lg+, 1 on mobile)
  const carouselPages = useMemo(() => {
    const pages: (typeof guildGroups)[] = [];
    for (let i = 0; i < guildGroups.length; i += itemsPerPage) {
      pages.push(guildGroups.slice(i, i + itemsPerPage));
    }
    return pages;
  }, [guildGroups, itemsPerPage]);

  // Swipe handlers (must be after guildGroups)
  const handleSwipeStart = useCallback((clientX: number) => {
    touchStartX.current = clientX;
    isSwiping.current = true;
  }, []);

  const handleSwipeMove = useCallback((clientX: number) => {
    if (!isSwiping.current) return;
    touchDeltaX.current = clientX - touchStartX.current;
  }, []);

  const handleSwipeEnd = useCallback(() => {
    if (!isSwiping.current) return;
    isSwiping.current = false;
    const threshold = 50;
    if (touchDeltaX.current > threshold) {
      setCarouselPage(p => p === 0 ? carouselPages.length - 1 : p - 1);
    } else if (touchDeltaX.current < -threshold) {
      setCarouselPage(p => p >= carouselPages.length - 1 ? 0 : p + 1);
    }
    touchDeltaX.current = 0;
  }, [carouselPages.length]);

  useEffect(() => { if (!serverId) return; const s = localStorage.getItem(`raidscout-carousel-${serverId}`); if (s) setCarouselPage(parseInt(s, 10)); }, [serverId]);
  useEffect(() => { if (serverId) localStorage.setItem(`raidscout-carousel-${serverId}`, String(carouselPage)); }, [carouselPage, serverId]);
  useEffect(() => { setCarouselPage(p => p >= carouselPages.length && carouselPages.length > 0 ? carouselPages.length - 1 : p); }, [carouselPages.length]);

  // Auto-open member from URL param (linked from History page)
  useEffect(() => {
    const memberName = searchParams.get("member");
    if (memberName && entries.length > 0) {
      const entry = entries.find((e) => e.name.toLowerCase() === memberName.toLowerCase());
      if (entry) {
        setSelectedMember({ id: entry.id, name: entry.name });
        setKillsLoading(true);
        // Calculate period start, accounting for last finalized snapshot reset
        (async () => {
          let since = "1970-01-01T00:00:00Z";
          try { const { data: snaps } = await supabase.from("leaderboard_snapshots").select("finalized_at").eq("period", period).eq("server_id", serverId).order("finalized_at", { ascending: false }).limit(1); if (snaps && snaps.length > 0) since = (snaps[0] as any).finalized_at; } catch (err) { console.error("[Leaderboard] snapshot fetch failed:", err); }
          const [kills, activities, adjustments] = await Promise.all([
            fetchMemberKills(entry.id, since, serverId, serverTimezone).catch(() => [] as MemberBossKill[]),
            fetchMemberActivityHistory(entry.id, since, serverId).catch(() => [] as MemberActivityAttendance[]),
            fetchPointAdjustments(serverId!, entry.id, since).catch(() => [] as PointAdjustment[]),
          ]);
          setMemberKills(kills);
          setMemberActivities(activities);
          setMemberAdjustments(adjustments);
          setKillsLoading(false);
        })();
        // Clear the param so it doesn't re-trigger
        searchParams.delete("member");
        setSearchParams(searchParams, { replace: true });
      }
    }
  }, [entries]);

  // ── Realtime: refresh leaderboard when any boss is killed ──
  useEffect(() => {
    if (!configured || !serverId) return;

    const channel = supabase
      .channel(uniqueChannelName(`leaderboard-live-${serverId}`))
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "death_records", filter: `server_id=eq.${serverId}` },
        () => {
          queryClient.invalidateQueries({ queryKey: ["leaderboard"] });
        }
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR") {
          console.error("Leaderboard realtime channel error");
        }
      });

    return () => {
      supabase.removeChannel(channel).catch(() => {});
    };
  }, [configured, serverId, queryClient]);

  const formatDate = (iso: string | null) => {
    if (!iso) return "Never";
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  if (isLoading || guildsLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-8 h-8 text-(--g-a1a1aa) animate-spin" />
      </div>
    );
  }

  const buildSnapshotShareText = (snap: LeaderboardSnapshot) => {
    const periodLabel = snap.period.startsWith("weekly") ? "Weekly" : snap.period.startsWith("monthly") ? "Monthly" : tr("All Time");
    // Compute date range for display
    const finalized = new Date(snap.finalized_at);
    const rawPs = (snap as any).period_start;
    let ps: Date;
    if (rawPs && new Date(rawPs).getTime() > 86400000) {
      ps = new Date(rawPs);
    } else {
      const prevSnap = snapshots.filter(s => s.period === snap.period && new Date(s.finalized_at) < finalized).sort((a, b) => new Date(b.finalized_at).getTime() - new Date(a.finalized_at).getTime())[0];
      if (prevSnap) { ps = new Date(prevSnap.finalized_at); }
      else { ps = new Date(finalized); ps.setDate(ps.getDate() - 7); ps.setHours(0, 0, 0, 0); }
    }
    const fmtDate = (d: Date) => d.toLocaleDateString(LOCALE, { month: "short", day: "numeric" });
    const range = `${fmtDate(ps)} → ${fmtDate(finalized)}`;
    const lines = snap.rankings.map((r, i) => {
      const medal = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}.`;
      return tr("{medal} {memberName} — {points} pts", { medal, memberName: r.memberName, points: r.points });
    });
    return tr("🏆 {name} — {periodLabel} Results ({range})\n\n{join}\n\n📊 raidscout.com", { name: currentServer?.name, periodLabel, range, join: lines.join("\n") });
  };

  // ── Attendance Export ─────────────────────────────────────

  const handleExportAttendance = async () => {
    if (!exportStartDate || !exportEndDate || !serverId || !showExport) return;
    const guildName = showExport;
    setExportLoading(true);
    try {
      const guild = guilds.find(g => g.name === guildName);
      if (!guild) { alert(tr("Guild not found.")); setExportLoading(false); return; }

      // Interpret dates as server-timezone calendar days, then convert to UTC for DB comparison
      const { start: startISO, end: endISO } = getUtcDayRange(exportStartDate, exportEndDate, serverTimezone);

      // Fetch members of this guild
      const { data: guildMembers } = await supabase
        .from("members")
        .select("id,name")
        .eq("guild_id", guild.id)
        .eq("server_id", serverId);
      if (!guildMembers?.length) { alert(tr("No members in this guild.")); setExportLoading(false); return; }
      const memberMap = new Map(guildMembers.map((m: any) => [m.id, m.name]));
      const memberIds = guildMembers.map((m: any) => m.id);

      // Fetch ALL death records where this guild's members participated (not just owned by guild)
      // Step 1: find which deaths guild members attended
      const { data: attForDeaths } = await supabase
        .from("attendance_records")
        .select("death_record_id")
        .in("member_id", memberIds);
      const allParticipatedDeathIds = [...new Set((attForDeaths || []).map((a: any) => a.death_record_id))];
      
      // Step 2: also include deaths owned by this guild
      const { data: ownedDeaths } = await supabase
        .from("death_records")
        .select("id")
        .eq("owner_guild_id", guild.id)
        .gte("death_time", startISO)
        .lte("death_time", endISO);
      const ownedDeathIds = (ownedDeaths || []).map((d: any) => d.id);
      
      // Step 3: combine and filter by date range
      const candidateDeathIds = [...new Set([...allParticipatedDeathIds, ...ownedDeathIds])];
      if (!candidateDeathIds.length) {
        // No boss kills — check if there are activities instead
        const { data: actCheck } = await supabase
          .from("activity_attendance")
          .select("activity_instance_id")
          .in("member_id", memberIds)
          .eq("present", true)
          .limit(1);
        if (!actCheck?.length) {
          alert(tr("No boss kills or activities for ") + guildName + tr(" members in this date range."));
          setExportLoading(false);
          return;
        }
        // Continue with empty deaths — activities will populate the export
      }

      let deaths: any[] = [];
      let deathIds: string[] = [];
      let bossIds: string[] = [];
      if (candidateDeathIds.length > 0) {
        const { data: d, error: deathsErr } = await supabase
          .from("death_records")
          .select("id,boss_id,death_time,party_leaders,owner_guild_id,looted_by")
          .in("id", candidateDeathIds)
          .gte("death_time", startISO)
          .lte("death_time", endISO)
          .order("death_time", { ascending: true });
        if (deathsErr) throw new Error(tr("Death records: {message}", { message: deathsErr.message }));
        deaths = d || [];
        deathIds = deaths.map((d: any) => d.id);
        bossIds = [...new Set(deaths.map((d: any) => d.boss_id))];
      }

      // Fetch bosses
      const { data: bosses } = await supabase
        .from("bosses")
        .select("id,name,boss_points")
        .in("id", bossIds);
      const bossMap = new Map((bosses || []).map((b: any) => [b.id, b]));

      // Resolve looter names separately: on shared kills the looter can belong
      // to another guild, so the guild-scoped memberMap may not know them.
      const lootedNameMap = new Map<string, string>();
      const lootedByIds = [...new Set(deaths.map((d: any) => d.looted_by).filter(Boolean))] as string[];
      if (lootedByIds.length > 0) {
        const { data: looters } = await supabase
          .from("members")
          .select("id,name")
          .in("id", lootedByIds);
        (looters || []).forEach((m: any) => lootedNameMap.set(m.id, m.name));
      }

      // Fetch per-guild point overrides + salary flags for this guild's bosses
      const { data: bgData } = await supabase
        .from("boss_guilds")
        .select("boss_id,points,has_salary")
        .eq("guild_id", guild.id)
        .in("boss_id", bossIds);
      const bgPointsMap = new Map<string, number>();
      const salaryMap = new Map<string, boolean>();
      for (const bg of (bgData || [])) {
        if (bg.points != null) bgPointsMap.set(bg.boss_id, bg.points);
        if (bg.has_salary) salaryMap.set(bg.boss_id, true);
      }

      // Fetch boss assists — bosses where this guild assists another guild
      const { data: assistData } = await supabase
        .from("boss_assists")
        .select("boss_id,owner_guild_id,assistant_guild_id")
        .eq("assistant_guild_id", guild.id)
        .eq("server_id", serverId);
      // Build set of "boss_id|owner_guild_id" combos this guild assists on
      const assistCombos = new Set((assistData || []).map((a: any) => `${a.boss_id}|${a.owner_guild_id}`));
      // Fetch boss names for assist summary (all assisted bosses)
      const assistBossIds = [...new Set((assistData || []).map((a: any) => a.boss_id))];
      let assistBossMap = new Map<string, string>();
      if (assistBossIds.length > 0) {
        const { data: assistBosses } = await supabase
          .from("bosses")
          .select("id,name")
          .in("id", assistBossIds)
          .eq("server_id", serverId);
        assistBossMap = new Map((assistBosses || []).map((b: any) => [b.id, b.name]));
      }

      // Fetch all guilds for name lookup in assist column
      const { data: allGuilds } = await supabase
        .from("guilds")
        .select("id,name")
        .eq("server_id", serverId);
      const guildNameMap = new Map((allGuilds || []).map((g: any) => [g.id, g.name]));

      // Fetch time-based multipliers for this guild
      let guildMultipliers: { start_hour: number; end_hour: number; multiplier: number }[] = [];
      const { data: rules } = await supabase
        .from("point_rules")
        .select("config")
        .eq("server_id", serverId)
        .eq("guild_id", guild.id)
        .eq("rule_type", "time_multiplier")
        .eq("enabled", true);
      for (const rule of (rules || [])) {
        const cfg = (rule as any).config as any;
        if (cfg) guildMultipliers.push({ start_hour: cfg.start_hour, end_hour: cfg.end_hour, multiplier: cfg.multiplier });
      }

      const getMultiplier = (deathTime: string): number => {
        if (!guildMultipliers.length) return 1;
        const tz = serverTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
        const hour = parseInt(new Date(deathTime).toLocaleString("en-US" /* fixed: parsed below */, { timeZone: tz, hour: "2-digit", hour12: false }), 10);
        let mult = 1;
        for (const r of guildMultipliers) {
          const match = r.start_hour <= r.end_hour
            ? hour >= r.start_hour && hour < r.end_hour
            : hour >= r.start_hour || hour < r.end_hour;
          if (match) mult = Math.max(mult, r.multiplier);
        }
        return mult;
      };

      // Helper: get effective points for a boss (per-guild override > default)
      const getBossPoints = (bossId: string): number => {
        return bgPointsMap.get(bossId) ?? (bossMap.get(bossId) as any)?.boss_points ?? 1;
      };

      // Fetch attendance records for these deaths, filtered to guild members
      const { data: attRecords } = await supabase
        .from("attendance_records")
        .select("death_record_id,member_id,points_multiplier")
        .in("death_record_id", deathIds)
        .in("member_id", memberIds);

      // Build per-death attendance, with each player's multiplier when marked (party 1, solo 0.5, ...)
      const deathAttendees = new Map<string, Set<string>>();
      const attMult = new Map<string, number>();
      for (const att of (attRecords || [])) {
        attMult.set(`${att.death_record_id}|${att.member_id}`, Number((att as any).points_multiplier ?? 1));
        if (!deathAttendees.has(att.death_record_id)) deathAttendees.set(att.death_record_id, new Set());
        deathAttendees.get(att.death_record_id)!.add(att.member_id);
      }

      // Sort members alphabetically
      const sortedMembers = memberIds.sort((a, b) => (memberMap.get(a) || "").localeCompare(memberMap.get(b) || ""));

      // Compute player totals with per-guild overrides + time multipliers
      const memberTotals = new Map<string, number>();
      for (const mid of memberIds) memberTotals.set(mid, 0);
      for (const [deathId, memberSet] of deathAttendees) {
        const death = deaths.find((d: any) => d.id === deathId);
        const basePts = getBossPoints(death?.boss_id);
        const mult = getMultiplier(death?.death_time);
        for (const mid of memberSet) {
          memberTotals.set(mid, (memberTotals.get(mid) || 0) + basePts * mult * (attMult.get(`${deathId}|${mid}`) ?? 1));
        }
      }

      // ── Activity Attendance ──
      // Fetch activity instances in date range for this server's activities that guild members attended
      let activityRows: any[][] = [];
      {
        const actDateFmt = new Intl.DateTimeFormat(LOCALE, { timeZone: serverTimezone, month: "short", day: "numeric", year: "numeric" });
        const actTimeFmt = new Intl.DateTimeFormat(LOCALE, { timeZone: serverTimezone, hour: "2-digit", minute: "2-digit" });
        const { data: actAtt } = await supabase
          .from("activity_attendance")
          .select("activity_instance_id,member_id,points_multiplier")
          .in("member_id", memberIds)
          .eq("present", true);

        if (actAtt && actAtt.length > 0) {
          const actInstanceIds = [...new Set(actAtt.map((a: any) => a.activity_instance_id))];

          const { data: actInstances } = await supabase
            .from("activity_instances")
            .select("id,end_time,activity_id")
            .in("id", actInstanceIds)
            .gte("end_time", startISO)
            .lte("end_time", endISO);

          if (actInstances && actInstances.length > 0) {
            const filteredIds = new Set(actInstances.map((ai: any) => ai.id));
            const actInstanceMap = new Map(actInstances.map((ai: any) => [ai.id, ai]));

            const actIds = [...new Set(actInstances.map((ai: any) => ai.activity_id))];
            const { data: activities } = await supabase
              .from("activities")
              .select("id,name,points_per_participant")
              .in("id", actIds)
              .eq("server_id", serverId);
            const activityMap = new Map((activities || []).map((a: any) => [a.id, a]));

            // Build activity attendance sets
            const activityAttendees = new Map<string, Set<string>>();
            const actMult = new Map<string, number>();
            for (const att of actAtt) {
              if (!filteredIds.has(att.activity_instance_id)) continue;
              actMult.set(`${att.activity_instance_id}|${att.member_id}`, Number((att as any).points_multiplier ?? 1));
              if (!activityAttendees.has(att.activity_instance_id)) {
                activityAttendees.set(att.activity_instance_id, new Set());
              }
              activityAttendees.get(att.activity_instance_id)!.add(att.member_id);
            }

            // Add activity points to member totals
            for (const [aiId, memberSet] of activityAttendees) {
              const ai = actInstanceMap.get(aiId);
              const activity = activityMap.get(ai?.activity_id);
              const pts = activity?.points_per_participant ?? 1;
              for (const mid of memberSet) {
                memberTotals.set(mid, (memberTotals.get(mid) || 0) + pts * (actMult.get(`${aiId}|${mid}`) ?? 1));
              }
            }

            // Build activity data rows (sorted by end_time, then by instance id)
            const sortedInstances = actInstances.sort((a: any, b: any) =>
              a.end_time.localeCompare(b.end_time) || a.id.localeCompare(b.id));

            for (const ai of sortedInstances) {
              const attendees = activityAttendees.get(ai.id);
              if (!attendees || attendees.size === 0) continue;
              const activity = activityMap.get(ai.activity_id);
              const pts = activity?.points_per_participant ?? 1;
              const row: any[] = [
                attendees.size,
                actDateFmt.format(new Date(ai.end_time)),
                actTimeFmt.format(new Date(ai.end_time)),
                `\u{1F3AF} ${activity?.name || "Activity"}`,  // 🎯 marker for activity
                "",  // no party leader
                "",  // no looter (activities have no drop)
                "—", // no salary
              ];
              sortedMembers.forEach(mid => {
                row.push(attendees.has(mid) ? pts * (actMult.get(`${ai.id}|${mid}`) ?? 1) : "");
              });
              activityRows.push(row);
            }
          }
        }
      }

      const sortedRanking = [...memberTotals.entries()].sort((a, b) => b[1] - a[1]);

      // Build Excel-compatible HTML table
      let html = `<html><head><meta charset="utf-8"><style>
        table { border-collapse: collapse; font-family: -apple-system, sans-serif; font-size: 11px; }
        th, td { padding: 6px 10px; border: 1px solid #334155; text-align: center; }
        .hdr { background: #1E293B; color: #fff; font-weight: bold; }
        .boss { font-weight: bold; color: #F87171; text-align: left; }
        .even { background: #1E293B; color: #E2E8F0; }
        .odd { background: #0F172A; color: #E2E8F0; }
        .pts-yes { font-weight: bold; color: #FBBF24; }
        .pts-no { color: #475569; }
        .rnk { text-align: center; color: #94A3B8; }
        .nm { color: #E2E8F0; text-align: left; }
        .num { text-align: center; color: #FBBF24; font-weight: bold; }
        .summary { background: #1E293B; padding: 8px 12px; margin-bottom: 12px; border-radius: 6px; font-size: 11px; color: #94A3B8; }
        .summary span { color: #60A5FA; font-weight: bold; }
</style></head><body>`;

      // ── Assisted Bosses Summary ──
      if (assistData && assistData.length > 0) {
        // Group assists by owner guild
        const assistByOwner = new Map<string, { guildName: string; bosses: Set<string> }>();
        for (const a of assistData) {
          const ownerName = guildNameMap.get(a.owner_guild_id) || a.owner_guild_id.substring(0, 8);
          if (!assistByOwner.has(a.owner_guild_id)) {
            assistByOwner.set(a.owner_guild_id, { guildName: ownerName, bosses: new Set() });
          }
          const bossName = assistBossMap.get(a.boss_id) || bossMap.get(a.boss_id)?.name || a.boss_id.substring(0, 8);
          assistByOwner.get(a.owner_guild_id)!.bosses.add(bossName);
        }
        html += `<div class="summary"><strong>${guildName}</strong> assists: `;
        const parts: string[] = [];
        for (const [ownerId, info] of assistByOwner) {
          parts.push(`<span>${info.guildName}</span> → [${[...info.bosses].sort().join(", ")}]`);
        }
        html += parts.join(" &nbsp;|&nbsp; ") + `</div>`;
      }

      html += `<table>`;

      const dateFmt = new Intl.DateTimeFormat(LOCALE, { timeZone: serverTimezone, month: "short", day: "numeric", year: "numeric" });
      const timeFmt = new Intl.DateTimeFormat(LOCALE, { timeZone: serverTimezone, hour: "2-digit", minute: "2-digit" });

      if (exportRankingsOnly) {
        // ── Rankings only ──
        html += `<tr><th class="hdr">#</th><th class="hdr" style="text-align:left">Player</th><th class="hdr">Total Pts</th></tr>`;
        sortedRanking.forEach(([mid, pts], i) => {
          const cls = i % 2 === 0 ? "even" : "odd";
          const medal = i === 0 ? "\u{1F947}" : i === 1 ? "\u{1F948}" : i === 2 ? "\u{1F949}" : `${i + 1}`;
          html += `<tr><td class="rnk ${cls}">${medal}</td><td class="nm ${cls}">${memberMap.get(mid) || "?"}</td><td class="num ${cls}">${pts}</td></tr>`;
        });
      } else {
        // ── Data + Rankings ──
        const playerColors = ["#7C3AED","#059669","#D97706","#0891B2","#DB2777","#4F46E5"];
        // Header row 0: player names + ranking header
        html += `<tr><th class="hdr">#</th><th class="hdr">Date</th><th class="hdr">Time</th><th class="hdr boss" style="text-align:left">Boss / Activity</th><th class="hdr">Party Leader</th><th class="hdr">Looted By</th><th class="hdr">Salary</th>`;
        sortedMembers.forEach((mid, i) => {
          html += `<th class="hdr" style="background:${playerColors[i % 6]}">${memberMap.get(mid) || "?"}</th>`;
        });
        html += `<th class="hdr" style="background:#1E293B;min-width:16px"></th><th class="hdr" colspan="3" style="background:#7C3AED">\u{1F3C6} Ranking</th></tr>`;

        // Header row 1: player totals + ranking sub-header
        html += `<tr><th class="hdr">#</th><th class="hdr">Date</th><th class="hdr">Time</th><th class="hdr">Boss / Activity</th><th class="hdr">Party Leader</th><th class="hdr">Looted By</th><th class="hdr">Salary</th>`;
        sortedMembers.forEach((mid, i) => {
          html += `<th class="hdr" style="background:${playerColors[i % 6]};font-size:14px">${memberTotals.get(mid) || 0}</th>`;
        });
        html += `<th class="hdr" style="background:#1E293B"></th><th class="hdr" style="background:#1E293B;color:#94A3B8">#</th><th class="hdr" style="background:#1E293B;color:#94A3B8;text-align:left">Player</th><th class="hdr" style="background:#1E293B;color:#94A3B8">Pts</th></tr>`;

        // Data rows + ranking side by side
        const dataRows: any[][] = [];
        deaths.forEach((death: any) => {
          const attendees = deathAttendees.get(death.id);
          if (!attendees || attendees.size === 0) return;
          const boss = bossMap.get(death.boss_id);
          const pl = (death.party_leaders || {}) as Record<string, string>;
          const leaderName = pl[guild.id] ? (memberMap.get(pl[guild.id]) || "") : "";
          const salaryYes = salaryMap.get(death.boss_id) === true ? "YES" : "NO";
          // Determine assist status
          const isAssist = death.owner_guild_id && death.owner_guild_id !== guild.id;
          const assistKey = `${death.boss_id}|${death.owner_guild_id}`;
          const isConfiguredAssist = assistCombos.has(assistKey);
          const ownerGuildName = isAssist ? (guildNameMap.get(death.owner_guild_id) || "?") : "";
          const assistLabel = isAssist
            ? (isConfiguredAssist ? tr("Assist ({ownerGuildName})", { ownerGuildName }) : tr("Attended ({ownerGuildName})", { ownerGuildName }))
            : "Own";
          const assistStyle = isAssist
            ? (isConfiguredAssist ? "color:#60A5FA" : "color:#9CA3AF")
            : "color:#34D399";
          const row: any[] = [
            attendees.size,
            dateFmt.format(new Date(death.death_time)),
            timeFmt.format(new Date(death.death_time)),
            `${boss?.name || "?"}${isAssist ? ` \u2014 ${assistLabel}` : ""}`,
            leaderName,
            death.looted_by ? (lootedNameMap.get(death.looted_by) || "") : "",
            salaryYes,
          ];
          sortedMembers.forEach(mid => {
            const effectivePts = getBossPoints(death.boss_id) * getMultiplier(death.death_time);
            row.push(attendees.has(mid) ? effectivePts * (attMult.get(`${death.id}|${mid}`) ?? 1) : "");
          });
          dataRows.push(row);
        });

        // Append activity rows after boss rows
        for (const aRow of activityRows) {
          dataRows.push(aRow);
        }

        const maxR = Math.max(dataRows.length, sortedRanking.length);
        for (let ri = 0; ri < maxR; ri++) {
          const cls = ri % 2 === 0 ? "even" : "odd";
          html += `<tr>`;
          if (ri < dataRows.length) {
            const row = dataRows[ri];
            html += `<td class="${cls}">${row[0]}</td><td class="${cls}">${row[1]}</td><td class="${cls}">${row[2]}</td><td class="boss ${cls}" style="text-align:left">${row[3]}</td><td class="${cls}">${row[4] || ""}</td><td class="${cls}">${row[5] || ""}</td><td class="num ${cls}" style="color:${row[6] === 'YES' ? '#34D399' : '#64748B'}">${row[6]}</td>`;
            for (let c = 7; c < row.length; c++) {
              html += `<td class="${cls} ${row[c] > 0 ? 'pts-yes' : 'pts-no'}">${row[c] || ""}</td>`;
            }
          } else {
            html += `<td class="${cls}"></td><td class="${cls}"></td><td class="${cls}"></td><td class="${cls}"></td><td class="${cls}"></td><td class="${cls}"></td><td class="${cls}"></td>`;
            for (let c = 0; c < sortedMembers.length; c++) html += `<td class="${cls}"></td>`;
          }
          html += `<td class="${cls}"></td>`;
          if (ri < sortedRanking.length) {
            const [mid, pts] = sortedRanking[ri];
            const name = memberMap.get(mid) || "?";
            const medal = ri === 0 ? "\u{1F947}" : ri === 1 ? "\u{1F948}" : ri === 2 ? "\u{1F949}" : `${ri + 1}`;
            html += `<td class="rnk ${cls}">${medal}</td><td class="nm ${cls}">${name}</td><td class="num ${cls}">${pts}</td>`;
          } else {
            html += `<td class="${cls}"></td><td class="${cls}"></td><td class="${cls}"></td>`;
          }
          html += `</tr>`;
        }
      }

      html += `</table></body></html>`;

      const blob = new Blob([html], { type: "application/vnd.ms-excel;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${guildName}-attendance-${exportStartDate}_to_${exportEndDate}.xls`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Export failed:", err);
      alert(tr("Export failed. Check console for details."));
    } finally {
      setExportLoading(false);
    }
  };

  return (
    <div className="max-w-[100%] 2xl:max-w-[1600px] mx-auto px-3 sm:px-4 py-4 sm:py-6 space-y-2 sm:space-y-3">
      {/* Header */}
      <div className="flex items-center justify-between mb-2 sm:mb-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-(--g-18181b) border border-(--g-27272a)">
            <Trophy className="w-5 h-5 text-(--g-fafafa)" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-(--g-fafafa)">{tr("Leaderboard")}</h2>
            <p className="text-sm text-(--g-a1a1aa)">{trj("{length} member{v1}{v2} · Points per boss set in Settings", { length: entries.length, v1: entries.length !== 1 ? "s" : "", v2: period === "all" ? "" : tr(" · Since Reset") })}</p>
          </div>
        </div>
      </div>

      {/* Period tabs */}
      <div className="flex items-center gap-1 border-b border-(--g-27272a) pb-2">
        {(["weekly", "all"] as LeaderboardPeriod[]).map((p) => (
          <button key={p} onClick={() => setPeriod(p)} className={`px-3 py-1.5 rounded-t-md text-xs font-medium transition ${period === p ? "bg-(--g-18181b) text-(--g-fafafa) border border-(--g-27272a) border-b-transparent" : "text-(--g-71717a) hover:text-(--g-d4d4d8)"}`}>
            {p === "all" ? tr("All Time") : tr("Since Reset")}
          </button>
        ))}
      </div>

      {entries.length === 0 ? (
        <div className="text-center py-16">
          <Users className="w-12 h-12 text-(--g-71717a) mx-auto mb-3" />
          <p className="text-(--g-71717a) text-lg">{tr("No members yet")}</p>
          <p className="text-(--g-52525b) text-sm mt-1">{tr("Record a boss death with attendees to start the leaderboard.")}</p>
        </div>
      ) : (
        <>
          {/* Search + Guild filter — always visible */}
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-(--g-71717a)" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tr("Search member...")}
                className="w-full pl-9 pr-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) placeholder-(--g-71717a) text-sm focus:outline-none focus:ring-2 focus:ring-(--g-fafafa)/30/50 focus:border-(--g-27272a) transition"
              />
              {searchQuery && (
                <button onClick={() => setSearchQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-(--g-a1a1aa) hover:text-(--g-fafafa)">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {guildGroups.length === 0 ? (
            <div className="text-center py-16">
              <Users className="w-12 h-12 text-(--g-71717a) mx-auto mb-3" />
              <p className="text-(--g-71717a) text-lg">{tr("No members found")}</p>
              <p className="text-(--g-52525b) text-sm mt-1">
                {searchQuery ? tr("Try adjusting your search.") : tr("Record a boss death with attendees to start the leaderboard.")}
              </p>
            </div>
          ) : (
            <>
            {/* Per-guild Export Attendance panel */}
            <div className={`transition-all duration-300 ease-out overflow-hidden ${showExport ? "max-h-48 opacity-100 mb-3" : "max-h-0 opacity-0"}`}>
              <div className="bg-(--g-09090b) border border-(--g-27272a) rounded-xl p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-(--g-d4d4d8)">{tr("Export")}{" "}<span className="text-amber-400">{showExport}</span>{" "}{tr("Attendance")}</p>
                  <button onClick={() => setShowExport(null)} className="text-(--g-71717a) hover:text-(--g-fafafa)">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-2 items-end">
                  <div className="flex flex-col gap-0.5">
                    <label className="text-[11px] text-(--g-71717a)">{tr("Start")}</label>
                    <input type="date" value={exportStartDate} onChange={(e) => setExportStartDate(e.target.value)} className="px-2 py-1.5 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) text-xs outline-none focus:ring-2 focus:ring-(--g-fafafa)/30/50 transition" />
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <label className="text-[11px] text-(--g-71717a)">{tr("End")}</label>
                    <input type="date" value={exportEndDate} onChange={(e) => setExportEndDate(e.target.value)} className="px-2 py-1.5 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) text-xs outline-none focus:ring-2 focus:ring-(--g-fafafa)/30/50 transition" />
                  </div>
                  <label className="flex items-center gap-1.5 cursor-pointer pb-1.5">
                    <input type="checkbox" checked={exportRankingsOnly} onChange={(e) => setExportRankingsOnly(e.target.checked)} className="w-3 h-3 rounded border-(--g-52525b) bg-(--g-18181b) text-(--g-a1a1aa) focus:ring-(--g-fafafa)/30 cursor-pointer" />
                    <span className="text-[11px] text-(--g-a1a1aa) whitespace-nowrap">{tr("Rankings only")}</span>
                  </label>
                  <button onClick={() => handleExportAttendance()} disabled={exportLoading || !exportStartDate || !exportEndDate} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500 text-(--g-fafafa) hover:bg-amber-500 transition disabled:opacity-50 flex items-center gap-1.5">
                    {exportLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : null}{tr("Export Excel")}</button>
                </div>
                <p className="text-[11px] text-(--g-52525b)">{exportRankingsOnly ? tr("Exports a simple ranking list: rank, player, total points.") : tr("Exports a pivot table + ranking side by side. Rows = bosses, columns = players.")}</p>
              </div>
            </div>
            <div className="relative">
              {carouselPages.length > 1 && (<>
                <button onClick={() => setCarouselPage(p => p === 0 ? carouselPages.length - 1 : p - 1)} className="absolute left-0 top-0 bottom-0 z-10 px-2 flex items-center bg-(--g-09090b)/40 hover:bg-(--g-09090b)/60 transition -ml-2 rounded-l-xl">
                  <ChevronLeft className="w-6 h-6 text-(--g-d4d4d8)" />
                </button>
                <button onClick={() => setCarouselPage(p => p >= carouselPages.length - 1 ? 0 : p + 1)} className="absolute right-0 top-0 bottom-0 z-10 px-2 flex items-center bg-(--g-09090b)/40 hover:bg-(--g-09090b)/60 transition -mr-2 rounded-r-xl">
                  <ChevronRight className="w-6 h-6 text-(--g-d4d4d8)" />
                </button>
              </>)}
              <div className="overflow-hidden px-10"
                onTouchStart={e => handleSwipeStart(e.touches[0].clientX)}
                onTouchMove={e => handleSwipeMove(e.touches[0].clientX)}
                onTouchEnd={handleSwipeEnd}
                onMouseDown={e => { e.preventDefault(); handleSwipeStart(e.clientX); }}
                onMouseMove={e => handleSwipeMove(e.clientX)}
                onMouseUp={handleSwipeEnd}
                onMouseLeave={handleSwipeEnd}
              >
                <div className="flex transition-transform duration-300 ease-out" style={{ transform: `translateX(-${carouselPage * 100}%)` }}>
                  {carouselPages.map((pageGuilds, pageIdx) => (
                    <div key={pageIdx} className="w-full flex-shrink-0 px-2">
                      <div className="flex flex-col lg:flex-row gap-4">
                        {pageGuilds.map(([guildName, guildEntries]) => {
                          const gColor = guildName ? guildColor(guildName) : { bg: "bg-(--g-18181b)", text: "text-(--g-d4d4d8)", border: "border-(--g-27272a)" };
                          const guildSnapCount = guildName ? snapshots.filter(s => (s as any).period?.startsWith("weekly:") && (s as any).period.includes(guildName)).length : 0;
                          return (
                            <div key={guildName ?? "__unguilded__"} className="flex-1 min-w-0">
                              <div className="rounded-xl border border-(--g-27272a) bg-(--g-18181b) overflow-hidden">
                                {/* Guild header — subtle guild color accent */}
                                <div className={`px-3 py-2.5 border-b border-(--g-27272a) flex items-center gap-2 flex-wrap bg-(--g-09090b)/50`}>
                                  <Shield className={`w-5 h-5 shrink-0 ${gColor.text}`} />
                                  <span className={`text-sm font-semibold ${gColor.text} truncate`}>{guildName ?? tr("Unguilded")}</span>
                                  <span className="text-xs text-(--g-71717a) font-medium">{guildEntries.length}</span>
                                  {guildName && (
                                    <button onClick={(e) => { e.stopPropagation(); setShowSnapshots(guildName); }} className="text-xs px-2.5 py-1 rounded bg-(--g-18181b) border border-(--g-27272a) text-(--g-a1a1aa) hover:text-amber-400 transition flex items-center gap-1" title={tr("{guildName} history ({guildSnapCount} results)", { guildName, guildSnapCount })}>
                                      <History className="w-3.5 h-3.5" />{trj("History{v1}", { v1: guildSnapCount > 0 ? ` (${guildSnapCount})` : "" })}</button>
                                  )}
                                  {isStaff && guildName && (
                                    <button onClick={async (e) => { e.stopPropagation(); setShowAdjustHistory(guildName); if (serverId) { try { setAdjustHistory(await fetchPointAdjustments(serverId)); } catch { setAdjustHistory([]); } } }} className="text-xs px-2.5 py-1 rounded bg-(--g-18181b) border border-(--g-27272a) text-purple-400 hover:text-purple-300 transition" title={tr("{guildName} point history", { guildName })}>{tr("Points")}</button>
                                  )}
                                  {canExportAttendance && guildName && (
                                    <button onClick={(e) => { e.stopPropagation(); setShowExport(showExport === guildName ? null : guildName); }} className={`text-xs px-2.5 py-1 rounded border transition flex items-center gap-1 ${showExport === guildName ? "bg-amber-500/20 border-amber-500/40 text-amber-400" : "bg-(--g-18181b) border-(--g-27272a) text-(--g-a1a1aa) hover:text-amber-400"}`} title={tr("Export {guildName} attendance", { guildName })}>
                                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>{tr("Export")}</button>
                                  )}
                                  {isStaff && guildName && (
                                    <button onClick={(e) => { e.stopPropagation(); const now = new Date(); const pad = (n: number) => String(n).padStart(2, "0"); setFinalizeTime(`${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`); setShowFinalizeConfirm(guildName); }} className="ml-auto text-xs px-2.5 py-1 rounded bg-amber-500/10 border border-amber-500/30 text-amber-400 hover:bg-amber-500/20 transition" title={tr("Finalize {guildName} rankings", { guildName })}>{tr("Finalize")}</button>
                                  )}
                                  {isAdmin && guildName && (
                                    <button onClick={(e) => { e.stopPropagation(); setShowResetConfirm(guildName); }} className="text-xs px-2.5 py-1 rounded bg-red-500/10 border border-red-500/30 text-red-400 hover:bg-red-500/20 transition flex items-center gap-1" title={tr("Reset all {guildName} points", { guildName })}>
                                      <RotateCcw className="w-3.5 h-3.5" />{tr("Reset")}</button>
                                  )}
                                </div>
                                {/* Member rows */}
                                <div className="divide-y divide-(--g-27272a)/50">
                                  {guildEntries.map((entry, i) => {
                                    const rank = i + 1;
                                    const style = rankColors[rank];
                                    return (
                                      <div
                                        key={entry.id}
                                        onClick={async () => {
                                          setSelectedMember({ id: entry.id, name: entry.name });
                                          setKillsLoading(true);
                                          try {
                                            let since = "1970-01-01T00:00:00Z";
                                            if (period !== "all" && guildName) {
                                              // Per-guild reset: use guild-specific reset date from app_settings
                                              const { data: settings } = await supabase
                                                .from("app_settings")
                                                .select("value")
                                                .eq("server_id", serverId)
                                                .eq("key", `leaderboard_reset_at:${guildName}`)
                                                .maybeSingle();
                                              if (settings) since = (settings as any).value;
                                            }
                                            if (configured) {
                                              const [kills, activities, adjustments] = await Promise.all([
                                                fetchMemberKills(entry.id, since, serverId, serverTimezone),
                                                fetchMemberActivityHistory(entry.id, since, serverId),
                                                fetchPointAdjustments(serverId!, entry.id, since).catch(() => [] as PointAdjustment[]),
                                              ]);
                                              setMemberKills(kills);
                                              setMemberActivities(activities);
                                              setMemberAdjustments(adjustments);
                                            }
                                          } catch { setMemberKills([]); setMemberActivities([]); setMemberAdjustments([]); }
                                          finally { setKillsLoading(false); }
                                        }}
                                        className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-(--g-ink)/5 transition"
                                      >
                                        <div className="flex items-center justify-center w-6 h-6 shrink-0">
                                          {style ? <span className="scale-75">{style.icon}</span> : <span className="text-xs font-bold text-(--g-71717a)">{rank}</span>}
                                        </div>
                                        <span className="text-sm text-(--g-fafafa) flex-1 truncate flex items-center gap-1.5">
                                          {(() => { const cls = memberClassMap[entry.name]; if (!cls) return null; const iconName = classIcons[cls]; const IconComp = iconName ? getClassIcon(iconName) : null; const color = classColors[cls]; return IconComp ? <IconComp className="w-3.5 h-3.5 shrink-0" style={{ color }} /> : null; })()}
                                          {entry.name}
                                        </span>
                                        <span className="text-xs font-mono text-(--g-a1a1aa)">{trj("{points}pt", { points: entry.points })}</span>
                                        {canAdjustPoints && (
                                          <button onClick={(e) => { e.stopPropagation(); setAdjustMember({ id: entry.id, name: entry.name, points: entry.points }); setAdjustValue(0); setAdjustReason(""); setAdjustError(null); }} className="p-0.5 rounded text-(--g-52525b) hover:text-amber-400 transition" title={tr("Adjust points")}>
                                            <Edit3 className="w-3 h-3" />
                                          </button>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            {carouselPages.length > 1 && (
              <div className="flex justify-center gap-1.5 mt-3">
                {carouselPages.map((_, i) => (
                  <button key={i} onClick={() => setCarouselPage(i)} className={`w-2 h-2 rounded-full transition ${i === carouselPage ? "bg-(--g-fafafa)" : "bg-(--g-3f3f46) hover:bg-(--g-52525b)"}`} />
                ))}
              </div>
            )}
            </>
          )}
        </>
      )}

      {/* Previous Results modal */}
      {showSnapshots !== null && snapshots.length > 0 && (() => {
        const guildSnaps = showSnapshots === "__all__"
          ? snapshots
          : snapshots.filter(s => (s as any).period?.startsWith("weekly:") && (s as any).period.includes(showSnapshots));
        if (guildSnaps.length === 0) {
          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div className="absolute inset-0 bg-black/60" onClick={() => setShowSnapshots(null)} />
              <div className="relative bg-(--g-09090b) border border-(--g-27272a) rounded-xl w-full max-w-xs shadow-2xl p-6 text-center">
                <History className="w-8 h-8 text-(--g-52525b) mx-auto mb-2" />
                <p className="text-sm text-(--g-a1a1aa)">{trj("No finalized history for {showSnapshots} yet.", { showSnapshots })}</p>
                <button onClick={() => setShowSnapshots(null)} className="mt-3 text-xs text-amber-400 hover:text-amber-300 transition">{tr("Close")}</button>
              </div>
            </div>
          );
        }
        const snapsWithLatest = guildSnaps.map((snap, idx) => {
          const isLatest = guildSnaps.findIndex(s => s.period === snap.period) === idx;
          return { ...snap, isLatest };
        });
        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowSnapshots(null)} />
          <div className="relative bg-(--g-09090b) border border-(--g-27272a) rounded-xl w-full max-w-md shadow-2xl max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between p-3 border-b border-(--g-27272a) shrink-0">
              <h3 className="text-(--g-fafafa) font-bold text-xs flex items-center gap-2">
                <History className="w-3.5 h-3.5 text-amber-400" />{trj("{v1} History ({length})", { v1: showSnapshots === "__all__" ? tr("All") : showSnapshots, length: guildSnaps.length })}</h3>
              <button onClick={() => setShowSnapshots(null)} className="text-(--g-a1a1aa) hover:text-(--g-fafafa) p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-2 space-y-1.5 flex-1">
              {snapsWithLatest.map((snap, idx) => {
                const isLatest = (snap as any).isLatest;
                const finalized = new Date(snap.finalized_at);
                const hasPeriodStart = !!(snap as any).period_start;
                let periodStart: Date;
                if (hasPeriodStart && new Date((snap as any).period_start).toDateString() !== finalized.toDateString()) {
                  // Properly saved period_start — use as-is
                  periodStart = new Date((snap as any).period_start);
                } else {
                  // Fallback: period_start missing or equals finalized — derive from older snapshot
                  const olderSnap = guildSnaps[idx + 1];
                  if (olderSnap) {
                    periodStart = new Date(olderSnap.finalized_at);
                  } else if (snap.period.startsWith("weekly")) {
                    periodStart = new Date(finalized);
                    periodStart.setDate(periodStart.getDate() - 7);
                    periodStart.setHours(0, 0, 0, 0);
                  } else if (snap.period.startsWith("monthly")) {
                    periodStart = new Date(finalized);
                    periodStart.setMonth(periodStart.getMonth() - 1);
                    periodStart.setHours(0, 0, 0, 0);
                  } else {
                    periodStart = new Date(0);
                  }
                }
                const fmt = (d: Date) =>
                  snap.period === "all_time"
                    ? tr("All time")
                    : d.toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

                const periodLabel = snap.period === "all_time"
                  ? tr("All Time")
                  : snap.period.startsWith("weekly:")
                    ? tr("Previous #{v1}", { v1: guildSnaps.length - idx })
                    : "Monthly";

                return (
                  <div key={snap.id} className="flex items-start gap-1">
                    <button
                      onClick={() => { prevShowSnapshots.current = showSnapshots; setShowSnapshots(null); loadSnapshot(snap.id); }}
                      className="flex-1 flex items-start gap-2 px-2.5 py-2 rounded-lg bg-(--g-18181b)/50 border border-(--g-27272a)/50 hover:border-(--g-52525b) transition text-left"
                    >
                      <History className="w-3.5 h-3.5 text-(--g-a1a1aa) shrink-0 mt-0.5" />
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] font-medium text-(--g-71717a) bg-(--g-27272a)/50 px-1.5 py-0.5 rounded">
                            {periodLabel}
                          </span>
                          <span className="text-[11px] text-(--g-71717a)">{trj("{ranking_count} ranked", { ranking_count: snap.ranking_count })}</span>
                        </div>
                        <p className="text-[11px] text-(--g-d4d4d8)">
                          {fmt(periodStart)} → {fmt(finalized)}
                        </p>
                        {snap.top_name && (
                          <p className="text-[11px] text-amber-400/80 truncate">{trj("🥇 {top_name} · {top_points} pt{v1}", { top_name: snap.top_name, top_points: snap.top_points, v1: snap.top_points !== 1 ? 's' : '' })}</p>
                        )}
                      </div>
                      <ChevronRight className="w-3.5 h-3.5 text-(--g-52525b) mt-0.5" />
                    </button>
                    {currentServer?.role === "owner" && isLatest && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setShowUnfinalizeConfirm({ id: snap.id, period: snap.period, label: periodLabel }); }}
                        className="p-1.5 text-(--g-52525b) hover:text-red-400 hover:bg-red-400/10 rounded-lg transition shrink-0 mt-0.5"
                        title={tr("Undo finalization")}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        );
      })()}

      {/* Viewing snapshot modal */}
      {viewingSnapshot && (() => {
          const finalized = new Date(viewingSnapshot.finalized_at);
          const rawPeriodStart = (viewingSnapshot as any).period_start;
          // Use period_start if it's valid (not epoch, not missing)
          let periodStart: Date;
          if (rawPeriodStart && new Date(rawPeriodStart).getTime() > 86400000) {
            periodStart = new Date(rawPeriodStart);
          } else {
            // Fallback: find previous snapshot for this period and use its finalized_at
            const prevSnap = snapshots
              .filter(s => s.period === viewingSnapshot.period && new Date(s.finalized_at) < finalized)
              .sort((a, b) => new Date(b.finalized_at).getTime() - new Date(a.finalized_at).getTime())[0];
            if (prevSnap) {
              periodStart = new Date(prevSnap.finalized_at);
            } else {
              periodStart = new Date(finalized);
              if (viewingSnapshot.period.startsWith("weekly")) periodStart.setDate(finalized.getDate() - 7);
              else if (viewingSnapshot.period.startsWith("monthly")) periodStart.setMonth(finalized.getMonth() - 1);
              else periodStart.setTime(0);
              periodStart.setHours(0, 0, 0, 0);
            }
          }
          const fmt = (d: Date) =>
            viewingSnapshot.period === "all_time"
              ? tr("All time")
              : d.toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
          const count = viewingSnapshot.rankings.length;
          const cols = count <= 10 ? 1 : count <= 25 ? 2 : 3;
          const rows = Math.ceil(count / cols);
          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div className="absolute inset-0 bg-black/60" onClick={clearViewing} />
              <div className={`relative bg-(--g-09090b) border border-(--g-27272a) rounded-xl w-full shadow-2xl max-h-[85vh] flex flex-col ${cols === 1 ? "max-w-md" : cols === 2 ? "max-w-2xl" : "max-w-4xl"}`}>
                <div className="flex items-center justify-between p-3 border-b border-(--g-27272a) shrink-0">
                  <div className="flex items-center gap-2">
                    <button onClick={() => { clearViewing(); setShowSnapshots(prevShowSnapshots.current ?? "__all__"); }} className="text-(--g-a1a1aa) hover:text-(--g-fafafa) p-1 transition" title={tr("Back to list")}><ChevronLeft className="w-4 h-4" /></button>
                    <div>
                      <h3 className="text-(--g-fafafa) font-bold text-xs">{tr("Finalized Results")}</h3>
                      <p className="text-[11px] text-(--g-71717a)">{trj("{fmt} → {fmt2} · {count} players", { fmt: fmt(periodStart), fmt2: fmt(finalized), count })}</p>
                    </div>
                  </div>
                  <button onClick={clearViewing} className="text-(--g-a1a1aa) hover:text-(--g-fafafa) p-1"><X className="w-4 h-4" /></button>
                </div>
                <div className="overflow-y-auto p-2 flex-1">
                  <div className={`grid gap-1 ${cols === 1 ? "grid-cols-1" : cols === 2 ? "grid-cols-2" : "grid-cols-3"}`} style={{ gridAutoFlow: "column", gridTemplateRows: `repeat(${rows}, auto)` }}>
                    {viewingSnapshot.rankings.map((r) => {
                      const style = rankColors[r.rank];
                      return (
                        <div key={r.memberId} className={`flex items-center gap-1.5 px-2 py-1 rounded border ${style?.bg ?? "bg-(--g-09090b)/50 border-(--g-27272a)/50"}`}>
                          <div className="flex items-center justify-center w-4 h-4 shrink-0">
                            {style ? <span className="scale-75">{style.icon}</span> : <span className="text-[11px] font-bold text-(--g-71717a)">#{r.rank}</span>}
                          </div>
                          <span className={`flex-1 text-[11px] font-semibold truncate ${style?.text ?? "text-(--g-fafafa)"}`}>{r.memberName}</span>
                          <span className="text-[11px] font-bold text-amber-400 tabular-nums shrink-0">{trj("{points}pt", { points: r.points })}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
                {viewingSnapshot.rankings.length > 0 && (
                  <div className="p-2 border-t border-(--g-27272a) shrink-0 flex items-center gap-1.5 flex-wrap">
                    <button onClick={() => { const text = buildSnapshotShareText(viewingSnapshot); navigator.clipboard.writeText(text); setCopiedShare(true); setTimeout(() => setCopiedShare(false), 2000); }} className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-(--g-18181b) text-(--g-d4d4d8) hover:bg-(--g-27272a) transition">{copiedShare ? <CheckCheck className="w-3 h-3 text-emerald-400" /> : <CheckCheck className="w-3 h-3" />}{copiedShare ? tr("Copied!") : tr("Copy")}</button>
                    <button onClick={() => { const text = buildSnapshotShareText(viewingSnapshot); const url = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent("https://www.raidscout.com")}&quote=${encodeURIComponent(text)}`; window.open(url, "_blank", "width=600,height=400"); }} className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[#1877F2]/20 text-[#1877F2] hover:bg-[#1877F2]/30 transition"><svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>{tr("FB")}</button>
                    <button onClick={() => { const text = buildSnapshotShareText(viewingSnapshot); const url = `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`; window.open(url, "_blank", "width=600,height=400"); }} className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-(--g-18181b) text-(--g-d4d4d8) hover:bg-(--g-27272a) transition"><svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>{tr("X")}</button>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

      {/* Kill history modal */}
      {selectedMember && (() => {
        // Merge boss kills + activity attendance + point adjustments into one sorted history
        const combined = [
          ...memberKills.map(k => ({ type: "kill" as const, name: k.boss_name, points: k.points ?? 0, time: k.killed_at, deathRecordId: k.death_record_id, activityInstanceId: null as string | null, image_url: k.image_url ?? null, guild_name: k.guild_name ?? null })),
          ...memberActivities.map(a => ({ type: "activity" as const, name: a.activity_name, points: a.points ?? 0, time: a.attended_at, deathRecordId: null as string | null, activityInstanceId: a.activity_instance_id })),
          ...memberAdjustments.map(a => ({ type: "adjustment" as const, name: a.reason || "Point Adjustment", points: a.points, time: a.created_at, deathRecordId: null as string | null, activityInstanceId: null as string | null })),
        ].sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());

        const killTotal = memberKills.reduce((sum, k) => sum + (k.points ?? 0), 0);
        const activityTotal = memberActivities.reduce((sum, a) => sum + (a.points ?? 0), 0);
        const adjustmentTotal = memberAdjustments.reduce((sum, a) => sum + (a.points ?? 0), 0);
        const combinedTotal = killTotal + activityTotal + adjustmentTotal;
        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setSelectedMember(null)} />
          <div className="relative bg-(--g-09090b) border border-(--g-27272a) rounded-xl w-full max-w-xs sm:max-w-sm md:max-w-md lg:max-w-lg shadow-2xl max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between p-3 border-b border-(--g-27272a) shrink-0">
              <div>
                <h3 className="text-sm font-bold text-(--g-fafafa)">{selectedMember.name}</h3>
                <p className="text-[11px] text-(--g-71717a)">{trj("{length} kill{v1}", { length: memberKills.length, v1: memberKills.length !== 1 ? "s" : "" })}{memberActivities.length > 0 && <>{" "}{trj("· {length} activit{v1}", { length: memberActivities.length, v1: memberActivities.length !== 1 ? "ies" : "y" })}</>}
                  {" · "}
                  <span className="text-amber-400 font-medium">{trj("{combinedTotal}pt", { combinedTotal })}</span>
                </p>
              </div>
              <button onClick={() => setSelectedMember(null)} className="text-(--g-a1a1aa) hover:text-(--g-fafafa) transition p-1">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1">
              {killsLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="w-5 h-5 text-(--g-71717a) animate-spin" />
                </div>
              ) : combined.length === 0 ? (
                <p className="text-sm text-(--g-71717a) text-center py-4">{tr("No activity recorded yet.")}</p>
              ) : (
                <div className="space-y-1">
                  {combined.map((item, i) => {
                    const isAdjustment = item.type === "adjustment";
                    const isActivity = item.type === "activity";
                    return (
                    <button
                      key={i}
                      onClick={() => {
                        if (isAdjustment) return;
                        if (item.type === "kill") {
                          setParticipantDeathId(item.deathRecordId!);
                          setParticipantBossName(item.name);
                          setParticipantDeathTime(item.time);
                        } else {
                          setParticipantActivityInstanceId(item.activityInstanceId!);
                          setParticipantBossName(item.name);
                        }
                      }}
                      className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg bg-(--g-18181b)/50 transition text-left ${isAdjustment ? "cursor-default" : "hover:bg-(--g-27272a)/50 cursor-pointer"}`}
                    >
                      {isAdjustment ? (
                        <Plus className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                      ) : isActivity ? (
                        <Calendar className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <BossImage
                          bossName={item.name}
                          imageUrl={item.image_url}
                          size="sm"
                          className="w-5 h-5 rounded shrink-0"
                        />
                      )}
                      <span className="text-sm text-(--g-fafafa)">{item.name}</span>
                      {!isAdjustment && !isActivity && item.guild_name && (
                        <span
                          className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] font-medium border ${guildColor(item.guild_name).bg} ${guildColor(item.guild_name).text} ${guildColor(item.guild_name).border}`}
                        >
                          <Shield className="w-2 h-2" />
                          {item.guild_name}
                        </span>
                      )}
                      <span className={`text-[11px] font-medium ml-auto mr-2 ${isAdjustment ? (item.points >= 0 ? "text-emerald-400" : "text-red-400") : "text-amber-400"}`}>
                        {isAdjustment && item.points >= 0 ? "+" : ""}{item.points}
                      </span>
                      <span className="text-[11px] text-(--g-52525b)">
                        {new Date(item.time).toLocaleString(LOCALE, { timeZone: userTz,
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
        );
      })()}
      {/* Participant modal (when clicking a boss/activity in history) */}
      {(participantDeathId || participantActivityInstanceId) && (
        <ParticipantModalInline
          deathRecordId={participantDeathId ?? undefined}
          activityInstanceId={participantActivityInstanceId ?? undefined}
          bossName={participantBossName}
          deathTime={participantDeathTime}
          onClose={() => { setParticipantDeathId(null); setParticipantActivityInstanceId(null); setParticipantBossName(""); setParticipantDeathTime(""); }}
        />
      )}

      {/* Point adjustment modal */}
      {adjustMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setAdjustMember(null)} />
          <div className="relative bg-(--g-09090b) border border-(--g-27272a) rounded-xl w-full max-w-sm shadow-2xl">
            <div className="flex items-center justify-between p-4 border-b border-(--g-27272a)">
              <div>
                <h3 className="text-sm font-bold text-(--g-fafafa)">{tr("Adjust Points")}</h3>
                <p className="text-xs text-(--g-a1a1aa)">{trj("{name} · Current: {points} pt{v1}", { name: adjustMember.name, points: adjustMember.points, v1: adjustMember.points !== 1 ? "s" : "" })}</p>
              </div>
              <button onClick={() => setAdjustMember(null)} className="text-(--g-a1a1aa) hover:text-(--g-fafafa) transition p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              {/* Quick buttons */}
              <div className="flex gap-2">
                {[-3, -1, 1, 3, 5].map(v => (
                  <button
                    key={v}
                    onClick={() => setAdjustValue(v)}
                    className={`flex-1 py-1.5 rounded-md text-xs font-medium transition ${
                      adjustValue === v
                        ? (v > 0 ? "bg-emerald-900/40 border border-emerald-700 text-emerald-400" : "bg-red-900/40 border border-red-700 text-red-400")
                        : "bg-(--g-18181b) text-(--g-a1a1aa) hover:text-(--g-fafafa) border border-(--g-27272a)"
                    }`}
                  >
                    {v > 0 ? `+${v}` : v}
                  </button>
                ))}
              </div>

              {/* Custom value */}
              <div>
                <label className="text-xs text-(--g-a1a1aa) block mb-1">{tr("Custom value")}</label>
                <input
                  type="number"
                  value={adjustValue}
                  onChange={(e) => setAdjustValue(parseInt(e.target.value) || 0)}
                  className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2 text-(--g-fafafa) text-sm outline-none focus:ring-2 focus:ring-(--g-fafafa)/30/50 focus:border-(--g-27272a)"
                  placeholder={tr("e.g. -2 or 5")}
                />
              </div>

              {/* Reason */}
              <div>
                <label className="text-xs text-(--g-a1a1aa) block mb-1">{tr("Reason (optional)")}</label>
                <input
                  type="text"
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2 text-(--g-fafafa) text-sm outline-none focus:ring-2 focus:ring-(--g-fafafa)/30/50 focus:border-(--g-27272a)"
                  placeholder={tr("e.g. Not following instructions")}
                />
              </div>

              {adjustError && (
                <p className="text-xs text-red-400 bg-(--g-18181b) rounded-lg px-3 py-2">{adjustError}</p>
              )}

              {/* New total preview */}
              <div className="flex items-center justify-between bg-(--g-18181b) rounded-lg px-3 py-2">
                <span className="text-xs text-(--g-a1a1aa)">{tr("New total")}</span>
                <span className={`text-sm font-bold tabular-nums ${adjustMember.points + adjustValue > adjustMember.points ? "text-emerald-400" : adjustMember.points + adjustValue < adjustMember.points ? "text-red-400" : "text-(--g-fafafa)"}`}>{trj("{v1} pt{v2}", { v1: adjustMember.points + adjustValue, v2: (adjustMember.points + adjustValue) !== 1 ? "s" : "" })}</span>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={() => setAdjustMember(null)}
                  className="flex-1 py-2 rounded-lg font-medium bg-(--g-18181b) text-(--g-d4d4d8) hover:bg-(--g-27272a) transition text-sm"
                >{tr("Cancel")}</button>
                <button
                  onClick={async () => {
                    if (!serverId || adjustValue === 0) return;
                    setAdjustLoading(true);
                    setAdjustError(null);
                    try {
                      await adjustMemberPoints(adjustMember.id, serverId, adjustValue, adjustReason, adjustMember.name);
                      // Refresh leaderboard
                      queryClient.invalidateQueries({ queryKey: ["leaderboard"] });
                      setAdjustMember(null);
                    } catch (err: any) {
                      setAdjustError(err?.message ?? tr("Failed to adjust points"));
                    } finally {
                      setAdjustLoading(false);
                    }
                  }}
                  disabled={adjustValue === 0 || adjustLoading}
                  className={`flex-1 py-2 rounded-lg font-medium text-sm transition disabled:opacity-40 ${
                    adjustValue > 0
                      ? "bg-emerald-500/10 border border-emerald-800 text-emerald-400 hover:bg-emerald-900/50"
                      : adjustValue < 0
                        ? "bg-red-900/30 border border-red-800 text-red-400 hover:bg-red-900/50"
                        : "bg-(--g-18181b) text-(--g-71717a)"
                  }`}
                >
                  {adjustLoading ? (
                    <span className="w-4 h-4 border-2 border-current/30 border-t-current rounded-full animate-spin mx-auto" />
                  ) : adjustValue > 0 ? (
                    tr("Add {adjustValue} pt{v1}", { adjustValue, v1: adjustValue !== 1 ? "s" : "" })
                  ) : (
                    tr("Deduct {adjustValue} pt{v1}", { adjustValue: Math.abs(adjustValue), v1: Math.abs(adjustValue) !== 1 ? "s" : "" })
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Point adjustment history modal */}
      {showAdjustHistory && (() => {
        const filteredAdjustments = showAdjustHistory === "__all__"
          ? adjustHistory
          : adjustHistory.filter(adj => {
              const gid = memberGuildMap.get(adj.member_id);
              const gname = guilds.find(g => g.id === gid)?.name;
              return gname === showAdjustHistory;
            });
        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowAdjustHistory(null)} />
          <div className="relative bg-(--g-09090b) border border-(--g-27272a) rounded-xl w-full max-w-md shadow-2xl max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between p-3 border-b border-(--g-27272a) shrink-0">
              <h3 className="text-(--g-fafafa) font-bold text-xs flex items-center gap-2">
                <Edit3 className="w-3.5 h-3.5 text-purple-400" />{trj("{v1} Point History ({length})", { v1: showAdjustHistory === "__all__" ? tr("All") : showAdjustHistory, length: filteredAdjustments.length })}</h3>
              <button onClick={() => setShowAdjustHistory(null)} className="text-(--g-a1a1aa) hover:text-(--g-fafafa) p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-2 space-y-1 flex-1">
              {filteredAdjustments.length === 0 ? (
                <p className="text-xs text-(--g-71717a) text-center py-8">{tr("No adjustments for this guild yet.")}</p>
              ) : (
                filteredAdjustments.map((adj) => (
                  <div key={adj.id} className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-(--g-18181b)/50 border border-(--g-27272a)/50">
                    <div className={`mt-0.5 w-6 h-6 rounded-full flex items-center justify-center shrink-0 text-[11px] font-bold ${
                      adj.points > 0 ? "bg-emerald-500/10 text-emerald-400" : "bg-red-900/30 text-red-400"
                    }`}>
                      {adj.points > 0 ? `+${adj.points}` : adj.points}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-(--g-fafafa) font-medium">{adj.member_name}</span>
                      </div>
                      {adj.reason && (
                        <p className="text-[11px] text-(--g-a1a1aa) mt-0.5">{adj.reason}</p>
                      )}
                      <p className="text-[11px] text-(--g-52525b) mt-0.5">{trj("by {adjusted_by_name} · {v1}", { adjusted_by_name: adj.adjusted_by_name, v1: new Date(adj.created_at).toLocaleString() })}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {/* Finalize modal with datetime picker */}
      {showFinalizeConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowFinalizeConfirm(null)} />
          <div className="relative bg-(--g-18181b) border border-(--g-27272a) rounded-xl w-full max-w-sm shadow-lg p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-(--g-27272a) flex items-center justify-center shrink-0 ring-1 ring-(--g-27272a)">
                <AlertTriangle className="w-5 h-5 text-(--g-a1a1aa)" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-(--g-fafafa)">{trj("Finalize {showFinalizeConfirm}", { showFinalizeConfirm })}</h3>
                <p className="text-xs text-(--g-71717a) mt-1">{tr("Save current rankings as a snapshot and reset points.")}</p>
              </div>
            </div>
            <div>
              <label className="text-xs text-(--g-71717a) block mb-1">{tr("Finalized at (server timezone)")}</label>
              <input
                type="datetime-local"
                value={finalizeTime}
                onChange={(e) => setFinalizeTime(e.target.value)}
                className="w-full bg-(--g-27272a) border border-(--g-3f3f46) rounded-lg px-3 py-2 text-sm text-(--g-fafafa) outline-none focus:border-(--g-52525b) [color-scheme:dark]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowFinalizeConfirm(null)} disabled={finalizing}
                className="px-4 py-2 rounded-md text-sm text-(--g-71717a) hover:text-(--g-fafafa) transition disabled:opacity-50">{tr("Cancel")}</button>
              <button onClick={async () => {
                setFinalizing(true);
                const guildName = showFinalizeConfirm!;
                const customTime = finalizeTime
                  ? (() => {
                      const [datePart, timePart] = finalizeTime.split("T");
                      const [y, mo, d] = datePart.split("-").map(Number);
                      const [hh, mm] = timePart.split(":").map(Number);
                      const tz = serverTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
                      // Treat input as local time in server TZ → get the UTC offset via formatToParts
                      const ref = new Date(Date.UTC(y, mo - 1, d, hh, mm));
                      const parts = new Intl.DateTimeFormat("en-US" /* fixed: parsed below */, { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(ref);
                      const off = parts.find(p => p.type === "timeZoneName")?.value || "UTC";
                      const m = off.match(/([+-])(\d{1,2}):?(\d{2})?/);
                      const sign = m?.[1] === "+" ? 1 : -1;
                      const offH = parseInt(m?.[2] || "0");
                      const offM = parseInt(m?.[3] || "0");
                      const offsetMs = sign * (offH * 60 + offM) * 60_000;
                      return new Date(Date.UTC(y, mo - 1, d, hh, mm) - offsetMs).toISOString();
                    })()
                  : new Date().toISOString();
                setShowFinalizeConfirm(null);
                setFinalizeTime("");
                try {
                  // Use previous snapshot's finalized_at as the start, so each
                  // snapshot captures only the points earned since the last one.
                  // Falls back to server created_at for the very first finalize.
                  const periodKey = `weekly:${guildName}`;
                  let since: string | null = null;
                  const { data: prevSnap } = await supabase
                    .from("leaderboard_snapshots")
                    .select("finalized_at")
                    .eq("server_id", serverId)
                    .eq("period", periodKey)
                    .order("finalized_at", { ascending: false })
                    .limit(1);
                  if (prevSnap?.[0]) {
                    since = (prevSnap[0] as any).finalized_at;
                  } else {
                    const { data: srv } = await supabase
                      .from("servers").select("created_at").eq("id", serverId).maybeSingle();
                    since = srv ? (srv as any).created_at : null;
                  }
                  const { data: freshRows } = await supabase
                    .rpc("get_leaderboard", { p_server_id: serverId, p_since: since, p_until: customTime });
                  // Filter to only this guild's members
                  const guildMembers = (freshRows || []).filter((row: any) =>
                    memberGuildNameMap.get(row.member_id) === guildName
                  );
                  const rankings = guildMembers.map((row: any, i: number) => ({
                    rank: i + 1, memberId: row.member_id, memberName: row.member_name, points: row.total_points,
                  }));
                  await finalizeResults(`weekly:${guildName}`, rankings, since || new Date(0).toISOString(), customTime);
                  toast("success", tr("{guildName} finalized", { guildName }));
                } catch { toast("error", tr("Failed to finalize")); }
                finally { setFinalizing(false); }
              }} disabled={finalizing}
                className="px-4 py-2 rounded-md text-sm font-medium bg-(--g-fafafa) hover:bg-(--g-e4e4e7) text-(--g-09090b) transition disabled:opacity-50 flex items-center gap-2">
                {finalizing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{tr("Finalize")}</button>
            </div>
          </div>
        </div>
      )}

      {/* Unfinalize confirmation */}
      {showUnfinalizeConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowUnfinalizeConfirm(null)} />
          <div className="relative bg-(--g-18181b) border border-(--g-27272a) rounded-xl w-full max-w-sm shadow-lg p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-red-500/10 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-red-400" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-(--g-fafafa)">{tr("Undo Finalization")}</h3>
                <p className="text-xs text-(--g-71717a) mt-1">{tr("Delete this snapshot and restore the previous reset date. Points will be recalculated from the earlier period.")}</p>
              </div>
            </div>
            <p className="text-xs text-(--g-a1a1aa) bg-(--g-0d0d11) rounded p-2">{trj("{label} snapshot — rankings will be lost.", { label: showUnfinalizeConfirm.label })}</p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowUnfinalizeConfirm(null)} disabled={unfinalizing}
                className="px-4 py-2 rounded-md text-sm text-(--g-71717a) hover:text-(--g-fafafa) transition disabled:opacity-50">{tr("Cancel")}</button>
              <button onClick={async () => {
                setUnfinalizing(true);
                try {
                  await deleteSnapshot(showUnfinalizeConfirm.id, showUnfinalizeConfirm.period);
                  toast("success", tr("Finalization undone. Points restored."));
                } catch { toast("error", tr("Failed to undo finalization")); }
                finally { setUnfinalizing(false); setShowUnfinalizeConfirm(null); }
              }} disabled={unfinalizing}
                className="px-4 py-2 rounded-md text-sm font-medium bg-red-500/20 text-red-400 hover:bg-red-500/30 transition disabled:opacity-50 flex items-center gap-2">
                {unfinalizing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{tr("Undo Finalization")}</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!showResetConfirm}
        title={tr("Reset {showResetConfirm} Points", { showResetConfirm: showResetConfirm ?? "" })}
        message={tr("Permanently delete ALL attendance and point adjustments for this guild. All-time scores gone. Finalize History preserved.")}
        confirmLabel={tr("Reset All Points")}
        confirmText={showResetConfirm ?? ""}
        variant="danger"
        loading={resetLoading}
        onConfirm={async () => {
          setResetLoading(true);
          const guildName = showResetConfirm!;
          setShowResetConfirm(null);
          try { const gid = guilds.find(g => g.name === guildName)?.id; if (gid && serverId) { await resetGuildPoints(gid, serverId, guildName); queryClient.invalidateQueries({ queryKey: ["leaderboard"] }); } }
          catch {}
          finally { setResetLoading(false); }
        }}
        onCancel={() => setShowResetConfirm(null)}
      />
    </div>
  );
}

function ParticipantModalInline({
  deathRecordId,
  activityInstanceId,
  bossName,
  deathTime,
  onClose,
}: {
  deathRecordId?: string;
  activityInstanceId?: string;
  bossName: string;
  deathTime: string;
  onClose: () => void;
}) {
  const { data: attendance = [], isLoading } = useAttendance(deathRecordId ?? "");
  const [activityAttendance, setActivityAttendance] = useState<{ id: string; member_id: string }[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const { data: members = [] } = useMembers();
  const memberMap = new Map(members.map((m) => [m.id, m.name]));

  useEffect(() => {
    if (activityInstanceId) {
      setActivityLoading(true);
      supabase.rpc("fetch_activity_attendance", { p_activity_instance_id: activityInstanceId })
        .then(({ data }) => { if (data) setActivityAttendance(data as any[]); })
        .then(() => setActivityLoading(false), () => setActivityLoading(false));
    }
  }, [activityInstanceId]);

  const isLoading2 = isLoading || activityLoading;
  const allAttendees = deathRecordId ? attendance : activityAttendance;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative bg-(--g-09090b) border border-(--g-27272a) rounded-xl w-full max-w-xs shadow-2xl max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-(--g-27272a) shrink-0">
          <div>
            <h3 className="text-sm font-bold text-(--g-fafafa)">{bossName}</h3>
            <p className="text-[11px] text-(--g-71717a)">{new Date(deathTime).toLocaleString()}</p>
          </div>
          <button onClick={onClose} className="text-(--g-a1a1aa) hover:text-(--g-fafafa) transition p-1">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 overflow-y-auto flex-1">
          {isLoading2 ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-5 h-5 text-(--g-71717a) animate-spin" />
            </div>
          ) : allAttendees.length === 0 ? (
            <p className="text-sm text-(--g-71717a) text-center py-4">{tr("No participants recorded.")}</p>
          ) : (
            <div>
              <p className="text-[11px] font-medium text-(--g-a1a1aa) uppercase tracking-wider mb-2">{trj("Participants ({length})", { length: allAttendees.length })}</p>
              <div className="space-y-1">
                {allAttendees.map((a) => (
                  <div key={a.id} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-(--g-18181b)/50">
                    <Users className="w-3.5 h-3.5 text-(--g-a1a1aa) shrink-0" />
                    <span className="text-sm text-(--g-fafafa)">{memberMap.get(a.member_id) ?? tr("Unknown")}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
