import { useState, useMemo, useEffect } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchMemberProfile, addMemberNote, deleteMemberNote, isSupabaseConfigured, fetchGuilds, supabase, countClanEvents, fetchClanEvents } from "@/entities";
import { attendanceRate, weeklyAttendance, WEEK } from "@/shared/lib/attendanceRate";
import { useServer } from "@/entities/server/ServerContext";
import { useAuth } from "@/entities/session/AuthContext";
import { guildColor } from "@/shared/config/constants";
import { useEscapeKey } from "@/shared/hooks/useEscapeKey";
import { BossImage } from "@/features/boss/ui/BossImage";
import { AreaChart, Area, ResponsiveContainer, Tooltip, XAxis, YAxis, LineChart, Line, BarChart, Bar, Legend } from "recharts";
import type { CpUpdate, ItemRarity } from "@/shared/types";
import {
  ArrowLeft, TrendingUp, ScrollText, Plus, Trash2, Loader2,
  User, MessageSquare, Clock, Package, Skull, Activity,
  Gift, AlertTriangle, Shield, Star, Calendar, X,
  Sword, Swords, HandMetal, ShieldHalf, ShieldCheck, Gavel, Axe, Crosshair,
  Target, Wand, Heart, Zap, Flame, Snowflake, Anchor, Footprints, Crown, Tag, Pencil,
} from "lucide-react";
import { ClassBadge, SubclassList } from "@/features/member/ui/CharacterBadges";
import { CharacterModal } from "@/features/member/ui/CharacterModal";
import { ProfileAvatar } from "@/features/member/ui/MemberAvatar";
import { MemberContactInfo } from "@/features/member/ui/MemberContact";

import { tr, trj, LOCALE } from "@/shared/i18n";
import { SELF_HOSTED, SITE_NAME } from "@/shared/config/selfHosted";

// The self-hosted clan does not track combat power (CP): no CP cards, charts or timeline entries.
// Its score is attendance alone: the share of the clan's events the member was checked in on.
// Loot goes to the whole clan, so it does not count either.
const TRACK_CP = !SELF_HOSTED;
// Nor is loot shown per player there: no items card, no loot line, no loot history.
const TRACK_LOOT = !SELF_HOSTED;
const RARITY_COLORS: Record<ItemRarity, string> = {
  common: "#71717a",
  uncommon: "#22c55e",
  rare: "#3b82f6",
  epic: "#a855f7",
  legendary: "#f59e0b",
  mythic: "#ef4444",
};

// ── Score Gauge ──
function ScoreGauge({ score, text }: { score: number; text?: string }) {
  const r = 22; const circ = 2 * Math.PI * r;
  const pct = Math.min(score / 100, 1);
  const colors = score >= 75 ? "#22c55e" : score >= 50 ? "#f59e0b" : "#ef4444";
  return (
    <svg viewBox="0 0 56 56" width="56" height="56" className="shrink-0">
      <circle cx="28" cy="28" r={r} fill="none" stroke="#27272a" strokeWidth="4"/>
      <circle cx="28" cy="28" r={r} fill="none" stroke={colors} strokeWidth="4"
        strokeDasharray={`${pct * circ} ${circ}`} strokeLinecap="round"
        transform="rotate(-90 28 28)"/>
      <text x="28" y="28" textAnchor="middle" dy="0.35em" fill="#fafafa" fontSize={text && text.length > 3 ? 12 : 14} fontWeight="bold">{text ?? score}</text>
    </svg>
  );
}

// ── Gear Slot Card ──
function GearSlot({ slotName, item, enh, rc }: { slotName: string; item: any; enh: number; rc: string }) {
  return (
    <div className="group relative" title={item ? `${item.name}${enh > 0 ? ` +${enh}` : ""}` : tr("{slotName} — Not Equipped", { slotName })}>
      <div className={`w-[88px] rounded-lg flex flex-col items-center justify-center border border-(--g-27272a) transition-all duration-200 ${
        item ? "hover:scale-[1.03] cursor-default" : "border-dashed"
      }`}>
        <p className="text-[11px] text-(--g-52525b) uppercase tracking-wider mb-0.5">{slotName}</p>
        {item ? (
          <>
            <div className="w-16 h-16 rounded-xl flex items-center justify-center relative" style={{ backgroundColor: `${rc}14` }}>
              {item.image_url ? (
                <img src={item.image_url} alt="" className="w-14 h-14 rounded-lg object-cover" />
              ) : (
                <Star className="w-8 h-8" style={{ color: rc }} />
              )}
              {enh > 0 && (
                <span className="absolute right-[8%] bottom-[8%] text-[11px] font-black text-amber-400 bg-black/60 rounded-full px-1.5 leading-none py-0.5">+{enh}</span>
              )}
            </div>
            <p className="text-[11px] font-medium mt-0.5 text-center w-full leading-tight" style={{ color: rc }}>{item.name}</p>
          </>
        ) : (
          <div className="w-16 h-16 rounded-xl flex items-center justify-center bg-transparent">
            <Shield className="w-7 h-7 text-(--g-27272a)" />
          </div>
        )}
      </div>
    </div>
  );
}

export function MemberProfileView() {
  const { memberId } = useParams<{ memberId: string }>();
  const navigate = useNavigate();
  const { currentServer } = useServer();
  const { isViewer, user } = useAuth();
  const [editCharacter, setEditCharacter] = useState(false);
  const queryClient = useQueryClient();
  const configured = isSupabaseConfigured();

  const { data: profile, isLoading } = useQuery({
    queryKey: ["memberProfile", memberId],
    queryFn: () => fetchMemberProfile(memberId!),
    enabled: !!memberId && configured,
  });
  // The member's own server, not the visitor's current one: the bot's
  // /m/<slug> links reach signed-out visitors and members of other servers.
  const serverId = profile?.server_id ?? null;
  const isOwnServer = !!serverId && serverId === currentServer?.id;
  const isStaff = isOwnServer && (currentServer?.role === "owner" || currentServer?.role === "moderator");
  const { data: memberServerTz } = useQuery({
    queryKey: ["serverTimezone", serverId],
    queryFn: async () => {
      const { data } = await supabase.from("servers").select("timezone").eq("id", serverId!).maybeSingle();
      return (data?.timezone as string | null) ?? null;
    },
    staleTime: 300000,
    enabled: !!serverId && !isOwnServer && configured,
  });
  const serverTz = (isOwnServer ? currentServer?.timezone : memberServerTz) || "UTC";

  // Compute week/month start in the server's timezone
  const weekStart = (() => {
    const now = new Date();
    const serverStr = now.toLocaleString("sv-SE", { timeZone: serverTz, hour12: false });
    const [sDate, sTime] = serverStr.split(" ");
    const [sy, sm, sd] = sDate.split("-").map(Number);
    const [sh, smm] = sTime.split(":").map(Number);
    const utcStr = now.toLocaleString("sv-SE", { timeZone: "UTC", hour12: false });
    const [uDate, uTime] = utcStr.split(" ");
    const [uy, um, ud] = uDate.split("-").map(Number);
    const [uh, umm] = uTime.split(":").map(Number);
    const offsetMs = Date.UTC(sy, sm - 1, sd, sh, smm, 0) - Date.UTC(uy, um - 1, ud, uh, umm, 0);
    // Day of week from server's local date (Jan 1, 2000 = Saturday)
    const jan1 = Date.UTC(2000, 0, 1);
    const target = Date.UTC(sy, sm - 1, sd);
    const diffDays = Math.round((target - jan1) / 86400000);
    const dow = ((diffDays + 6) % 7 + 7) % 7; // 0=Sun, 1=Mon … 6=Sat
    const mondayOffset = dow === 0 ? 6 : dow - 1;
    return new Date(Date.UTC(sy, sm - 1, sd - mondayOffset, 0, 0, 0) - offsetMs);
  })();
  const monthStart = (() => {
    const now = new Date();
    const serverStr = now.toLocaleString("sv-SE", { timeZone: serverTz, hour12: false });
    const [sDate, sTime] = serverStr.split(" ");
    const [sy, sm, sd] = sDate.split("-").map(Number);
    const [sh, smm] = sTime.split(":").map(Number);
    const utcStr = now.toLocaleString("sv-SE", { timeZone: "UTC", hour12: false });
    const [uDate, uTime] = utcStr.split(" ");
    const [uy, um, ud] = uDate.split("-").map(Number);
    const [uh, umm] = uTime.split(":").map(Number);
    const offsetMs = Date.UTC(sy, sm - 1, sd, sh, smm, 0) - Date.UTC(uy, um - 1, ud, uh, umm, 0);
    return new Date(Date.UTC(sy, sm - 1, 1, 0, 0, 0) - offsetMs);
  })();

  const { data: guilds = [] } = useQuery({
    queryKey: ["guilds", serverId],
    queryFn: () => fetchGuilds(serverId),
    staleTime: 60000,
    enabled: !!serverId && configured,
  });

  // Total events since member joined (guild-owned bosses + guild activities only)
  const { data: totalEventsSinceJoined = 0 } = useQuery({
    queryKey: ["totalEventsSinceJoined", memberId, profile?.created_at, profile?.guild_id],
    queryFn: async () => {
      if (!profile?.created_at || !serverId || (TRACK_CP && !profile.guild_id)) return 0;
      return countClanEvents(serverId, profile.guild_id ?? null, profile.created_at);
    },
    enabled: !!serverId && !!memberId && configured,
  });

  // Total events this week and month (guild-owned bosses + guild activities)
  const weekStartISO = weekStart.toISOString();
  const monthStartISO = monthStart.toISOString();

  // Server-scoped weekly attendance for this member (uses same RPC as MembersView progress tab)
  const { data: memberAttendanceWeek = 0 } = useQuery({
    queryKey: ["memberAttendanceWeek", serverId, weekStartISO, memberId],
    queryFn: async () => {
      if (!serverId || !memberId) return 0;
      const { data } = await supabase.rpc("get_weekly_attendance", {
        p_server_id: serverId,
        p_since: weekStartISO,
      });
      const rows = (data || []) as { member_id: string; count: number }[];
      // One row for boss kills and one for activities
      return rows.filter(r => r.member_id === memberId).reduce((n, r) => n + Number(r.count), 0);
    },
    enabled: TRACK_CP && !!serverId && !!memberId && configured,
  });

  const { data: clanWeekCount = 0 } = useQuery({
    queryKey: ["totalEventsWeek", serverId, weekStartISO, profile?.guild_id],
    queryFn: async () => {
      if (!serverId || !profile?.guild_id) return 0;
      return countClanEvents(serverId, profile.guild_id, weekStartISO);
    },
    enabled: TRACK_CP && !!serverId && configured,
  });
  const { data: clanMonthCount = 0 } = useQuery({
    queryKey: ["totalEventsMonth", serverId, monthStartISO, profile?.guild_id],
    queryFn: async () => {
      if (!serverId || !profile?.guild_id) return 0;
      return countClanEvents(serverId, profile.guild_id, monthStartISO);
    },
    enabled: TRACK_CP && !!serverId && configured,
  });

  // Self-hosted: the clan's events of the last 12 weeks, to measure attendance against
  const clanEventsSince = new Date(Math.floor(Date.now() / 86400000) * 86400000 - 12 * WEEK).toISOString();
  const { data: clanEvents = [] } = useQuery({
    queryKey: ["clanEvents", serverId, profile?.guild_id, clanEventsSince],
    queryFn: () => fetchClanEvents(serverId!, profile?.guild_id ?? null, clanEventsSince),
    enabled: !TRACK_CP && !!serverId && !!profile && configured,
  });

  // ── Gear Planner data ──
  const { data: gameSlug } = useQuery({
    queryKey: ["serverGame", serverId],
    queryFn: async () => { const { data } = await supabase.from("servers").select("game").eq("id", serverId).single(); return data?.game || null; },
    enabled: !!serverId && configured,
  });
  const { data: gearSlotDefs = [] } = useQuery<any[]>({
    queryKey: ["gearSlots", gameSlug],
    queryFn: async () => { const { data } = await supabase.from("gear_slots").select("id, name, sort_order").eq("game", gameSlug).order("sort_order"); return data || []; },
    enabled: !!gameSlug && configured,
  });
  const { data: memberGear = [] } = useQuery<any[]>({
    queryKey: ["memberGearProfile", memberId],
    queryFn: async () => { const { data } = await supabase.from("member_gear").select("id, member_id, slot_id, catalog_item_id, enhancement_level").eq("member_id", memberId); return data || []; },
    enabled: !!memberId && configured && !!gameSlug,
  });
  const { data: gearItems = [] } = useQuery<any[]>({
    queryKey: ["gameItems", gameSlug],
    queryFn: async () => { if (!gameSlug) return []; const { data } = await supabase.from("items").select("*").eq("game", gameSlug).order("name"); return data || []; },
    enabled: !!gameSlug && configured,
  });

  const gearMap = useMemo(() => { const m: Record<string, any> = {}; memberGear.forEach((g: any) => { m[g.slot_id] = g; }); return m; }, [memberGear]);
  const gearItemMap = useMemo(() => { const m: Record<string, any> = {}; gearItems.forEach((i: any) => { m[i.id] = i; }); return m; }, [gearItems]);

  // Class icons & colors from server_classes
  const [classIcons, setClassIcons] = useState<Record<string, string>>({});
  const [classColors, setClassColors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!serverId) return;
    supabase.from("server_classes").select("name, icon, color").eq("server_id", serverId)
      .then(({ data }) => {
        if (data) {
          const icons: Record<string, string> = {}; const colors: Record<string, string> = {};
          (data as any[]).forEach(r => { icons[r.name] = r.icon; colors[r.name] = r.color; });
          setClassIcons(icons); setClassColors(colors);
        }
      });
  }, [serverId]);

  const CLASS_ICONS: { name: string; icon: React.ElementType }[] = [
    { name: "Sword", icon: Sword }, { name: "Swords", icon: Swords }, { name: "HandMetal", icon: HandMetal },
    { name: "ShieldIcon", icon: Shield }, { name: "ShieldHalf", icon: ShieldHalf }, { name: "ShieldCheck", icon: ShieldCheck },
    { name: "Gavel", icon: Gavel }, { name: "Axe", icon: Axe }, { name: "Crosshair", icon: Crosshair },
    { name: "Target", icon: Target }, { name: "Wand", icon: Wand }, { name: "Heart", icon: Heart },
    { name: "Zap", icon: Zap }, { name: "Flame", icon: Flame }, { name: "Snowflake", icon: Snowflake },
    { name: "SkullIcon", icon: Skull }, { name: "Star", icon: Star }, { name: "Crown", icon: Crown },
    { name: "Anchor", icon: Anchor }, { name: "Footprints", icon: Footprints },
  ];
  const getClassIcon = (iconName: string) => {
    const entry = CLASS_ICONS.find(c => c.name === iconName);
    return entry ? entry.icon : Tag;
  };

  const memberGuild = guilds.find(g => g.id === profile?.guild_id);
  const gColor = memberGuild ? guildColor(memberGuild.name) : null;

  const [newNote, setNewNote] = useState("");
  const [addingNote, setAddingNote] = useState(false);
  const [selectedUpdate, setSelectedUpdate] = useState<CpUpdate | null>(null);
  const [timelineFilter, setTimelineFilter] = useState<string>("all");
  const [fullScreenImage, setFullScreenImage] = useState<string | null>(null);
  const [timelineVisible, setTimelineVisible] = useState<number>(20);
  useEscapeKey(() => setSelectedUpdate(null), !!selectedUpdate);
  useEscapeKey(() => setFullScreenImage(null), !!fullScreenImage);

  // Reset timeline when member changes
  useEffect(() => { setTimelineVisible(20); }, [memberId]);

  // Reset timeline pagination when filter changes
  useEffect(() => { setTimelineVisible(20); }, [timelineFilter]);

  const addNoteMutation = useMutation({
    mutationFn: (note: string) => addMemberNote({ server_id: serverId!, member_id: memberId!, note }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["memberProfile", memberId] }); setNewNote(""); },
  });
  const deleteNoteMutation = useMutation({
    mutationFn: (noteId: string) => deleteMemberNote(noteId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["memberProfile", memberId] }),
  });

  const handleAddNote = async () => {
    if (!newNote.trim() || addingNote) return;
    setAddingNote(true);
    try { await addNoteMutation.mutateAsync(newNote.trim()); } finally { setAddingNote(false); }
  };

  const fmtCp = (cp: number | null | undefined) => cp != null ? cp.toLocaleString() : "—";
  const fmtDateTime = (d: string) => {
    const date = new Date(d);
    return date.toLocaleDateString(LOCALE, { month: "short", day: "numeric", year: "numeric" }) + " · " +
      date.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
  };
  const fmtDate = (d: string | null) => d ? new Date(d).toLocaleDateString(LOCALE, { month: "short", day: "numeric", year: "numeric" }) : "—";
  const timeAgo = (d: string | null) => {
    if (!d) return "Never";
    const ms = Date.now() - new Date(d).getTime();
    const days = Math.floor(ms / 86400000);
    if (days === 0) return "Today";
    if (days === 1) return "Yesterday";
    if (days < 7) return tr("{days}d ago", { days });
    if (days < 30) return tr("{v1}w ago", { v1: Math.floor(days / 7) });
    return fmtDate(d);
  };

  // ── Computed Data (must be before early returns — hooks order) ──
  const approvedUpdates = useMemo(() =>
    profile ? profile.cp_history.filter((u: CpUpdate) => u.status === "approved") : [],
  [profile]);

  // Helper: get event time (death_time or end_time), fallback to created_at
  // Supports both nested format (direct Supabase query) and flat format (RPC)
  const attEventTime = (a: any) => {
    if (a.death_time) return new Date(a.death_time).getTime();
    if (a.death_records?.death_time) return new Date(a.death_records.death_time).getTime();
    if (a.end_time) return new Date(a.end_time).getTime();
    if (a.activity_instances?.end_time) return new Date(a.activity_instances.end_time).getTime();
    return new Date(a.created_at).getTime();
  };

  const lastAttended = useMemo(() => {
    if (!profile) return null;
    const dates: number[] = [];
    (profile.attendance_history || []).forEach((a: any) => dates.push(attEventTime(a)));
    (profile.activity_attendance || []).forEach((a: any) => dates.push(attEventTime(a)));
    return dates.length > 0 ? new Date(Math.max(...dates)).toISOString() : null;
  }, [profile]);
  const totalEvents = profile ? (profile.attendance_history?.length || 0) + (profile.activity_attendance?.length || 0) : 0;

  // 7-day and 30-day event counts (computed fresh each render)
  const events7d = (() => {
    if (!profile) return 0;
    const cutoff = Date.now() - 7 * 86400000;
    const hunts = (profile.attendance_history || []).filter((a: any) => attEventTime(a) >= cutoff).length;
    const acts = (profile.activity_attendance || []).filter((a: any) => attEventTime(a) >= cutoff).length;
    return hunts + acts;
  })();
  const events30d = (() => {
    if (!profile) return 0;
    const cutoff = Date.now() - 30 * 86400000;
    const hunts = (profile.attendance_history || []).filter((a: any) => attEventTime(a) >= cutoff).length;
    const acts = (profile.activity_attendance || []).filter((a: any) => attEventTime(a) >= cutoff).length;
    return hunts + acts;
  })();
  const [eventsRange, setEventsRange] = useState<"weekly" | "monthly" | "all">("weekly");

  const weekEvents = useMemo(() => {
    if (!profile) return 0;
    const cutoff = weekStart.getTime();
    const hunts = (profile.attendance_history || []).filter((a: any) => attEventTime(a) >= cutoff).length;
    const acts = (profile.activity_attendance || []).filter((a: any) => attEventTime(a) >= cutoff).length;
    return hunts + acts;
  }, [profile, weekStart]);
  const monthAttendedAll = useMemo(() => {
    if (!profile) return 0;
    const cutoff = monthStart.getTime();
    const hunts = (profile.attendance_history || []).filter((a: any) => attEventTime(a) >= cutoff).length;
    const acts = (profile.activity_attendance || []).filter((a: any) => attEventTime(a) >= cutoff).length;
    return hunts + acts;
  }, [profile, monthStart]);

  // Self-hosted: attendance against the clan's events, counted from the member's first day
  const attendedIds = useMemo(() => new Set<string>([
    ...(profile?.attendance_history || []).map((a: any) => a.death_record_id),
    ...(profile?.activity_attendance || []).map((a: any) => a.activity_instance_id),
  ].filter(Boolean)), [profile]);
  const joinedAt = useMemo(() => {
    if (!profile) return 0;
    const first = Math.min(
      profile.created_at ? new Date(profile.created_at).getTime() : Infinity,
      ...(profile.attendance_history || []).map(attEventTime),
      ...(profile.activity_attendance || []).map(attEventTime),
    );
    return Number.isFinite(first) ? first : 0;
  }, [profile]);
  const weekStartMs = weekStart.getTime(), monthStartMs = monthStart.getTime();
  const weekRate = useMemo(() => attendanceRate(clanEvents, attendedIds, Math.max(weekStartMs, joinedAt), Infinity), [clanEvents, attendedIds, weekStartMs, joinedAt]);
  const monthRate = useMemo(() => attendanceRate(clanEvents, attendedIds, Math.max(monthStartMs, joinedAt), Infinity), [clanEvents, attendedIds, monthStartMs, joinedAt]);
  const rate4w = useMemo(() => attendanceRate(clanEvents, attendedIds, Math.max(Date.now() - 4 * WEEK, joinedAt), Infinity), [clanEvents, attendedIds, joinedAt]);
  const totalEventsWeek = TRACK_CP ? clanWeekCount : weekRate.events;
  const totalEventsMonth = TRACK_CP ? clanMonthCount : monthRate.events;
  const monthEvents = TRACK_CP ? monthAttendedAll : monthRate.attended;

  // Use the server-scoped RPC value for weekly display (matches MembersView progress tab)
  const serverWeekEvents = TRACK_CP ? memberAttendanceWeek : weekRate.attended;
  const eventsDisplay = eventsRange === "weekly" ? serverWeekEvents : eventsRange === "monthly" ? monthEvents : totalEvents;
  const eventsLabel = eventsRange === "weekly" ? tr("This Week") : eventsRange === "monthly" ? tr("This Month") : tr("All Time");
  const fmtShortDate = (d: Date) => d.toLocaleDateString(LOCALE, { month: "short", day: "numeric" });
  // Period-specific absences (use server-scoped value for weekly)
  const weekAbsences = Math.max(0, totalEventsWeek - serverWeekEvents);
  const monthAbsences = Math.max(0, totalEventsMonth - monthEvents);
  const allAbsences = Math.max(0, totalEventsSinceJoined - totalEvents);
  const displayAbsences = eventsRange === "weekly" ? weekAbsences : eventsRange === "monthly" ? monthAbsences : allAbsences;
  // Disjoint time windows (each item counted in exactly one bucket)
  const loot14d = (() => {
    if (!profile) return 0;
    const from = Date.now() - 14 * 86400000;
    return (profile.loot_history || []).filter((l: any) => new Date(l.distributed_at).getTime() >= from).length;
  })();
  const loot3mo = (() => {
    if (!profile) return 0;
    const from = Date.now() - 90 * 86400000;
    const to = Date.now() - 14 * 86400000;
    return (profile.loot_history || []).filter((l: any) => { const t = new Date(l.distributed_at).getTime(); return t >= from && t < to; }).length;
  })();
  const loot6mo = (() => {
    if (!profile) return 0;
    const from = Date.now() - 180 * 86400000;
    const to = Date.now() - 90 * 86400000;
    return (profile.loot_history || []).filter((l: any) => { const t = new Date(l.distributed_at).getTime(); return t >= from && t < to; }).length;
  })();
  const loot1yr = (() => {
    if (!profile) return 0;
    const from = Date.now() - 365 * 86400000;
    const to = Date.now() - 180 * 86400000;
    return (profile.loot_history || []).filter((l: any) => { const t = new Date(l.distributed_at).getTime(); return t >= from && t < to; }).length;
  })();
  const loot2yr = (() => {
    if (!profile) return 0;
    const from = Date.now() - 730 * 86400000;
    const to = Date.now() - 365 * 86400000;
    return (profile.loot_history || []).filter((l: any) => { const t = new Date(l.distributed_at).getTime(); return t >= from && t < to; }).length;
  })();
  const risks: string[] = useMemo(() => {
    if (!profile) return [];
    const r: string[] = [];
    // Days since the last check-in, or since joining for someone not checked in yet
    // (was a flat "Inactive 999 days" even for a member who joined yesterday)
    const daysActive = Math.floor((Date.now() - new Date(lastAttended ?? profile.created_at).getTime()) / 86400000);
    if (daysActive >= 7) r.push(lastAttended ? tr("No activity for {days} days", { days: daysActive }) : tr("Not checked in once in {days} days in the clan", { days: daysActive }));
    const lastCp = approvedUpdates.length > 0 ? approvedUpdates[0].submitted_at : null;
    const daysCp = lastCp ? Math.floor((Date.now() - new Date(lastCp).getTime()) / 86400000) : 999;
    if (TRACK_CP && daysCp >= 14) r.push(tr("No CP update in 14+ days"));
    if (TRACK_CP && profile.cp_growth_7d != null && profile.cp_growth_7d < 0) r.push(tr("Declining CP"));
    return r;
  }, [profile, lastAttended, approvedUpdates]);
  const daysSinceActive = lastAttended ? Math.floor((Date.now() - new Date(lastAttended).getTime()) / 86400000) : 999;
  const score = useMemo(() => {
    if (!profile) return 0;
    if (!TRACK_CP) return rate4w.pct ?? 0; // attendance over the last 4 weeks, in %
    let s = 0;
    s += Math.min(40, totalEvents * 2);
    const growth = profile.cp_growth_30d ?? 0;
    if (TRACK_CP) s += Math.min(30, Math.max(0, growth / 100));
    s += Math.max(0, 20 - daysSinceActive * 1.5);
    const recent = (profile.attendance_history || []).filter((a: any) => attEventTime(a) > Date.now() - 14 * 86400000);
    s += Math.min(10, recent.length * 2);
    return Math.round(Math.min(100, Math.max(0, s)));
  }, [profile, totalEvents, daysSinceActive, rate4w]);
  const cpSparkData = useMemo(() => {
    const items = approvedUpdates.slice(0, 20).reverse(); // oldest first
    return items.map((u: CpUpdate, i: number) => {
      const prev = i > 0 ? items[i - 1].new_cp : null;
      const pct = prev && prev > 0 ? ((u.new_cp - prev) / prev * 100) : null;
      return {
        cp: u.new_cp,
        date: new Date(u.submitted_at).toLocaleDateString(LOCALE, { month: "short", day: "numeric" }),
        change: pct != null ? (pct >= 0 ? `+${pct.toFixed(1)}%` : `${pct.toFixed(1)}%`) : null,
      };
    });
  }, [approvedUpdates]);

  // CP trend: "up" (green) / "down" (red) / "flat" (neutral)
  const cpTrend: "up" | "down" | "flat" = useMemo(() => {
    if (cpSparkData.length < 2) return "flat";
    const first = cpSparkData[0].cp;
    const last = cpSparkData[cpSparkData.length - 1].cp;
    if (last > first) return "up";
    if (last < first) return "down";
    return "flat";
  }, [cpSparkData]);
  const cpTrendColor = cpTrend === "up" ? "#22c55e" : cpTrend === "down" ? "#ef4444" : "#a1a1aa";
  const cpPctChange: number | null = useMemo(() => {
    if (cpSparkData.length < 2) return null;
    const first = cpSparkData[0].cp;
    const last = cpSparkData[cpSparkData.length - 1].cp;
    return first > 0 ? ((last - first) / first * 100) : null;
  }, [cpSparkData]);

  // Account status summary — natural language commentary
  const accountSummary = useMemo(() => {
    if (!profile) return null;
    const lines: { text: string; colorClass: string }[] = [];

    // CP progress commentary
    if (!TRACK_CP) {
      // no combat power on a self-hosted site
    } else if (cpTrend === "up" && cpPctChange != null) {
      lines.push({ text: tr("CP is trending up +{cpPctChange}% over your last {length} updates — great progress!", { cpPctChange: cpPctChange.toFixed(1), length: cpSparkData.length }), colorClass: "text-green-400" });
    } else if (cpTrend === "down" && cpPctChange != null) {
      lines.push({ text: tr("CP is down {cpPctChange}% — time to gear up and catch up!", { cpPctChange: cpPctChange.toFixed(1) }), colorClass: "text-red-400" });
    } else if (cpTrend === "flat") {
      lines.push({ text: tr("CP has been steady — keep pushing to grow stronger."), colorClass: "text-(--g-a1a1aa)" });
    }

    // Attendance commentary — based on weekly performance (uses server-scoped RPC value)
    if (totalEventsWeek > 0) {
      const pct = Math.round((serverWeekEvents / totalEventsWeek) * 100);
      if (pct >= 80) {
        lines.push({ text: tr("Excellent attendance — {serverWeekEvents}/{totalEventsWeek} events this week ({pct}%).", { serverWeekEvents, totalEventsWeek, pct }), colorClass: "text-green-400" });
      } else if (pct >= 50) {
        lines.push({ text: tr("Good attendance — {serverWeekEvents}/{totalEventsWeek} events this week ({pct}%).", { serverWeekEvents, totalEventsWeek, pct }), colorClass: "text-amber-400" });
      } else if (serverWeekEvents > 0) {
        lines.push({ text: tr("Low attendance — only {serverWeekEvents}/{totalEventsWeek} events this week ({pct}%).", { serverWeekEvents, totalEventsWeek, pct }), colorClass: "text-(--g-a1a1aa)" });
      } else {
        lines.push({ text: tr("Missed all {totalEventsWeek} events this week — time to catch up!", { totalEventsWeek }), colorClass: "text-red-400" });
      }
    } else if (totalEvents > 0) {
      if (totalEvents >= 20) {
        lines.push({ text: tr("Very active — {totalEvents} events attended. Keep it up!", { totalEvents }), colorClass: "text-green-400" });
      } else if (totalEvents >= 5) {
        lines.push({ text: tr("Moderately active with {totalEvents} events attended.", { totalEvents }), colorClass: "text-amber-400" });
      } else {
        lines.push({ text: tr("Just getting started — {totalEvents} event{v1} attended so far.", { totalEvents, v1: totalEvents !== 1 ? "s" : "" }), colorClass: "text-(--g-a1a1aa)" });
      }
    }

    if (daysSinceActive >= 7 && daysSinceActive < 999) {
      lines.push({ text: tr("Last seen {daysSinceActive} days ago — time to check in!", { daysSinceActive }), colorClass: "text-red-400" });
    }

    // Score commentary
    if (!TRACK_CP) {
      if (rate4w.pct != null) {
        const { pct, attended, events } = rate4w;
        lines.push({ text: tr("Attendance over the last 4 weeks: {pct}% ({attended} of {events} clan events).", { pct, attended, events }), colorClass: pct >= 75 ? "text-green-400" : pct >= 50 ? "text-amber-400" : "text-red-400" });
      }
    } else if (score >= 75) {
      lines.push({ text: tr("Excellent performance score of {score}/100.", { score }), colorClass: "text-green-400" });
    } else if (score >= 50) {
      lines.push({ text: tr("Decent score of {score}/100 — room to grow.", { score }), colorClass: "text-amber-400" });
    } else if (score > 0) {
      lines.push({ text: tr("Low score of {score}/100 — focus on attendance and CP growth.", { score }), colorClass: "text-red-400" });
    }

    if (risks.length > 0) {
      lines.push({ text: risks.join(" · "), colorClass: "text-red-400" });
    }

    if (lines.length === 0) {
      lines.push({ text: (TRACK_CP ? tr("Not enough data yet — start attending events and updating CP to see your summary.") : tr("Not enough data yet — start attending events to see your summary.")), colorClass: "text-(--g-a1a1aa)" });
    }

    return lines;
  }, [profile, cpTrend, cpPctChange, cpSparkData.length, totalEvents, daysSinceActive, score, risks, rate4w, totalEventsWeek, serverWeekEvents]);

  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 640);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  // ── Weekly Performance Score (12 weeks) ──
  const weeklyPerf = useMemo(() => {
    if (!profile) return [];
    const weekLabel = (end: number) => new Date(end).toLocaleDateString(LOCALE, { month: "short", day: "numeric" });
    // Self-hosted: each week's share of the clan's events, 0% weeks included
    if (!TRACK_CP) return weeklyAttendance(clanEvents, attendedIds, Date.now(), 12, joinedAt)
      .map(w => ({ label: weekLabel(w.end), score: w.pct, attended: w.attended, events: w.events }));
    const weeks: { label: string; score: number; attended?: number; events?: number }[] = [];
    const now = Date.now();
    for (let w = 11; w >= 0; w--) {
      const start = now - (w + 1) * 7 * 86400000;
      const end = now - w * 7 * 86400000;
      const attCount = (profile.attendance_history || []).filter((a: any) => {
        const t = attEventTime(a); return t >= start && t < end;
      }).length + (profile.activity_attendance || []).filter((a: any) => {
        const t = attEventTime(a); return t >= start && t < end;
      }).length;
      const weekUps = approvedUpdates.filter((u: CpUpdate) => {
        const t = new Date(u.submitted_at).getTime(); return t >= start && t < end;
      });
      const growthVal = weekUps.length >= 2
        ? Math.max(...weekUps.map(u => u.new_cp)) - Math.min(...weekUps.map(u => u.new_cp)) : 0;
      const actCount = weekUps.length + (profile.loot_history || []).filter((l: any) => {
        const t = new Date(l.distributed_at).getTime(); return t >= start && t < end;
      }).length;
      const total = Math.round(Math.min(100, attCount * 20) * 0.4 + Math.min(100, growthVal / 10) * 0.4 + Math.min(100, actCount * 20) * 0.2);
      weeks.push({ label: weekLabel(end), score: total });
    }
    return weeks.filter(w => w.score > 0);
  }, [profile, approvedUpdates, clanEvents, attendedIds, joinedAt]);

  // ── Daily Activity (filterable) ──
  const [activityDays, setActivityDays] = useState<number>(7);
  const activityRanges = [
    { days: 7, label: tr("This Week") },
    { days: 30, label: tr("30d") },
    { days: 60, label: tr("60d") },
    { days: 90, label: tr("90d") },
    { days: 0, label: "Max" },
  ];

  const dailyActivity = useMemo(() => {
    if (!profile) return [];
    const now = Date.now();

    // Align start with server timezone boundaries when possible
    let rangeStart: number;
    let rangeDays: number;
    let bucketDays: number;

    if (activityDays === 7) {
      rangeStart = weekStart.getTime();
      rangeDays = Math.ceil((now - rangeStart) / 86400000);
      bucketDays = 1;
    } else if (activityDays === 30) {
      rangeStart = monthStart.getTime();
      rangeDays = Math.ceil((now - rangeStart) / 86400000);
      bucketDays = 1;
    } else {
      rangeDays = activityDays > 0 ? activityDays : 365;
      bucketDays = rangeDays <= 60 ? 2 : 7;
      rangeStart = now - rangeDays * 86400000;
    }

    const buckets: { label: string; hunts: number; activities: number; loot: number }[] = [];
    for (let i = 0; i < rangeDays; i += bucketDays) {
      const start = rangeStart + i * 86400000;
      const end = Math.min(now, start + bucketDays * 86400000);
      buckets.push({
        label: bucketDays >= 7
          ? new Date(start).toLocaleDateString(LOCALE, { month: "short", day: "numeric" })
          : new Date(start).toLocaleDateString(LOCALE, { month: "short", day: "numeric" }),
        hunts: (profile.attendance_history || []).filter((a: any) => { const t = attEventTime(a); return t >= start && t < end; }).length,
        activities: (profile.activity_attendance || []).filter((a: any) => { const t = attEventTime(a); return t >= start && t < end; }).length,
        loot: (profile.loot_history || []).filter((l: any) => { const t = new Date(l.distributed_at).getTime(); return t >= start && t < end; }).length,
      });
    }
    return buckets;
  }, [profile, activityDays, weekStart, monthStart]);

  const timeline = useMemo(() => {
    if (!profile) return [];
    const items: { type: "cp"|"attendance"|"note"; date: string; data: any }[] = [];
    if (TRACK_CP) profile.cp_history.forEach((u: CpUpdate) => items.push({ type: "cp", date: u.submitted_at, data: u }));
    (profile.attendance_history || []).forEach((a: any) => items.push({ type: "attendance", date: a.created_at, data: a }));
    profile.notes.forEach((n: any) => items.push({ type: "note", date: n.created_at, data: n }));
    return items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [profile]);

  // CP change per entry — computed chronologically (by date), not by entry order
  const cpChronoChange = useMemo(() => {
    const map = new Map<string, number | null>(); // cpUpdate.id → delta
    const approved = (profile?.cp_history || [])
      .filter(u => u.status === "approved")
      .sort((a, b) => new Date(a.submitted_at).getTime() - new Date(b.submitted_at).getTime()); // oldest first
    for (let i = 0; i < approved.length; i++) {
      const prev = i > 0 ? approved[i - 1].new_cp : null;
      map.set(approved[i].id, prev != null ? approved[i].new_cp - prev : null);
    }
    return map;
  }, [profile]);

  if (isLoading) return <div className="flex justify-center py-20"><Loader2 className="w-8 h-8 text-(--g-71717a) animate-spin"/></div>;
  if (!profile) return <div className="text-center py-20"><p className="text-(--g-71717a)">{tr("Member not found.")}</p><button onClick={() => (isViewer || !isStaff) ? navigate("/") : navigate(-1)} className="mt-4 text-(--g-a1a1aa) hover:text-(--g-fafafa) text-sm">{tr("← Go back")}</button></div>;

  const filteredTimeline = timelineFilter === "all" ? timeline : timeline.filter(e => e.type === timelineFilter);

  const typeConfig: Record<string, { icon: React.ReactNode; dot: string; label: string }> = {
    cp: { icon: <TrendingUp className="w-3.5 h-3.5"/>, dot: "bg-green-500", label: tr("CP Update") },
    attendance: { icon: <Skull className="w-3.5 h-3.5"/>, dot: "bg-blue-500", label: tr("Attendance") },
    note: { icon: <ScrollText className="w-3.5 h-3.5"/>, dot: "bg-purple-500", label: tr("Note") },
  };

  return (
    <div className="w-full max-w-[100%] 2xl:max-w-[1600px] mx-auto px-3 sm:px-4 py-4 sm:py-6 space-y-4 sm:space-y-5">
      {/* Back */}
      <button onClick={() => (isViewer || !isStaff) ? navigate("/") : navigate(-1)} className="flex items-center gap-1.5 text-(--g-a1a1aa) hover:text-(--g-fafafa) text-sm transition">
        <ArrowLeft className="w-4 h-4"/>{(isViewer || !isStaff) ? tr("Back to {site}", { site: SITE_NAME }) : tr("Back to Members")}
      </button>

      {/* ── Profile Header ── */}
      <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-start gap-4">
          <div className="flex items-start gap-4 flex-1 min-w-0">
            {/* Avatar: the player uploads their own, the leader and officers can change or remove anyone's */}
            <ProfileAvatar
              memberId={profile.id}
              serverId={profile.server_id ?? ""}
              path={profile.avatar_path}
              canEdit={SELF_HOSTED && !isViewer && (isStaff || (!!user && (profile as any).user_id === user.id))}
              fallback={profile.class && classIcons[profile.class] ? (() => {
                const CIcon = getClassIcon(classIcons[profile.class]);
                const color = classColors[profile.class] || "#a1a1aa";
                return <CIcon className="w-7 h-7" style={{ color }} />;
              })() : (
                <User className="w-7 h-7 text-(--g-a1a1aa)" />
              )}
            />
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-(--g-fafafa) truncate">{profile.name}</h1>
              <div className="flex flex-wrap items-center gap-2 mt-1">
                {memberGuild && gColor && <span className={`text-[11px] px-1.5 py-0.5 rounded border flex items-center gap-1 ${gColor.bg} ${gColor.text} ${gColor.border}`}><Shield className="w-2.5 h-2.5"/>{memberGuild.name}</span>}
                {profile.class && classIcons[profile.class] && (() => {
                  const CIcon = getClassIcon(classIcons[profile.class]);
                  const color = classColors[profile.class] || "#a1a1aa";
                  return (
                    <span className="text-[11px] px-1.5 py-0.5 rounded border flex items-center gap-1" style={{ color, borderColor: `${color}40`, backgroundColor: `${color}15` }}>
                      <CIcon className="w-2.5 h-2.5"/>{profile.class}
                    </span>
                  );
                })()}
                {profile.discord_user_id && <span className="text-[11px] text-(--g-52525b) flex items-center gap-1"><MessageSquare className="w-2.5 h-2.5"/>{tr("Discord linked")}</span>}
                <span className="text-[11px] text-(--g-52525b) flex items-center gap-1"><Calendar className="w-2.5 h-2.5"/>{trj("Joined {fmtDate}", { fmtDate: fmtDate(profile.created_at) })}</span>
              </div>
              {SELF_HOSTED && (
                // Class, level and subclasses: the player edits their own, the leader and officers anyone's
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5">
                  <ClassBadge name={profile.class} level={(profile as any).level ?? null} />
                  {((profile as any).subclasses ?? []).some((s: any) => s.class) && <SubclassList subclasses={(profile as any).subclasses} />}
                  {!isViewer && (isStaff || (!!user && (profile as any).user_id === user.id)) && (
                    <button onClick={() => setEditCharacter(true)} className="text-[11px] text-(--g-71717a) hover:text-(--g-fafafa) inline-flex items-center gap-1">
                      <Pencil className="w-3 h-3"/>{tr("Edit character")}
                    </button>
                  )}
                </div>
              )}
              {SELF_HOSTED && !isViewer && !!user && (
                // Prime time and Telegram: only members of this clan get them (member_contacts)
                <MemberContactInfo memberId={profile.id} memberName={profile.name} serverTz={serverTz}
                  canEdit={isStaff || (profile as any).user_id === user.id} own={(profile as any).user_id === user.id} />
              )}
            </div>
          </div>
          {/* Risk indicators */}
          {risks.length > 0 && (
            <div className="flex flex-wrap gap-1.5 sm:self-center">
              {risks.map(r => (
                <span key={r} className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-red-500/10 border border-red-500/20 text-red-400">
                  <AlertTriangle className="w-3 h-3"/>{r}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* KPI Row */}
        <div className={`grid grid-cols-2 ${TRACK_CP ? "sm:grid-cols-5" : TRACK_LOOT ? "sm:grid-cols-4" : "sm:grid-cols-2"} gap-3 mt-5`}>
          <div className="bg-(--g-09090b) rounded-lg p-3 flex items-center gap-3">
            <ScoreGauge score={score} text={TRACK_CP ? undefined : rate4w.pct == null ? "—" : `${score}%`}/>
            {TRACK_CP
              ? <div><p className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Score")}</p><p className="text-xs text-(--g-52525b)">/100</p></div>
              : <div title={tr("Share of the clan's events (boss kills and activities) you were checked in on, over the last 4 weeks.")}>
                  <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Attendance")}</p>
                  <p className="text-xs text-(--g-52525b)">{rate4w.events > 0 ? tr("{attended} of {events} · 4 weeks", { attended: rate4w.attended, events: rate4w.events }) : tr("no clan events in 4 weeks")}</p>
                </div>}
          </div>
          {TRACK_CP && (
          <div className="bg-(--g-09090b) rounded-lg p-3">
            <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Combat Power")}</p>
            <p className="text-lg font-bold text-(--g-fafafa) mt-0.5">{fmtCp(profile.current_cp)}</p>
            {(() => {
              const growth = profile.cp_growth_30d ?? 0;
              const prevCp = profile.current_cp != null && growth > 0 ? profile.current_cp - growth : 0;
              const pct = prevCp > 0 ? ((growth / prevCp) * 100) : 0;
              return (
                <p className={`text-[11px] font-medium mt-0.5 ${growth > 0 ? "text-green-400" : growth < 0 ? "text-red-400" : "text-(--g-52525b)"}`}>
                  {growth > 0 ? "+" : ""}{growth.toLocaleString()}
                  {pct > 0 && pct < 500 && <span className="ml-1 opacity-60">{pct.toFixed(1)}%</span>}
                  <span className="text-(--g-52525b) font-normal ml-0.5">{tr("30d")}</span>
                </p>
              );
            })()}
          </div>
          )}
          <div className="bg-(--g-09090b) rounded-lg p-3 col-span-2 sm:col-span-1">
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Events")}</p>
              <div className="flex gap-0.5">
                {(["weekly", "monthly", "all"] as const).map(r => (
                  <button key={r} onClick={() => setEventsRange(r)}
                    className={`text-[11px] px-1.5 py-0.5 rounded transition ${eventsRange === r ? "bg-(--g-27272a) text-(--g-fafafa)" : "text-(--g-52525b) hover:text-(--g-a1a1aa)"}`}>
                    {r === "weekly" ? tr("Week") : r === "monthly" ? tr("Month") : tr("All")}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-lg font-bold text-(--g-fafafa)">
              {eventsDisplay}<span className="text-(--g-52525b) text-sm font-normal">/{eventsRange === "weekly" ? totalEventsWeek : eventsRange === "monthly" ? totalEventsMonth : totalEventsSinceJoined}</span>
            </p>
            <p className="text-[11px] text-(--g-52525b)">
              {(() => {
                if (!profile) return "";
                const start = eventsRange === "weekly" ? weekStart : eventsRange === "monthly" ? monthStart : new Date(0);
                const hunts = (profile.attendance_history || []).filter((a: any) => new Date(a.created_at).getTime() >= start.getTime()).length;
                const acts = (profile.activity_attendance || []).filter((a: any) => new Date(a.created_at).getTime() >= start.getTime()).length;
                const parts: string[] = [];
                if (hunts > 0) parts.push(tr("bosses: {hunts}", { hunts }));
                if (acts > 0) parts.push(tr("activities: {acts}", { acts }));
                const label = eventsRange === "weekly" ? tr("This Week · {fmtShortDate}–today", { fmtShortDate: fmtShortDate(weekStart) }) : eventsRange === "monthly" ? tr("This Month · {fmtShortDate}–today", { fmtShortDate: fmtShortDate(monthStart) }) : tr("All Time");
                const detail = parts.length > 0 ? parts.join(" · ") + " · " : "";
                return `${label}${detail ? " · " + detail : ""}`;
              })()}
              {displayAbsences > 0 && <span className="ml-1.5 text-red-400">{trj("−{displayAbsences} missed", { displayAbsences })}</span>}
            </p>
          </div>
          {TRACK_LOOT && (
          <div
            className="bg-(--g-09090b) rounded-lg p-3 col-span-2 sm:col-span-1 overflow-hidden cursor-pointer hover:bg-(--g-0f0f12) transition"
            onClick={() => document.getElementById("loot-history")?.scrollIntoView({ behavior: "smooth", block: "start" })}
          >
            <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Items Received")}</p>
            <p className="text-2xl font-bold text-(--g-fafafa) mt-0.5">{(profile.loot_history || []).length}</p>
            <div className="flex items-end gap-1.5 mt-2" style={{ height: 40 }}>
              {[
                { label: tr("2w"), count: loot14d },
                { label: tr("3mo"), count: loot3mo },
                { label: tr("6mo"), count: loot6mo },
                { label: tr("1y"), count: loot1yr },
                { label: tr("2y"), count: loot2yr },
              ].map(b => {
                const max = Math.max(loot2yr, 1);
                const barH = Math.max(3, Math.min(24, Math.round((b.count / max) * 12)));
                return (
                  <div key={b.label} className="flex-1 flex flex-col items-center gap-0.5" title={tr("{label}: {count} items", { label: b.label, count: b.count })}>
                    <span className="text-[11px] text-(--g-a1a1aa) font-medium tabular-nums">{b.count}</span>
                    <div className="w-full bg-[#a78bfa]/50 rounded-t" style={{ height: barH }} />
                    <span className="text-[11px] text-(--g-52525b)">{b.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
          )}
        </div>

        {/* CP Trend Sparkline */}
        {TRACK_CP && cpSparkData.length > 0 && (() => {
          const lastCp = cpSparkData[cpSparkData.length - 1].cp;
          return (
          <div className="mt-3 bg-(--g-09090b) rounded-lg p-2.5 sm:p-3">
            <div className="flex items-center gap-1.5 sm:gap-2 mb-1 flex-wrap">
              {cpTrend === "up" ? <TrendingUp className="w-3.5 h-3.5 text-green-400 shrink-0"/> : cpTrend === "down" ? <TrendingUp className="w-3.5 h-3.5 text-red-400 rotate-180 shrink-0"/> : <TrendingUp className="w-3.5 h-3.5 text-(--g-a1a1aa) shrink-0"/>}
              <span className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("CP Trend")}</span>
              <span className="hidden sm:inline text-[11px] text-(--g-52525b)">{trj("(last {length})", { length: cpSparkData.length })}</span>
              <span className="flex-1 hidden sm:block"/>
              <span className="text-xs sm:text-sm font-bold font-mono" style={{ color: cpTrendColor }}>{fmtCp(lastCp)}</span>
              {cpPctChange != null && (
                <span className={`text-xs sm:text-sm font-bold font-mono ${cpPctChange > 0 ? "text-green-400" : cpPctChange < 0 ? "text-red-400" : "text-(--g-a1a1aa)"}`}>
                  {cpPctChange > 0 ? "+" : ""}{cpPctChange.toFixed(1)}%
                </span>
              )}
            </div>
            <div style={{ height: isMobile ? 80 : 100, minHeight: 80, minWidth: 200 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={cpSparkData} margin={{ top: isMobile ? 6 : 28, right: isMobile ? 4 : 16, left: 0, bottom: 0 }}>
                  <XAxis dataKey="date" tick={{ fontSize: isMobile ? 7 : 8, fill: "#52525b" }} axisLine={false} tickLine={false} interval={Math.max(0, Math.floor(cpSparkData.length / (isMobile ? 4 : 6)) - 1)} />
                  <YAxis domain={["dataMin - 1000", "dataMax + 1000"]} tick={{ fontSize: isMobile ? 7 : 8, fill: "#52525b" }} axisLine={false} tickLine={false} width={isMobile ? 48 : 60}
                    tickFormatter={(v: number) => isMobile && v >= 10000 ? `${Math.round(v / 1000)}k` : v.toLocaleString()} />
                  <Tooltip
                    contentStyle={{ background: "#18181b", border: "1px solid #27272a", borderRadius: 6, fontSize: 11, padding: "4px 8px" }}
                    labelStyle={{ color: "#52525b" }}
                    formatter={(v: any) => [Number(v).toLocaleString(), "CP"]}
                    labelFormatter={(label: any) => label ?? ""}
                  />
                  <Line type="monotone" dataKey="cp" stroke={cpTrendColor} strokeWidth={1.5} dot={{ r: isMobile ? 3 : 4, fill: "#18181b", stroke: cpTrendColor, strokeWidth: 2 }}
                    label={!isMobile ? ({ x, y, value, index }: any) => {
                      const entry = cpSparkData[index];
                      const pctColor = entry?.change?.startsWith("+") ? "#22c55e" : entry?.change?.startsWith("-") ? "#ef4444" : "#a1a1aa";
                      const isLast = index === cpSparkData.length - 1;
                      const anchor = isLast ? "end" : "middle";
                      return (
                        <g>
                          <text x={x} y={y - 18} textAnchor={anchor} fill={cpTrendColor} fontSize={10} fontWeight={700} fontFamily="monospace">
                            {Number(value).toLocaleString()}
                          </text>
                          {entry?.change && (
                            <text x={x} y={y - 7} textAnchor={anchor} fill={pctColor} fontSize={9} fontWeight={600} fontFamily="monospace">
                              {entry.change}
                            </text>
                          )}
                        </g>
                      );
                    } : undefined}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
          );
        })()}
      </div>

      {/* ── Equipment ── */}
      {gearSlotDefs.length > 0 && (
        <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4 sm:p-5">
          <div className="flex items-center gap-2 mb-3">
            <Package className="w-4 h-4 text-amber-400 shrink-0" />
            <h2 className="text-xs font-semibold text-(--g-a1a1aa) uppercase tracking-wider">{tr("Equipment")}</h2>
            <span className="text-[11px] text-(--g-52525b) ml-auto">{trj("{length}/{length2} slots equipped", { length: gearSlotDefs.filter((s: any) => gearMap[s.name]?.catalog_item_id).length, length2: gearSlotDefs.length })}</span>
          </div>
          <div className="flex flex-wrap gap-1 justify-center">
            {gearSlotDefs.map((slot: any) => {
              const gear = gearMap[slot.name];
              const item = gear?.catalog_item_id ? gearItemMap[gear.catalog_item_id] : null;
              const rarity = item?.rarity?.toLowerCase() || "";
              const rc: string = ({"legendary":"#f59e0b","epic":"#a855f7","rare":"#3b82f6","uncommon":"#22c55e","common":"#a1a1aa","mythic":"#ef4444"} as any)[rarity] || "#3f3f46";
              const enh = gear?.enhancement_level || 0;
              return (
                <GearSlot key={slot.name} slotName={slot.name} item={item} enh={enh} rc={rc} />
              );
            })}
          </div>
        </div>
      )}

      {/* ── Daily Activity ── */}
      <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4 sm:p-5">
        <div className="flex items-center gap-2 mb-3 flex-wrap">
          <Activity className="w-4 h-4 text-blue-400"/>
          <h2 className="text-xs font-semibold text-(--g-a1a1aa) uppercase tracking-wider">{tr("Activity")}</h2>
          <div className="flex gap-0.5 ml-auto">
            {activityRanges.map(r => (
              <button
                key={r.days}
                onClick={() => setActivityDays(r.days)}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition ${activityDays === r.days ? "bg-(--g-27272a) text-(--g-fafafa)" : "text-(--g-52525b) hover:text-(--g-a1a1aa)"}`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
        {dailyActivity.length > 0 ? (
          <div style={{ height: 200, minHeight: 200, minWidth: 200 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={dailyActivity} margin={{ top: 20, right: 40, left: 40, bottom: 0 }}>
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#52525b" }} axisLine={false} tickLine={false} interval={Math.max(0, Math.floor(dailyActivity.length / 8) - 1)}/>
                <Tooltip
                  contentStyle={{ background: "#18181b", border: "1px solid #27272a", borderRadius: 8, fontSize: 12 }}
                  labelStyle={{ color: "#a1a1aa" }}
                />
                <Legend
                  wrapperStyle={{ fontSize: 10, color: "#71717a" }}
                  iconType="line"
                  iconSize={10}
                  formatter={(v: string) => <span className="text-(--g-a1a1aa)">{v}</span>}
                />
                <Line type="monotone" dataKey="hunts" stroke="#3b82f6" strokeWidth={2} dot={{ r: 3, fill: "#18181b", stroke: "#3b82f6", strokeWidth: 2 }} name={tr("Bosses")}
                  label={({ x, y, value }: any) => value > 0 ? <text x={x} y={y - 8} textAnchor="middle" fontSize={9} fill="#60a5fa">{value}</text> : null}
                />
                <Line type="monotone" dataKey="activities" stroke="#a855f7" strokeWidth={2} dot={{ r: 3, fill: "#18181b", stroke: "#a855f7", strokeWidth: 2 }} name={tr("Activities")}
                  label={({ x, y, value }: any) => value > 0 ? <text x={x} y={y - 8} textAnchor="middle" fontSize={9} fill="#c084fc">{value}</text> : null}
                />
                {TRACK_LOOT && <Line type="monotone" dataKey="loot" stroke="#f59e0b" strokeWidth={2} dot={{ r: 3, fill: "#18181b", stroke: "#f59e0b", strokeWidth: 2 }} name={tr("Loot")}
                  label={({ x, y, value }: any) => value > 0 ? <text x={x} y={y - 8} textAnchor="middle" fontSize={9} fill="#fbbf24">{value}</text> : null}
                />}
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-sm text-(--g-52525b) py-4 text-center">{tr("No activity data yet")}</p>
        )}
      </div>

      {/* ── Timeline + Loot (side by side on large screens) ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Timeline */}
        <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-(--g-27272a) flex items-center gap-2 flex-wrap">
            <Clock className="w-4 h-4 text-(--g-a1a1aa)"/>
            <h2 className="text-xs font-semibold text-(--g-a1a1aa) uppercase tracking-wider">{tr("Activity Timeline")}</h2>
            <div className="flex gap-1 ml-auto">
              {(TRACK_CP ? ["all","cp","attendance","note"] : ["all","attendance","note"]).map(f => (
                <button key={f} onClick={() => setTimelineFilter(f)}
                  className={`px-2 py-1 rounded text-[11px] font-medium capitalize transition ${timelineFilter === f ? "bg-(--g-27272a) text-(--g-fafafa)" : "text-(--g-52525b) hover:text-(--g-a1a1aa)"}`}>
                  {f === "all" ? tr("All") : f === "attendance" ? tr("Attendance") : f === "note" ? tr("Notes") : f === "cp" ? "CP" : f}
                </button>
              ))}
            </div>
          </div>
          <div className="p-3 sm:p-4 max-h-96 overflow-y-auto">
            {filteredTimeline.length === 0 ? (
              <p className="text-sm text-(--g-52525b) text-center py-8">{tr("No activity yet")}</p>
            ) : (
              <div className="space-y-1">
                {filteredTimeline.slice(0, timelineVisible).map((entry, i) => {
                  const cfg = typeConfig[entry.type];
                  return (
                    <div key={i} className="flex items-start gap-3 px-3 py-2 rounded-lg hover:bg-(--g-09090b)/50 transition group">
                      <div className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${cfg.dot}`}/>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[11px] font-medium text-(--g-71717a) uppercase">{cfg.label}</span>
                          <span className="text-[11px] text-(--g-52525b)">{fmtDateTime(entry.date)}</span>
                        </div>
                        {entry.type === "cp" && (() => {
                          const change = cpChronoChange.get(entry.data.id) ?? null;
                          return (
                          <>
                            <p className="text-sm text-(--g-fafafa) mt-0.5">{trj("CP: {fmtCp}", { fmtCp: fmtCp(entry.data.new_cp) })}{change != null && (
                                <span className={`ml-1.5 text-xs ${change > 0 ? "text-green-400" : change < 0 ? "text-red-400" : "text-(--g-a1a1aa)"}`}>
                                  {change > 0 ? "+" : ""}{change.toLocaleString()}
                                </span>
                              )}
                              <span className={`ml-2 text-[11px] px-1.5 py-0.5 rounded ${entry.data.status === "approved" ? "bg-green-500/10 text-green-400" : entry.data.status === "rejected" ? "bg-red-500/10 text-red-400" : "bg-yellow-500/10 text-yellow-400"}`}>
                                {entry.data.status}
                              </span>
                            </p>
                            {entry.data.screenshot_url && (
                              <img src={entry.data.screenshot_url} alt={tr("Screenshot")}
                                onClick={() => setFullScreenImage(entry.data.screenshot_url)}
                                className="mt-1.5 rounded-md max-h-24 object-contain bg-(--g-09090b) border border-(--g-27272a) cursor-pointer hover:border-(--g-52525b) transition"
                              />
                            )}
                          </>
                        );
                        })()}
                        {entry.type === "attendance" && (() => {
                          // Support both RPC flat format (boss_name, activity_name) and nested Supabase format
                          const isHunt = !!(entry.data.death_time || entry.data.death_records);
                          const bossName = entry.data.boss_name || entry.data.death_records?.bosses?.name;
                          const bossImage = entry.data.boss_image_url || entry.data.death_records?.bosses?.image_url;
                          const actName = entry.data.activity_name || entry.data.activity_instances?.activities?.name;
                          const actImage = entry.data.activity_image_url || entry.data.activity_instances?.activities?.image_url;
                          return (
                          <div className="flex items-center gap-2 mt-0.5">
                            {isHunt ? (
                              <BossImage bossName={bossName || "Boss"} imageUrl={bossImage} size="sm" className="shrink-0"/>
                            ) : (
                              <img
                                src={actImage || "/activities/default.png"}
                                alt=""
                                className="w-8 h-8 rounded object-cover shrink-0 bg-(--g-09090b) border border-(--g-27272a)"
                                onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
                              />
                            )}
                            <p className="text-sm text-(--g-d4d4d8)">
                              {bossName || actName || tr("Event")}
                              {" — "}{entry.data.present === false ? <span className="text-red-400">{tr("Absent ✗")}</span> : <span className="text-green-400">{tr("Attended ✓")}</span>}
                            </p>
                          </div>
                          );
                        })()}
                        {entry.type === "note" && (
                          <p className="text-sm text-(--g-d4d4d8) mt-0.5">{entry.data.note}</p>
                        )}
                      </div>
                    </div>
                  );
                })}
                {filteredTimeline.length > timelineVisible && (
                  <button
                    onClick={() => setTimelineVisible(v => Math.min(v + 20, filteredTimeline.length))}
                    className="w-full py-2 mt-2 text-xs text-(--g-a1a1aa) hover:text-(--g-fafafa) bg-(--g-09090b) border border-(--g-27272a) rounded-lg hover:border-(--g-52525b) transition"
                  >{trj("Load More ({timelineVisible}/{length})", { timelineVisible, length: filteredTimeline.length })}</button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Loot History (or Performance Score if empty, and always on a self-hosted site) */}
        {!TRACK_LOOT || (profile.loot_history || []).length === 0 ? (
          <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4 sm:p-5">
            <div className="flex items-center gap-2 mb-3">
              <TrendingUp className="w-4 h-4 text-purple-400"/>
              <h2 className="text-xs font-semibold text-(--g-a1a1aa) uppercase tracking-wider">{TRACK_CP ? tr("Performance Score") : tr("Attendance by week")}</h2>
              <span className="text-[11px] text-(--g-52525b) ml-auto">{trj("{length} weeks", { length: weeklyPerf.length })}</span>
            </div>
            {weeklyPerf.length > 1 ? (
              <div style={{ height: 180, minHeight: 180, minWidth: 200 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={weeklyPerf} margin={{ top: 24, right: 36, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="perfGrad2" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#a855f7" stopOpacity={0.3}/>
                        <stop offset="100%" stopColor="#a855f7" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <XAxis dataKey="label" tick={{ fontSize: 9, fill: "#52525b" }} axisLine={false} tickLine={false} interval={0}/>
                    <Tooltip
                      contentStyle={{ background: "#18181b", border: "1px solid #27272a", borderRadius: 8, fontSize: 12 }}
                      labelStyle={{ color: "#a1a1aa" }}
                      formatter={(v: any, _n: any, item: any) => TRACK_CP ? [`${v}/100`, "Score"] : [`${v}% (${item?.payload?.attended ?? 0}/${item?.payload?.events ?? 0})`, tr("Attendance")]}
                    />
                    <Area type="monotone" dataKey="score" stroke="#a855f7" strokeWidth={2.5} fill="url(#perfGrad2)" dot={{ r: 5, fill: "#18181b", stroke: "#a855f7", strokeWidth: 2 }}
                      label={{ position: "top", fontSize: 10, fontWeight: "bold", fill: "#c084fc", formatter: (v: any) => TRACK_CP ? (v > 0 ? v : "") : `${v}%` }}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="text-sm text-(--g-52525b) py-4 text-center">{TRACK_CP ? tr("Collecting data for performance tracking") : tr("The chart appears once the clan has had events in two different weeks.")}</p>
            )}
            <p className="text-[11px] text-(--g-52525b) mt-2 leading-relaxed border-t border-(--g-27272a) pt-2">
              <span className="text-(--g-a1a1aa) font-medium">{tr("How it works:")}</span>{" "}{TRACK_CP ? <>{tr("Your score is based on")}{" "}<span className="text-blue-400">{tr("attendance (40%)")}</span>, <span className="text-purple-400">{tr("CP growth (40%)")}</span>{tr(", and")}{" "}<span className="text-amber-400">{tr("activity (20%)")}</span>{" "}{tr("each week. Score increases as you attend more events, grow your combat power, and stay active.")}</> : <>{tr("attendance is")}{" "}<span className="text-blue-400">{tr("the share of the clan's events")}</span>{" "}{tr("(boss kills and activities) you were checked in on. For example, 3 of 4 events in a week is 75%. The gauge at the top covers the last 4 weeks. Loot goes to the whole clan and does not count.")}</>}</p>
            {accountSummary && accountSummary.length > 0 && (
              <div className="border-t border-(--g-27272a) pt-2 mt-2 space-y-1">
                {accountSummary.map((line, i) => (
                  <p key={i} className={`text-sm flex items-start gap-1.5 ${line.colorClass}`}>
                    <span className="mt-0.5 w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: "currentColor" }} />
                    {line.text}
                  </p>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl overflow-hidden">
            <div id="loot-history" className="px-4 py-3 border-b border-(--g-27272a) flex items-center gap-2">
              <Package className="w-4 h-4 text-amber-400"/>
              <h2 className="text-xs font-semibold text-(--g-a1a1aa) uppercase tracking-wider">{tr("Loot History")}</h2>
              <span className="text-[11px] text-(--g-52525b) ml-auto">{trj("{length} items", { length: (profile.loot_history || []).length })}</span>
            </div>
            <div className="p-3 sm:p-4 max-h-96 overflow-y-auto">
              <div className="space-y-1">
              {(profile.loot_history || []).map((loot: any, i: number) => {
                const itemImage = loot.item_image_url || loot.items?.image_url;
                const rarity = (loot.item_rarity || loot.items?.rarity || "").toLowerCase();
                const rc = rarity ? RARITY_COLORS[rarity as ItemRarity] : "#a1a1aa";
                return (
                <div key={i} className="flex items-center gap-3 px-2 py-1.5 rounded-lg hover:bg-(--g-09090b)/50 transition">
                  {itemImage ? (
                    <div className="w-8 h-8 rounded shrink-0 flex items-center justify-center border" style={{ backgroundColor: rc + "25", borderColor: rc + "40" }}>
                      <img src={itemImage} alt="" className="w-6 h-6 rounded object-cover" />
                    </div>
                  ) : (
                    <div className="w-8 h-8 rounded shrink-0 flex items-center justify-center border" style={{ backgroundColor: rc + "25", borderColor: rc + "40" }}>
                      <Gift className="w-4 h-4" style={{ color: rc }} />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm truncate" style={{ color: rc }}>{loot.item_name || loot.items?.name || tr("Unknown Item")}</p>
                    <p className="text-[11px] text-(--g-52525b)">{timeAgo(loot.distributed_at)}{loot.reason ? ` · ${loot.reason}` : ""}</p>
                  </div>
                  <span className="text-[11px] font-mono text-(--g-a1a1aa)">×{loot.quantity}</span>
                </div>
                );
              })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── Performance Score (only when Loot History has items) ── */}
      {TRACK_LOOT && (profile.loot_history || []).length > 0 && (
      <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4 sm:p-5">
        <div className="flex items-center gap-2 mb-3">
          <TrendingUp className="w-4 h-4 text-purple-400"/>
          <h2 className="text-xs font-semibold text-(--g-a1a1aa) uppercase tracking-wider">{TRACK_CP ? tr("Performance Score") : tr("Attendance by week")}</h2>
          <span className="text-[11px] text-(--g-52525b) ml-auto">{trj("{length} weeks", { length: weeklyPerf.length })}</span>
        </div>
        {weeklyPerf.length > 1 ? (
          <div style={{ height: 180, minHeight: 180, minWidth: 200 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={weeklyPerf} margin={{ top: 24, right: 36, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="perfGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#a855f7" stopOpacity={0.3}/>
                    <stop offset="100%" stopColor="#a855f7" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <XAxis dataKey="label" tick={{ fontSize: 9, fill: "#52525b" }} axisLine={false} tickLine={false} interval={1}/>
                <Tooltip
                  contentStyle={{ background: "#18181b", border: "1px solid #27272a", borderRadius: 8, fontSize: 12 }}
                  labelStyle={{ color: "#a1a1aa" }}
                  formatter={(v: any, _n: any, item: any) => TRACK_CP ? [`${v}/100`, "Score"] : [`${v}% (${item?.payload?.attended ?? 0}/${item?.payload?.events ?? 0})`, tr("Attendance")]}
                />
                <Area type="monotone" dataKey="score" stroke="#a855f7" strokeWidth={2.5} fill="url(#perfGrad)" dot={{ r: 5, fill: "#18181b", stroke: "#a855f7", strokeWidth: 2 }}
                  label={{ position: "top", fontSize: 10, fontWeight: "bold", fill: "#c084fc", formatter: (v: any) => TRACK_CP ? (v > 0 ? v : "") : `${v}%` }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-sm text-(--g-52525b) py-4 text-center">{TRACK_CP ? tr("Collecting data for performance tracking") : tr("The chart appears once the clan has had events in two different weeks.")}</p>
        )}
        <p className="text-[11px] text-(--g-52525b) mt-2 leading-relaxed border-t border-(--g-27272a) pt-2">
          <span className="text-(--g-a1a1aa) font-medium">{tr("How it works:")}</span>{" "}{TRACK_CP ? <>{tr("Your score is based on")}{" "}<span className="text-blue-400">{tr("attendance (40%)")}</span>, <span className="text-purple-400">{tr("CP growth (40%)")}</span>{tr(", and")}{" "}<span className="text-amber-400">{tr("activity (20%)")}</span>{" "}{tr("each week. Score increases as you attend more events, grow your combat power, and stay active.")}</> : <>{tr("attendance is")}{" "}<span className="text-blue-400">{tr("the share of the clan's events")}</span>{" "}{tr("(boss kills and activities) you were checked in on. For example, 3 of 4 events in a week is 75%. The gauge at the top covers the last 4 weeks. Loot goes to the whole clan and does not count.")}</>}</p>
        {accountSummary && accountSummary.length > 0 && (
          <div className="border-t border-(--g-27272a) pt-2 mt-2 space-y-1">
            {accountSummary.map((line, i) => (
              <p key={i} className={`text-sm flex items-start gap-1.5 ${line.colorClass}`}>
                <span className="mt-0.5 w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: "currentColor" }} />
                {line.text}
              </p>
            ))}
          </div>
        )}
      </div>
      )}

      {/* ── Notes ── */}
      {isStaff && !isViewer && (
      <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4 sm:p-5">
          <div className="flex items-center gap-2 mb-3">
            <ScrollText className="w-4 h-4 text-purple-400"/>
            <h2 className="text-xs font-semibold text-(--g-a1a1aa) uppercase tracking-wider">{tr("Notes")}</h2>
          </div>
          <div className="flex gap-2 mb-3">
            <input value={newNote} onChange={(e) => setNewNote(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handleAddNote()}
              placeholder={tr("Add a note...")} className="flex-1 px-3 py-1.5 bg-(--g-09090b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b)"/>
            <button onClick={handleAddNote} disabled={!newNote.trim() || addingNote}
              className="px-3 py-1.5 bg-(--g-27272a) text-(--g-fafafa) rounded-lg text-sm hover:bg-(--g-3f3f46) transition disabled:opacity-50"><Plus className="w-4 h-4"/></button>
          </div>
          {profile.notes.length === 0 ? (
            <p className="text-sm text-(--g-52525b) py-4 text-center">{tr("No notes yet")}</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {profile.notes.map((note: any) => (
                <div key={note.id} className="bg-(--g-09090b) rounded-lg p-3 group">
                  <p className="text-sm text-(--g-d4d4d8)">{note.note}</p>
                  <div className="flex items-center justify-between mt-1.5">
                    <span className="text-[11px] text-(--g-52525b)">{timeAgo(note.created_at)}</span>
                    <button onClick={() => deleteNoteMutation.mutate(note.id)}
                      className="opacity-0 group-hover:opacity-100 text-(--g-52525b) hover:text-red-400 transition"><Trash2 className="w-3 h-3"/></button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* CP Update Detail Modal */}
      {selectedUpdate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setSelectedUpdate(null)}>
          <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-5 w-full max-w-sm mx-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 mb-4">
              <div className={`w-3 h-3 rounded-full ${selectedUpdate.status === "approved" ? "bg-green-500" : selectedUpdate.status === "rejected" ? "bg-red-500" : "bg-yellow-500"}`}/>
              <span className="text-sm font-semibold capitalize text-(--g-fafafa)">{selectedUpdate.status}</span>
            </div>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-(--g-71717a)">{tr("CP")}</span><span className="text-(--g-fafafa) font-mono">{fmtCp(selectedUpdate.new_cp)}</span></div>
              {selectedUpdate.old_cp != null && (
                <div className="flex justify-between"><span className="text-(--g-71717a)">{tr("Previous")}</span><span className="text-(--g-fafafa) font-mono">{fmtCp(selectedUpdate.old_cp)}</span></div>
              )}
              <div className="flex justify-between"><span className="text-(--g-71717a)">{tr("Submitted")}</span><span className="text-(--g-fafafa)">{fmtDate(selectedUpdate.submitted_at)}</span></div>
              {selectedUpdate.discord_username && (
                <div className="flex justify-between"><span className="text-(--g-71717a)">{tr("By")}</span><span className="text-(--g-fafafa)">{selectedUpdate.discord_username}</span></div>
              )}
            </div>
            {selectedUpdate.screenshot_url && (
              <img src={selectedUpdate.screenshot_url} alt={tr("Screenshot proof")}
                onClick={() => setFullScreenImage(selectedUpdate.screenshot_url!)}
                className="mt-3 rounded-lg w-full max-h-48 object-contain bg-(--g-09090b) cursor-pointer hover:opacity-90 transition"
              />
            )}
            <button onClick={() => setSelectedUpdate(null)} className="w-full mt-4 py-2 bg-(--g-27272a) text-(--g-fafafa) rounded-lg text-sm hover:bg-(--g-3f3f46) transition">{tr("Close")}</button>
          </div>
        </div>
      )}

      {/* Full-Screen Image Lightbox */}
      {fullScreenImage && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90 backdrop-blur-sm cursor-pointer"
          onClick={() => setFullScreenImage(null)}>
          <button
            onClick={() => setFullScreenImage(null)}
            className="absolute top-4 right-4 p-2 rounded-lg bg-(--g-18181b)/80 text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition z-10"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={fullScreenImage}
            alt={tr("Screenshot full view")}
            className="max-w-[95vw] max-h-[95vh] object-contain rounded-lg"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {editCharacter && serverId && (
        <CharacterModal serverId={serverId} own={!!user && (profile as any).user_id === user.id}
          member={{ id: profile.id, name: profile.name, class: profile.class ?? null, level: (profile as any).level ?? null, subclasses: (profile as any).subclasses ?? [] }}
          onClose={() => setEditCharacter(false)}
          onSaved={() => { queryClient.invalidateQueries({ queryKey: ["memberProfile", memberId] }); queryClient.invalidateQueries({ queryKey: ["myMember"] }); }} />
      )}
    </div>
  );
}
