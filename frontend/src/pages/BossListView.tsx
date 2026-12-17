import { useState, useCallback, useMemo, useEffect, useRef, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { SELF_HOSTED } from "@/shared/config/selfHosted";
import { useQueryClient } from "@tanstack/react-query";
import { useBossSpawns } from "@/features/boss/model/useBossSpawns";
import { useDeathRecords } from "@/features/death/model/useDeathRecords";
import { useActivities } from "@/features/activity/model/useActivities";
import { useAuth } from "@/entities/session/AuthContext";
import { useServer } from "@/entities/server/ServerContext";
import { useHasPermission } from "@/entities/server/ServerContext";
import {
  insertDeathRecord,
  addAttendance,
  getCurrentServerId,
  notifyDiscord,
  announceSpawns,
  supabase,
  fetchBossGuilds,
  fetchActivityGuilds,
  fetchGuilds,
  setBossSpawnTime,
  adjustBossRotation,
  toggleViewerCanEdit,
  toggleViewerCanMarkDied,
  setBossRotation,
  setDeathDisplayGuild,
  subscribeToServerSettings,
  cleanupChannel,
} from "@/entities";
import { finishActivity, recordActivityEnd, deleteActivity } from "@/entities";
import { writeAuditEntry, AuditAction } from "@/entities/audit/audit";
import { useRecordDeath } from "@/features/death/model/useRecordDeath";
import { calculateActivityInfo, toUtcTime } from "@/shared/lib/activityCalculator";
import { BossCard } from "@/features/boss/ui/BossCard";
import { DeathRecordModal } from "@/features/death/ui/DeathRecordModal";
import { CheckinCodeModal, type CheckinTarget } from "@/features/checkin/ui/CheckinCodeModal";
import type { CheckinSettings } from "@/features/checkin/ui/CheckinSettingsFields";
import { PlayerCheckinModal } from "@/features/checkin/ui/PlayerCheckin";
import { useOpenCheckins } from "@/features/checkin/model/useOpenCheckins";
import type { OpenCheckin } from "@/entities";
import { FilterBar } from "@/widgets/FilterBar";
import { UpcomingStrip } from "@/widgets/UpcomingStrip";
import { UpcomingActivitiesStrip } from "@/features/activity/ui/UpcomingActivitiesStrip";
import OnboardingChecklist from "@/features/onboarding/ui/OnboardingChecklist";
import { SavingOverlay } from "@/shared/ui/SavingOverlay";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { AddBossModal } from "@/features/boss/ui/AddBossModal";
import { AddActivityModal } from "@/features/activity/ui/AddActivityModal";
import { emitSpawnAlert } from "@/features/boss/model/useSpawnAlerts";
import { guildColor } from "@/shared/config/constants";
import { getOwnerGuildName, getRotationInfo } from "@/shared/lib/rotation";
import { Skull, Loader2, X, CheckCircle, AlertTriangle, CheckSquare, Megaphone, Volume2, VolumeX, Eye, Copy, Settings, Search, Plus } from "lucide-react";
import type { BossWithSpawn, BossGuild, Guild, DeathRecord, SpawnStatus, Activity, ActivityInstance, ActivityGuild } from "@/shared/types";

import { tr, trj, LOCALE } from "@/shared/i18n";
const sentAlerts = new Set<string>();

// ── Lazy Card Wrapper ──
// The days sit side by side on wide screens: each day takes as many columns of the page's grid as it
// has cards (a full row at most), and the next day goes on in the same row while it still fits, so a
// week of one-boss days is not a long column down the left edge.
const DAY_SPAN = ["col-span-1", "col-span-1", "col-span-1 sm:col-span-2", "col-span-1 sm:col-span-2 lg:col-span-3", "col-span-full"];
const daySpan = (cards: number) => DAY_SPAN[Math.min(Math.max(cards, 1), 4)];

function LazyCard({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) { setVisible(true); obs.disconnect(); } },
      { rootMargin: "400px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  return (
    <div ref={ref} className="min-h-[80px] h-full">
      {visible ? children : <div className="animate-pulse bg-(--g-18181b) rounded-xl h-24" />}
    </div>
  );
}

export function BossListView() {
  const navigate = useNavigate();
  const { user, userRole, isViewer, viewerCanEdit: ctxViewerCanEdit, viewerCanMarkDied: ctxViewerCanMarkDied, viewerDiscordWebhookUrl: ctxDiscordWebhookUrl } = useAuth();
  const { currentServer } = useServer();
  const hasAddPermission = useHasPermission("can_manage_server_content");
  const canAddBoss = (currentServer?.role === "owner" || hasAddPermission) && !currentServer?.isExpired;
  // Same right as deleting it in Server Settings → Activities
  const canDeleteActivity = (currentServer?.role === "owner" || userRole === "admin" || hasAddPermission) && !isViewer && !currentServer?.isExpired;
  const isStaff = currentServer?.role === "owner" || currentServer?.role === "moderator";
  const queryClient = useQueryClient();

  const [searchText, setSearchText] = useState("");
  const [filterType, setFilterType] = useState("all");
  const [filterGuild, setFilterGuild] = useState("all");
  const [isMuted, setIsMuted] = useState(() => localStorage.getItem("raidscout-alert-muted") === "true");
  const [filterWindow, setFilterWindow] = useState<number | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // Multi-select state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [multiMode, setMultiMode] = useState(false);
  const [showAddBoss, setShowAddBoss] = useState(false);
  const [showAddActivity, setShowAddActivity] = useState(false);
  // The activity an officer asked to delete from its card; the dialog at the bottom confirms it
  const [deleteActivityTarget, setDeleteActivityTarget] = useState<Activity | null>(null);
  const [deletingActivity, setDeletingActivity] = useState(false);

  // Track which boss just got killed for exit animation
  const [justKilledId, setJustKilledId] = useState<string | null>(null);

  // Announce bosses in 24h state
  const [showAnnounceConfirm, setShowAnnounceConfirm] = useState(false);
  const [announceLoading, setAnnounceLoading] = useState(false);

  // Guild data for boss ownership badges
  const [guilds, setGuilds] = useState<Guild[]>([]);
  const [bossGuilds, setBossGuilds] = useState<BossGuild[]>([]);
  const [activityGuilds, setActivityGuilds] = useState<ActivityGuild[]>([]);
  const [guildsLoading, setGuildsLoading] = useState(true);
  const [hasWebhook, setHasWebhook] = useState(false);
  const [viewerCanEdit, setViewerCanEdit] = useState(false);
  const [viewerCanMarkDied, setViewerCanMarkDied] = useState(false);
  const [viewerKey, setViewerKey] = useState("");

  useEffect(() => {
    const sid = currentServer?.id;
    if (!sid) return;
    setGuildsLoading(true);
    Promise.all([fetchGuilds(sid), fetchBossGuilds(sid), fetchActivityGuilds(sid)])
      .then(([g, bg, ag]) => { setGuilds(g); setBossGuilds(bg); setActivityGuilds(ag ?? []); })
      .catch(() => { setGuilds([]); setBossGuilds([]); setActivityGuilds([]); })
      .finally(() => setGuildsLoading(false));

    if (isViewer) {
      // Viewers get settings from AuthContext (fetched via get_server_by_viewer_key RPC)
      setHasWebhook(!SELF_HOSTED && !!ctxDiscordWebhookUrl);
      // Also check per-guild webhooks from discord_configs (no Discord on a self-hosted site)
      if (!SELF_HOSTED && !ctxDiscordWebhookUrl) {
        (async () => {
          try {
            const { data } = await supabase.from("discord_configs").select("webhook_url")
              .eq("raidscout_server_id", sid).not("webhook_url", "is", null).limit(1);
            if (data?.length) setHasWebhook(true);
          } catch { /* ignore */ }
        })();
      }
      setViewerCanEdit(ctxViewerCanEdit);
      setViewerCanMarkDied(ctxViewerCanMarkDied);
      setViewerKey("");
    } else {
      // Viewer edit settings, the guest-view key and whether Discord is set up. The key and the
      // webhook are not readable from servers (migration 20261211000000): the key comes from
      // get_server_viewer_key, which answers owners and officers only.
      const checkServer = async () => {
        try {
          const { data } = await supabase.from("servers").select("viewer_can_edit, viewer_can_mark_died").eq("id", sid).single();
          setViewerCanEdit(!!(data as any)?.viewer_can_edit);
          setViewerCanMarkDied(!!(data as any)?.viewer_can_mark_died);
          if (isStaff) {
            const { data: key } = await supabase.rpc("get_server_viewer_key", { s_id: sid });
            setViewerKey((key as string) || "");
          } else setViewerKey("");
          if (SELF_HOSTED) { setHasWebhook(false); return; }
          const { data: configs } = await supabase.from("discord_configs").select("webhook_url").eq("raidscout_server_id", sid).not("webhook_url", "is", null).limit(1);
          setHasWebhook((configs?.length ?? 0) > 0);
        } catch { setHasWebhook(false); setViewerCanEdit(false); setViewerCanMarkDied(false); setViewerKey(""); }
      };
      checkServer();
    }

    // Realtime subscription — update viewer permissions without refresh
    const channel = subscribeToServerSettings(sid, (payload: any) => {
      const updated = payload.new;
      if (updated?.id !== sid) return;
      setViewerCanEdit(!!updated?.viewer_can_edit);
      setViewerCanMarkDied(!!updated?.viewer_can_mark_died);
    });

    return () => { cleanupChannel(channel); };
  }, [currentServer?.id, isViewer, isStaff, ctxViewerCanEdit, ctxViewerCanMarkDied, ctxDiscordWebhookUrl, refreshKey]);

  // Debounced leaderboard/analytics invalidation — batches rapid kills
  const debouncedInvalidateLeaderboard = useMemo(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    return () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ["leaderboard"] });
        queryClient.invalidateQueries({ queryKey: ["analytics"] });
      }, 2000);
    };
  }, [queryClient]);

  const toggleSelect = (bossId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(bossId)) next.delete(bossId);
      else next.add(bossId);
      return next;
    });
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
  };

  const handleToggleViewerEdit = async () => {
    const sid = getCurrentServerId();
    if (!sid) return;
    const previous = viewerCanEdit;
    setViewerCanEdit(!previous);
    try {
      await toggleViewerCanEdit(sid);
      writeAuditEntry({ action: AuditAction.VIEWER_EDIT_TOGGLE, server_id: sid, details: { enabled: !previous } });
    } catch (err: any) {
      setViewerCanEdit(previous);
      setToast({ type: "error", message: err?.message ?? tr("Failed to toggle setting") });
    }
  };

  const handleToggleViewerMarkDied = async () => {
    const sid = getCurrentServerId();
    if (!sid) return;
    const previous = viewerCanMarkDied;
    setViewerCanMarkDied(!previous);
    try {
      await toggleViewerCanMarkDied(sid);
      writeAuditEntry({ action: AuditAction.VIEWER_MARK_DIED_TOGGLE, server_id: sid, details: { enabled: !previous } });
    } catch (err: any) {
      setViewerCanMarkDied(previous);
      setToast({ type: "error", message: err?.message ?? tr("Failed to toggle setting") });
    }
  };

  // Global saving overlay
  const [savingMessage, setSavingMessage] = useState<string | null>(null);

  // Bulk death modal
  const [showBulkDeathModal, setShowBulkDeathModal] = useState(false);

  // Toast notification
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);

  // Check-in code panel for an activity. It lives here, not in the card: opening a check-in can
  // record the activity as held, and a one-time activity then leaves the list.
  // The check-in panel of a kill or an activity. It lives here, not in the card, because the card
  // moves to another section (and remounts) once the kill is recorded.
  const [checkin, setCheckin] = useState<{ target: CheckinTarget; title: string; time?: string; start?: CheckinSettings } | null>(null);

  // Players: check-ins open now, shown as «Check in» on the card of that boss or activity
  const openCheckins = useOpenCheckins();
  const [playerCheckin, setPlayerCheckin] = useState<OpenCheckin | null>(null);
  const playerCheckinFor = useMemo(() => {
    const byBoss = new Map<string, OpenCheckin>();
    const byActivity = new Map<string, OpenCheckin>();
    for (const c of openCheckins.items) {
      const map = c.kind === "boss" ? byBoss : byActivity;
      const key = (c.kind === "boss" ? c.boss_id : c.activity_id) ?? "";
      const had = map.get(key);
      // two open at once for one boss: the one the player has not checked in to yet
      if (!had || (had.checked_in && !c.checked_in)) map.set(key, c);
    }
    return { byBoss, byActivity };
  }, [openCheckins.items]);

  const { spawns, isLoading } = useBossSpawns(searchText, filterType, refreshKey);
  const { data: deathRecords = [] } = useDeathRecords();
  const { activities = [], activityInstances = [], isLoading: activitiesLoading } = useActivities();

  const bulkBoss = useMemo(() => {
    if (selectedIds.size === 0) return null;
    const firstSpawn = spawns.find(s => selectedIds.has(s.boss.id));
    return firstSpawn?.boss ?? null;
  }, [selectedIds, spawns]);

  // Compute owner guild name for a boss
  const ownerGuildName = useCallback((bossId: string): string | undefined => {
    return getOwnerGuildName(bossId, bossGuilds, guilds, deathRecords, spawns, undefined, currentServer?.timezone);
  }, [bossGuilds, guilds, deathRecords, spawns, currentServer?.timezone]);

  // Apply window + guild filter client-side — always keep alive & unknown bosses visible
  const filteredSpawns = useMemo(() => {
    let result: (BossWithSpawn & { _isActivity?: boolean; _activity?: Activity; _lastInstance?: ActivityInstance | null })[] = spawns;

    // Merge in activities sorted by next start time
    if (activities.length > 0) {
      const lastInstanceMap = new Map<string, ActivityInstance | null>();
      for (const inst of activityInstances) {
        if (typeof inst.activity_id === "string" && !lastInstanceMap.has(inst.activity_id)) {
          lastInstanceMap.set(inst.activity_id, inst);
        }
      }
      const now = new Date();
      const q = searchText.trim().toLowerCase();
      const activitySpawns: BossWithSpawn[] = activities
        .filter(a => a.is_enabled && (!q || a.name.toLowerCase().includes(q)))
        .map((a) => {
        const lastInst = lastInstanceMap.get(a.id) ?? null;
        const info = calculateActivityInfo(a, lastInst, now);
        const isRunning = lastInst && lastInst.start_time && !lastInst.end_time;
        return {
          boss: {
            id: a.id,
            name: a.name,
            spawn_type: a.schedule_type as any,
            respawn_hours: null,
            schedule: a.schedule ?? null,
            server_id: a.server_id,
            created_at: a.created_at,
            points: a.points_per_participant,
            category: (a as any).category,
            tags: (a as any).tags,
            is_recurring: a.schedule_type !== "one_time",
            is_enabled: a.is_enabled,
            is_custom: a.is_custom,
            image_url: a.image_url,
          },
          nextSpawn: info.startTime,
          status: isRunning ? "alive" : "countdown",
          deathRecord: null,
          remainingMs: info.startTime ? info.startTime.getTime() - Date.now() : Number.POSITIVE_INFINITY,
          _isActivity: true,
          _activity: a,
          _lastInstance: lastInst,
        } as BossWithSpawn & { _isActivity?: boolean; _activity?: Activity; _lastInstance?: ActivityInstance | null };
      });
      result = [...result, ...activitySpawns];
    }

    // When "Activities" filter is active, show only activities (hide bosses)
    if (filterType === "activities") {
      result = result.filter(s => s._isActivity);
    }

    if (filterWindow !== null) {
      const cutoff = Date.now() + filterWindow * 3600_000;
      result = result.filter(
        (s) =>
          s.status === "alive" ||
          s.status === "unknown" ||
          (s.status === "countdown" && s.nextSpawn && s.nextSpawn.getTime() <= cutoff)
      );
    }
    if (filterGuild !== "all") {
      result = result.filter((s) => ownerGuildName(s.boss.id) === filterGuild);
    }
    // Sort by time remaining — alive first, then soonest spawn
    result.sort((a, b) => {
      const aRem = a.remainingMs ?? Number.POSITIVE_INFINITY;
      const bRem = b.remainingMs ?? Number.POSITIVE_INFINITY;
      // Negative remainingMs means already past (alive) — put those first
      if (aRem < 0 && bRem >= 0) return -1;
      if (bRem < 0 && aRem >= 0) return 1;
      return aRem - bRem;
    });
    return result;
  }, [spawns, filterWindow, filterGuild, ownerGuildName, activities, activityInstances, searchText, filterType]);

  // Bosses spawning in the next 24 hours (for announce feature)
  const spawnsIn24h = useMemo(() => {
    const cutoff = Date.now() + 24 * 3600_000;
    return spawns
      .filter(
        (s) =>
          s.status === "alive" ||
          (s.status === "countdown" && s.nextSpawn && s.nextSpawn.getTime() <= cutoff)
      )
      .sort((a, b) => {
        // Alive bosses first, then by spawn time
        if (a.status === "alive" && b.status !== "alive") return -1;
        if (b.status === "alive" && a.status !== "alive") return 1;
        const aTime = a.nextSpawn?.getTime() ?? 0;
        const bTime = b.nextSpawn?.getTime() ?? 0;
        return aTime - bTime;
      });
  }, [spawns]);

  // Compute rotation info for a boss (guild names + current index)
  const bossRotationInfo = useCallback((bossId: string): { guilds: { name: string; color: { bg: string; text: string; border: string } }[]; currentIndex: number; mode: string } | null => {
    return getRotationInfo(bossId, bossGuilds, guilds, deathRecords, spawns, currentServer?.timezone);
  }, [bossGuilds, guilds, deathRecords, spawns, currentServer?.timezone]);

  // Compute rotation info for an activity
  const activityRotationInfo = useCallback((activityId: string): { guilds: { name: string; color: { bg: string; text: string; border: string } }[]; currentIndex: number; mode: string } | null => {
    const ags = activityGuilds.filter(ag => ag.activity_id === activityId).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    if (ags.length === 0) return null;
    const mode = ags[0]?.mode || "rotation";
    // "All Guilds" mode — show a single "All Guilds" badge
    if (mode === "all") {
      return {
        guilds: [{ name: "All Guilds", color: { bg: "bg-(--g-27272a)", text: "text-(--g-a1a1aa)", border: "border-(--g-3f3f46)" } }],
        currentIndex: 0,
        mode: "all",
      };
    }
    const guildsList = ags.map(ag => {
      const g = guilds.find(g => g.id === ag.guild_id);
      const name = g?.name || "?";
      return { name, color: guildColor(name) };
    });
    // Compute current index based on mode
    let currentIndex = 0;
    if (mode === "daily") {
      const dayIndex = Math.floor(Date.now() / 86400000);
      currentIndex = ((dayIndex % guildsList.length) + guildsList.length) % guildsList.length;
    } else if (mode === "rotation") {
      const instanceCount = activityInstances.filter(ai => ai.activity_id === activityId && ai.end_time).length;
      currentIndex = ((instanceCount % guildsList.length) + guildsList.length) % guildsList.length;
    }
    return { guilds: guildsList, currentIndex, mode };
  }, [activityGuilds, guilds, activityInstances]);

  // Set boss rotation to a specific guild index
  const handleSetRotation = useCallback(async (bossId: string, targetIndex: number) => {
    const info = bossRotationInfo(bossId);
    if (!info) return;
    if (targetIndex === info.currentIndex) return;
    try {
      if (info.mode === "daily") {
        // Daily mode: update the last death record's owner_guild_id directly
        const targetGuildName = info.guilds[targetIndex]?.name;
        if (!targetGuildName) {
          setToast({ type: "error", message: tr("Target guild not found.") });
          return;
        }
        const targetGuildId = guilds.find(g => g.name === targetGuildName)?.id;
        if (!targetGuildId) {
          setToast({ type: "error", message: tr("Guild \"{targetGuildName}\" not found in server.", { targetGuildName }) });
          return;
        }
        const lastDeath = deathRecords
          .filter(dr => dr.boss_id === bossId && !dr.is_initial_spawn)
          .sort((a, b) => new Date(b.death_time).getTime() - new Date(a.death_time).getTime())[0];
        if (!lastDeath) {
          setToast({ type: "error", message: tr("No death record found for this boss. Record a kill first.") });
          return;
        }
        await setDeathDisplayGuild(lastDeath.id, targetGuildId);
        const bossName = spawns.find(s => s.boss.id === bossId)?.boss.name || bossId;
        writeAuditEntry({ action: AuditAction.BOSS_ROTATION_ADVANCE, server_id: getCurrentServerId()!, target_id: bossId, details: { boss_name: bossName, mode: "daily", target_guild: targetGuildName } });
        setToast({ type: "success", message: tr("Rotation set to {targetGuildName}.", { targetGuildName }) });
      } else {
        // Rotation (per kill) mode: set rotation_counter directly
        const targetGuildName = info.guilds[targetIndex]?.name;
        await setBossRotation(bossId, targetIndex);
        const bossName2 = spawns.find(s => s.boss.id === bossId)?.boss.name || bossId;
        writeAuditEntry({ action: AuditAction.BOSS_ROTATION_ADVANCE, server_id: getCurrentServerId()!, target_id: bossId, details: { boss_name: bossName2, mode: "per kill", target_guild: targetGuildName } });
        setToast({ type: "success", message: tr("Rotation set to {targetGuildName}.", { targetGuildName: targetGuildName ?? tr("next guild") }) });
      }
      await queryClient.invalidateQueries({ queryKey: ["bosses"] });
      await queryClient.refetchQueries({ queryKey: ["bosses"] });
      await queryClient.invalidateQueries({ queryKey: ["death_records"] });
      await queryClient.refetchQueries({ queryKey: ["death_records"] });
      setRefreshKey(k => k + 1);
    } catch (err: any) {
      setToast({ type: "error", message: err?.message ?? tr("Failed to set rotation") });
    }
  }, [bossRotationInfo, queryClient, guilds, deathRecords, setToast]);

  const recordDeath = useRecordDeath(insertDeathRecord, addAttendance);

  // A boss can be marked dead only once it has respawned: a kill recorded before its respawn time
  // would be a mistake. Returns the message to show, or null.
  const killTooEarly = useCallback((bossId: string, at: Date): string | null => {
    const sp = spawns.find((s) => s.boss.id === bossId);
    if (!sp || sp.status !== "countdown" || !sp.nextSpawn || at.getTime() >= sp.nextSpawn.getTime()) return null;
    const tz = currentServer?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const when = sp.nextSpawn.toLocaleString(undefined, { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    return tr("{name} can be marked dead only after it respawns ({when})", { name: sp.boss.name, when });
  }, [spawns, currentServer?.timezone]);

  const handleRecordDeath = useCallback(
    async (bossId: string, deathTime: Date, rallyImages: File[], attendeeIds: string[], attendeeNames: string[] = [], partyLeaders?: Record<string, string> | null, scanResults?: import("@/shared/types").ScanResults | null, onRecordCreated?: (deathRecordId: string) => void) => {
      const boss = spawns.find((s) => s.boss.id === bossId)?.boss;
      if (!boss) return;
      { const early = killTooEarly(bossId, deathTime); if (early) { setToast({ type: "error", message: early }); return; } }

      if (currentServer?.isExpired) {
        setToast({ type: "error", message: tr("Access expired. Extend in Billing to record kills.") });
        return;
      }

      if (user || isViewer) {
        try {
          const ownerGuildNameStr = ownerGuildName(boss.id);
          const resolvedGuildId = ownerGuildNameStr ? guilds.find(g => g.name === ownerGuildNameStr)?.id ?? null : null;
          await recordDeath({
            bossId,
            bossName: boss.name,
            deathTime,
            attendeeIds,
            attendeeNames,
            partyLeaders,
            ownerGuildName: resolvedGuildId || "",
            scanResults,
            rallyImages,
            onRecordCreated,
            notifyDiscordChannel: true,
          });

          // Trigger exit animation (BossListView-specific)
          setJustKilledId(bossId);
          setTimeout(() => setJustKilledId(null), 600);

          await queryClient.refetchQueries({ queryKey: ["death_records"] });
          debouncedInvalidateLeaderboard();
        } catch (err: any) {
          console.error("Failed to record death:", err);
          setToast({ type: "error", message: err?.message || err?.details || tr("Failed to save death record. Check the console for details.") });
        }
      } else {
        setToast({ type: "error", message: tr("Supabase not configured. Cannot record death.") });
      }
    },
    [user, isViewer, currentServer?.isExpired, queryClient, spawns, ownerGuildName, recordDeath, setToast, debouncedInvalidateLeaderboard, killTooEarly],
  );

  // A scheduled activity (a siege) can be finished only once its scheduled start has come: a finish
  // recorded before it would not count for that slot. Returns the message to show, or null.
  const finishTooEarly = useCallback((activityId: string, at: Date): string | null => {
    const a = activities.find(x => x.id === activityId);
    if (!a || a.schedule_type !== "fixed_schedule") return null;
    const last = activityInstances.find(ai => ai.activity_id === activityId) ?? null;
    const start = calculateActivityInfo(a, last, new Date()).startTime;
    if (!start || at.getTime() >= start.getTime()) return null;
    const tz = currentServer?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const when = start.toLocaleString(undefined, { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    return tr("{name} can be finished only after it starts ({when})", { name: a.name, when });
  }, [activities, activityInstances, currentServer?.timezone]);

  const handleFinishActivity = useCallback(
    async (activityId: string) => {
      { const early = finishTooEarly(activityId, new Date()); if (early) { setToast({ type: "error", message: early }); return; } }
      try {
        await finishActivity(activityId);
        await queryClient.invalidateQueries({ queryKey: ["activities"] });
        await queryClient.invalidateQueries({ queryKey: ["activity_instances"] });
        setToast({ type: "success", message: tr("Activity finished!") });
      } catch (err: any) {
        setToast({ type: "error", message: err?.message ?? tr("Failed to finish activity") });
      }
    },
    [queryClient, finishTooEarly]
  );

  const handleRecordActivityEnd = useCallback(
    async (activityId: string, endTime: Date, _rallyImages: File[], attendeeIds: string[], attendeeNames: string[] = []) => {
      { const early = finishTooEarly(activityId, endTime); if (early) { setToast({ type: "error", message: early }); return; } }
      try {
        await recordActivityEnd(activityId, endTime, attendeeIds, attendeeNames);
        await queryClient.invalidateQueries({ queryKey: ["activities"] });
        await queryClient.invalidateQueries({ queryKey: ["activity_instances"] });
        setToast({
          type: "success",
          message: tr("Activity ended{v1}!", { v1: attendeeIds.length > 0 ? tr(" with {length} attendee{v1}", { length: attendeeIds.length, v1: attendeeIds.length !== 1 ? "s" : "" }) : "" }),
        });
      } catch (err: any) {
        setToast({ type: "error", message: err?.message ?? tr("Failed to record activity end") });
      }
    },
    [queryClient, finishTooEarly]
  );

  // The check-in goes to the activity's latest run if it was held in the last 12 hours (or is
  // still running); otherwise opening it records a new run now.
  const handleActivityCheckin = useCallback((activityId: string) => {
    const activity = activities.find(a => a.id === activityId);
    if (!activity) return;
    const last = activityInstances.find(ai => ai.activity_id === activityId) ?? null;
    const at = last ? new Date(last.end_time ?? last.start_time).getTime() : 0;
    const recent = !!last && (!last.end_time || Date.now() - at < 12 * 3600_000);
    { const early = finishTooEarly(activityId, new Date()); if (early) { setToast({ type: "error", message: early }); return; } }
    setCheckin({
      target: { kind: "activity", activityId, activityInstanceId: recent ? last!.id : null },
      title: activity.name,
      time: recent ? (last!.end_time ?? last!.start_time) : undefined,
    });
  }, [activities, activityInstances, finishTooEarly]);

  // «Mark Dead» by an officer: record the kill, then open its check-in with the chosen settings
  const handleKillCheckin = useCallback(async (bossId: string, deathTime: Date, settings: CheckinSettings) => {
    const bossName = spawns.find((s) => s.boss.id === bossId)?.boss.name ?? "";
    await handleRecordDeath(bossId, deathTime, [], [], [], null, null, (deathRecordId) => {
      setCheckin({ target: { kind: "kill", deathRecordId }, title: bossName, time: deathTime.toISOString(), start: settings });
    });
  }, [spawns, handleRecordDeath]);

  // «Finish» on an activity by an officer: record it as held, then open its check-in
  const handleActivityEndCheckin = useCallback(async (activityId: string, endTime: Date, settings: CheckinSettings) => {
    const activity = activities.find(a => a.id === activityId);
    if (!activity) return;
    { const early = finishTooEarly(activityId, endTime); if (early) { setToast({ type: "error", message: early }); return; } }
    try {
      const instanceId = await recordActivityEnd(activityId, endTime, [], []);
      setCheckin({
        target: { kind: "activity", activityId, activityInstanceId: instanceId },
        title: activity.name, time: endTime.toISOString(), start: settings,
      });
      await queryClient.invalidateQueries({ queryKey: ["activities"] });
      await queryClient.invalidateQueries({ queryKey: ["activity_instances"] });
    } catch (err: any) {
      setToast({ type: "error", message: err?.message ?? tr("Failed to record activity end") });
    }
  }, [activities, queryClient, setToast, finishTooEarly]);

  const handleEditActivityTime = useCallback(
    async (activityId: string, dateStr: string, timeStr: string) => {
      try {
        const tz = currentServer?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
        const schedule = { time: timeStr, start_date: dateStr, utc_start: toUtcTime(dateStr, timeStr, tz) };
        await supabase.from("activities").update({ schedule }).eq("id", activityId);
        const actName = activities.find(a => a.id === activityId)?.name || activityId;
        writeAuditEntry({ action: AuditAction.ACTIVITY_TIME_EDIT, server_id: getCurrentServerId()!, target_id: activityId, details: { activity_name: actName, schedule } });
        await queryClient.invalidateQueries({ queryKey: ["activities"] });
        await queryClient.invalidateQueries({ queryKey: ["activity_instances"] });
        setToast({ type: "success", message: tr("Activity time updated!") });
      } catch (err: any) {
        setToast({ type: "error", message: err?.message ?? tr("Failed to update time") });
      }
    },
    [queryClient, currentServer?.timezone]
  );

  const handleDeleteActivity = async () => {
    const target = deleteActivityTarget;
    if (!target || !currentServer) return;
    setDeletingActivity(true);
    try {
      await deleteActivity(target.id, currentServer.id, target.name);
      queryClient.invalidateQueries({ queryKey: ["activities"] });
      queryClient.invalidateQueries({ queryKey: ["activities-all", currentServer.id] });
      queryClient.invalidateQueries({ queryKey: ["activity-guilds"] });
      setRefreshKey(k => k + 1);
      setToast({ type: "success", message: tr("\"{name}\" deleted", { name: target.name }) });
      setDeleteActivityTarget(null);
    } catch (err: any) {
      setToast({ type: "error", message: err?.message ?? tr("Failed to delete {type}", { type: target.name }) });
    } finally {
      setDeletingActivity(false);
    }
  };

  const handleSetSpawnDate = useCallback(
    async (bossId: string, spawnDate: Date) => {
      setSavingMessage(tr("Updating spawn time..."));
      try {
        await setBossSpawnTime(bossId, spawnDate);
        await queryClient.invalidateQueries({ queryKey: ["spawn_overrides"] });
        setRefreshKey(k => k + 1);
      } catch (err: any) {
        console.error("Failed to set spawn date:", err);
        setToast({ type: "error", message: err?.message ?? tr("Failed to set spawn date") });
      } finally {
        setSavingMessage(null);
      }
    },
    [queryClient]
  );

  const handleBulkRecordDeath = useCallback(
    async (deathTime: Date, rallyImages: File[], attendeeIds: string[], attendeeNames: string[] = [], partyLeaders?: Record<string, string> | null) => {
      // bosses that have not respawned yet are left out
      const bossIds = [...selectedIds].filter((id) => !killTooEarly(id, deathTime));
      if (bossIds.length === 0) {
        setToast({ type: "error", message: killTooEarly([...selectedIds][0], deathTime) ?? tr("Failed to record") });
        return;
      }
      setSavingMessage(tr("Recording deaths..."));
      let successCount = 0;
      for (const bossId of bossIds) {
        try {
          await handleRecordDeath(bossId, deathTime, rallyImages, attendeeIds, attendeeNames, partyLeaders);
          successCount++;
        } catch (err) {
          console.error(`Failed to record death for boss ${bossId}:`, err);
        }
      }
      setToast({
        type: "success",
        message: tr("{successCount}/{length} boss{v1} marked as died{v2}!", { successCount, length: bossIds.length, v1: bossIds.length !== 1 ? "es" : "", v2: attendeeIds.length > 0 ? tr(" with {length} attendee{v1}", { length: attendeeIds.length, v1: attendeeIds.length !== 1 ? "s" : "" }) : "" }),
      });
      clearSelection();
      setMultiMode(false);
      setSavingMessage(null);
    },
    [selectedIds, handleRecordDeath, clearSelection, killTooEarly]
  );

  // Announce 24h spawns to Discord
  const handleAnnounceSpawns = useCallback(async () => {
    const sid = getCurrentServerId();
    if (!sid || spawnsIn24h.length === 0) return;

    setAnnounceLoading(true);
    try {
      const bosses = spawnsIn24h.map((s) => ({
        name: s.boss.name,
        spawn_time: s.status === "alive"
          ? "Now (Alive)"
          : s.nextSpawn
            ? s.nextSpawn.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
            : "Unknown",
        unix_spawn_time: s.nextSpawn ? Math.floor(s.nextSpawn.getTime() / 1000) : undefined,
        guild_name: ownerGuildName(s.boss.id),
      }));

      const result = await announceSpawns(sid, bosses);
      if (result.skipped > 0 || result.failed > 0) {
        setToast({ type: "error", message: tr("{failed} failed, {skipped} skipped — check bot status and use ;notifhere in Discord.", { failed: result.failed, skipped: result.skipped }) });
      } else {
        setToast({ type: "success", message: tr("{length} boss spawns announced to Discord!", { length: bosses.length }) });
      }
    } catch (err) {
      console.error("Announce spawns failed:", err);
      setToast({ type: "error", message: tr("Failed to announce to Discord. Check webhook configuration.") });
    } finally {
      setAnnounceLoading(false);
      setShowAnnounceConfirm(false);
    }
  }, [spawnsIn24h, ownerGuildName]);

  const serverId = getCurrentServerId();

  // Group spawns by day
  const groupedSpawns = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const groups: { label: string; date: Date; spawns: BossWithSpawn[] }[] = [];

    // Always create "Today" group first
    const todayGroup: { label: string; date: Date; spawns: BossWithSpawn[] } = { label: tr("Today"), date: today, spawns: [] };
    groups.push(todayGroup);

    for (const s of filteredSpawns) {
      if (!s.nextSpawn) continue;
      const spawnDay = s.status === "alive"
        ? today
        : new Date(s.nextSpawn.getFullYear(), s.nextSpawn.getMonth(), s.nextSpawn.getDate());
      const dayKey = spawnDay.getTime();

      if (dayKey === today.getTime()) {
        todayGroup.spawns.push(s);
        continue;
      }

      let group = groups.find((g) => g.date.getTime() === dayKey);
      if (!group) {
        const label = dayKey === tomorrow.getTime()
          ? tr("Tomorrow")
          : spawnDay.toLocaleDateString(LOCALE, { weekday: "long", month: "short", day: "numeric" });
        group = { label, date: spawnDay, spawns: [] };
        groups.push(group);
      }
      group.spawns.push(s);
    }

    // Remove Today if empty (no bosses today)
    if (todayGroup.spawns.length === 0) {
      groups.shift();
    }

    // Add unknown spawns at the top
    const unknownSpawns = filteredSpawns.filter((s) => !s.nextSpawn);
    if (unknownSpawns.length > 0) {
      groups.unshift({ label: tr("Unknown"), date: new Date(0), spawns: unknownSpawns });
    }

    return groups;
  }, [filteredSpawns]);

  if (isLoading || activitiesLoading) {
    return (
      <div className="flex items-center justify-center py-32">
        <div className="w-8 h-8 border-2 border-(--g-27272a) border-t-cyan-400 rounded-full animate-spin" />
      </div>
    );
  }

  const enabledActivityCount = activities.filter(a => a.is_enabled).length;

  return (
    <div className="max-w-[100%] 2xl:max-w-[1600px] mx-auto px-3 sm:px-4 py-4 sm:py-6 space-y-4 sm:space-y-6">
      {/* Guild loading overlay — shown when switching servers */}
      {guildsLoading && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-(--g-09090b)/80">
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 border-2 border-(--g-27272a) border-t-(--g-a1a1aa) rounded-full animate-spin" />
            <span className="text-sm text-(--g-71717a)">{tr("Loading guild data...")}</span>
          </div>
        </div>
      )}

      {/* Saving overlay — blocks all interaction */}
      {savingMessage && <SavingOverlay message={savingMessage} />}

      {/* ── Stats Banner — tactical status bar ── */}
      <div className="flex items-center gap-2 sm:gap-4 flex-wrap rounded-xl border border-(--g-27272a) bg-(--g-18181b) backdrop-blur-sm px-3 sm:px-4 py-2 sm:py-3">
        <div className="flex items-center gap-1.5 sm:gap-2">
          <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-(--g-18181b) border border-(--g-27272a) flex items-center justify-center">
            <Skull className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-(--g-a1a1aa)" />
          </div>
          <span className="text-(--g-fafafa) font-bold text-xs sm:text-sm">{trj("{length} Boss{v1}{v2}", { length: spawns.length, v1: spawns.length !== 1 ? "es" : "", v2: enabledActivityCount > 0 ? tr(" · {enabledActivityCount} Activit{v1}", { enabledActivityCount, v1: enabledActivityCount !== 1 ? "ies" : "y" }) : "" })}</span>
        </div>
        <span className="w-px h-5 sm:h-6 bg-(--g-27272a)" />
        <div className="flex gap-2 sm:gap-4 text-[11px] sm:text-xs">
          <span className="flex items-center gap-1 sm:gap-1.5 text-(--g-a1a1aa)">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 " />{trj("{length} Alive", { length: spawns.filter((s) => s.status === "alive" && !(s as any).activity).length })}</span>
        </div>

        {/* Right side: volume + viewer controls */}
        <div className="flex items-center gap-3 ml-auto flex-wrap">
          <div className="flex items-center gap-1.5 text-xs">
            <span className="hidden sm:inline text-(--g-71717a) font-mono">{tr("VOL")}</span>
            <input
              type="range"
              min="0"
              max="100"
              defaultValue={parseFloat(localStorage.getItem("raidscout-alert-volume") || "0.5") * 100}
              onChange={(e) => { 
                localStorage.setItem("raidscout-alert-volume", String(parseInt(e.target.value) / 100));
              }}
              onMouseUp={() => {
                try {
                  const vol = parseFloat(localStorage.getItem("raidscout-alert-volume") || "0.5");
                  const ctx = new AudioContext();
                  const notes = [587, 784];
                  notes.forEach((freq, i) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.connect(gain); gain.connect(ctx.destination);
                    osc.type = "sine";
                    const t = ctx.currentTime + i * 0.18;
                    gain.gain.setValueAtTime(0, t);
                    gain.gain.linearRampToValueAtTime(0.25 * vol, t + 0.03);
                    gain.gain.exponentialRampToValueAtTime(0.01, t + 0.5);
                    osc.frequency.setValueAtTime(freq, t);
                    osc.start(t);
                    osc.stop(t + 0.5);
                  });
                } catch (err) { console.error("[BossListView] alert sound playback failed:", err); }
              }}
              className="w-16 h-1.5 accent-amber-400 cursor-pointer"
            />
            <button
              onClick={() => { const m = localStorage.getItem("raidscout-alert-muted") !== "true"; localStorage.setItem("raidscout-alert-muted", String(m)); setIsMuted(m); }}
              className={`p-1 rounded transition ${isMuted ? "text-(--g-a1a1aa) hover:text-(--g-a1a1aa)" : "text-(--g-71717a) hover:text-(--g-a1a1aa)"}`}
              title={isMuted ? tr("Unmute alerts") : tr("Mute alerts")}
            >
              {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {/* Guest view links are off on a self-hosted site: clan data is for clan members only */}
        {!SELF_HOSTED && !isViewer && isStaff && (
          <>
            {viewerKey && (
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a)">
                <Eye className="w-3.5 h-3.5 text-(--g-71717a)" />
                <code className="text-xs text-(--g-a1a1aa) font-mono select-all">{window.location.origin}/view/{viewerKey}</code>
                <button
                  onClick={() => { navigator.clipboard.writeText(`${window.location.origin}/view/${viewerKey}`); setToast({ type: "success", message: tr("Viewer link copied!") }); }}
                  className="p-1 rounded text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition"
                  title={tr("Copy viewer link")}
                >
                  <Copy className="w-3 h-3" />
                </button>
              </div>
            )}
            <div className="flex items-center gap-3 ml-auto">
            <span className="text-[11px] text-(--g-52525b) uppercase tracking-wider font-mono hidden lg:inline">{tr("Viewer Permissions")}</span>
            <label className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) cursor-pointer hover:border-(--g-3f3f46) transition">
              <span className="text-[11px] text-(--g-a1a1aa)">{tr("Allow editing spawn time")}</span>
              <div className="relative">
                <input type="checkbox" checked={viewerCanEdit} onChange={handleToggleViewerEdit} className="sr-only peer" />
                <div className="w-8 h-4 bg-(--g-27272a) rounded-full peer-checked:bg-white transition after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-3 after:h-3 after:bg-white after:rounded-full after:transition peer-checked:after:translate-x-4 peer-checked:after:bg-(--g-09090b)" />
              </div>
            </label>
            <label className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) cursor-pointer hover:border-(--g-3f3f46) transition">
              <span className="text-[11px] text-(--g-a1a1aa)">{tr("Allow marking as died")}</span>
              <div className="relative">
                <input type="checkbox" checked={viewerCanMarkDied} onChange={handleToggleViewerMarkDied} className="sr-only peer" />
                <div className="w-8 h-4 bg-(--g-27272a) rounded-full peer-checked:bg-white transition after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-3 after:h-3 after:bg-white after:rounded-full after:transition peer-checked:after:translate-x-4 peer-checked:after:bg-(--g-09090b)" />
              </div>
            </label>
          </div>
          </>
        )}
      </div>

      {/* Onboarding checklist — staff only, fresh server */}
      <OnboardingChecklist />

      {/* Upcoming strip — next 3 bosses to spawn */}
      <UpcomingStrip ownerGuildName={ownerGuildName} />

      {/* Upcoming activities — next 3 */}
      <UpcomingActivitiesStrip />

      {/* Filters */}
      <FilterBar
        searchText={searchText}
        onSearchChange={setSearchText}
        filterType={filterType}
        onFilterTypeChange={setFilterType}
        filterWindow={filterWindow}
        onFilterWindowChange={setFilterWindow}
        filterGuild={filterGuild}
        onFilterGuildChange={setFilterGuild}
        guilds={guilds}
        extra={isViewer ? undefined : (
          <>
            {canAddBoss && (
              <>
                <button
                  onClick={() => setShowAddBoss(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-(--g-18181b) border border-(--g-27272a) text-(--g-71717a) hover:text-(--g-d4d4d8) hover:border-(--g-3f3f46) transition"
                >
                  <Plus className="w-3.5 h-3.5" />{tr("Add Boss")}</button>
                <button
                  onClick={() => setShowAddActivity(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-(--g-18181b) border border-(--g-27272a) text-(--g-71717a) hover:text-(--g-d4d4d8) hover:border-(--g-3f3f46) transition"
                >
                  <Plus className="w-3.5 h-3.5" />{tr("Add Activity")}</button>
              </>
            )}
            {!currentServer?.isExpired && isStaff && (
            <button
              onClick={() => { if (multiMode) clearSelection(); setMultiMode(!multiMode); }}
              className={`ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all duration-200 ${
                multiMode
                  ? "bg-(--g-27272a) border border-(--g-3f3f46) text-(--g-a1a1aa) "
                  : "bg-(--g-18181b) border border-(--g-27272a) text-(--g-71717a) hover:text-(--g-d4d4d8) hover:border-(--g-3f3f46)"
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              {multiMode ? tr("Selecting ({size})", { size: selectedIds.size }) : tr("Select Multiple")}
            </button>
            )}
          </>
        )}
      />

      {/* Bosses grouped by day */}
      {groupedSpawns.length === 0 ? (
        (searchText || filterType !== "all" || filterWindow) ? (
        <div className="text-center py-16">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-(--g-18181b) border border-(--g-27272a) flex items-center justify-center mb-4">
            <Search className="w-6 h-6 text-(--g-52525b)" />
          </div>
          <p className="text-(--g-71717a) text-lg">{tr("No bosses match your filters")}</p>
          <button
            onClick={() => {
              setSearchText("");
              setFilterType("all");
              setFilterWindow(null);
            }}
            className="mt-2 text-(--g-a1a1aa) hover:text-cyan-300 text-sm transition"
          >{tr("Clear filters")}</button>
        </div>
        ) : (
        <div className="text-center py-16 space-y-4">
          <div className="flex items-center justify-center w-16 h-16 mx-auto rounded-2xl bg-(--g-18181b) border border-(--g-27272a)">
            <span className="text-2xl">📋</span>
          </div>
          <p className="text-(--g-71717a) text-lg">{tr("Nothing to track yet")}</p>
          <p className="text-(--g-52525b) text-sm max-w-sm mx-auto">{tr("Add bosses or activities in Server Settings to get started.")}</p>
          <button
            onClick={() => navigate("/server-settings")}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-(--g-27272a) border border-(--g-27272a) text-(--g-a1a1aa) hover:bg-violet-500/20 transition"
          >
            <Settings className="w-4 h-4" />{tr("Go to Server Settings")}</button>
        </div>
        )
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-x-3 gap-y-8">
          {/* Days in one row stretch to the same height (header row stays its own size, the cards
              take the rest), and every card fills its cell, so cards side by side are the same size */}
          {groupedSpawns.map((group) => (
            <section key={group.label} className={`grid grid-cols-subgrid grid-rows-[auto_1fr] ${daySpan(group.spawns.length)}`}>
              {/* Day header with color-coded dot */}
              {(() => {
                const firstStatus = group.spawns[0]?.status;
                const dotColor = firstStatus === "alive" ? "bg-emerald-400 " : firstStatus === "countdown" ? "bg-amber-400 " : "bg-cyan-400 ";
                const bossCount = group.spawns.filter(s => !(s as any)._isActivity).length;
                const activityCount = group.spawns.filter(s => (s as any)._isActivity).length;
                const parts: string[] = [];
                if (bossCount > 0) parts.push(bossCount === 1 ? tr("{count} boss", { count: bossCount }) : tr("{count} bosses", { count: bossCount }));
                if (activityCount > 0) parts.push(activityCount === 1 ? tr("{count} activity", { count: activityCount }) : tr("{count} activities", { count: activityCount }));
                return (
                  <h3 className="col-span-full text-xs font-bold uppercase tracking-[0.15em] mb-4 flex items-center gap-2 text-(--g-a1a1aa)">
                    <span className={`w-2 h-2 rounded-full ${dotColor}`} />
                    {group.label}
                    <span className="text-(--g-3f3f46) font-mono font-normal normal-case tracking-normal text-[11px] ml-2">
                      {parts.join(" · ")}
                    </span>
                  </h3>
                );
              })()}

              <div className="grid grid-cols-subgrid col-span-full gap-y-2 sm:gap-y-3">
                {group.spawns.map((s) => {
                  const isAct = (s as any)._isActivity;
                  if (isAct) {
                    const a = (s as any)._activity;
                    const lastInst = (s as any)._lastInstance;
                    const hideScheduleTime = a.schedule_type === "fixed_hours" && lastInst?.end_time != null;
                    const actRot = activityRotationInfo(a.id);
                    return (
                      <LazyCard key={a.id}>
                      <BossCard
                        spawn={s}
                        activity={a}
                        onFinishActivity={handleFinishActivity}
                        onRecordEnd={handleRecordActivityEnd}
                        onEditActivityTime={handleEditActivityTime}
                        onDeleteActivity={canDeleteActivity ? setDeleteActivityTarget : undefined}
                        onActivityCheckin={handleActivityCheckin}
                        onKillCheckin={isStaff && !isViewer ? handleActivityEndCheckin : undefined}
                        playerCheckin={playerCheckinFor.byActivity.get(a.id)}
                        checkinSkew={openCheckins.skew}
                        onPlayerCheckin={() => setPlayerCheckin(playerCheckinFor.byActivity.get(a.id) ?? null)}
                        multiMode={false}
                        selected={false}
                        viewerCanEdit={viewerCanEdit}
                        viewerCanMarkDied={viewerCanMarkDied}
                        justKilled={false}
                        hasGuilds={activityGuilds.some(ag => ag.activity_id === a.id)}
                        ownerGuildName={actRot?.guilds[actRot.currentIndex]?.name}
                        ownerGuildNames={undefined}
                        rotationGuilds={actRot?.guilds}
                        rotationCurrentIndex={actRot?.currentIndex}
                        rotationMode={actRot?.mode}
                        hideScheduleTime={hideScheduleTime}
                      />
                      </LazyCard>
                    );
                  }
                  const rot = bossRotationInfo(s.boss.id);
                  return (
                  <LazyCard key={s.boss.id}>
                  <BossCard
                    spawn={s}
                    onRecordDeath={handleRecordDeath}
                    onKillCheckin={isStaff && !isViewer ? handleKillCheckin : undefined}
                    playerCheckin={playerCheckinFor.byBoss.get(s.boss.id)}
                    checkinSkew={openCheckins.skew}
                    onPlayerCheckin={() => setPlayerCheckin(playerCheckinFor.byBoss.get(s.boss.id) ?? null)}
                    onSetSpawnDate={handleSetSpawnDate}
                    multiMode={multiMode}
                    selected={selectedIds.has(s.boss.id)}
                    onToggleSelect={toggleSelect}
                    ownerGuildName={ownerGuildName(s.boss.id)}
                    ownerGuildId={(() => { const n = ownerGuildName(s.boss.id); return n ? guilds.find(g => g.name === n)?.id ?? null : null; })()}
                    onUrgentSpawn={(name) => {
                      emitSpawnAlert((s as any)._isActivity ? `📋 ${name} starting soon` : name);
                    }}
                    onCriticalSpawn={(name) => {
                      emitSpawnAlert((s as any)._isActivity ? `⚠️ ${name} starting in 5s!` : `⚠️ ${name} spawning in 5s!`);
                    }}
                    onSpawned={(name) => {
                      emitSpawnAlert((s as any)._isActivity ? `⚠️ ${name} started!` : `⚠️ ${name} spawning now!`);
                    }}
                    rotationGuilds={rot?.guilds}
                    rotationCurrentIndex={rot?.currentIndex}
                    rotationMode={rot?.mode}
                    onSetRotation={(idx) => handleSetRotation(s.boss.id, idx)}
                    viewerCanEdit={viewerCanEdit}
                    viewerCanMarkDied={viewerCanMarkDied}
                    justKilled={justKilledId === s.boss.id}
                    hasGuilds={bossGuilds.some(bg => bg.boss_id === s.boss.id)}
                  />
                  </LazyCard>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Toast notification */}
      {toast && (
        <ToastMessage toast={toast} onDismiss={() => setToast(null)} />
      )}

      {playerCheckin && (
        <PlayerCheckinModal key={playerCheckin.target_id} item={playerCheckin} skew={openCheckins.skew} onClose={() => setPlayerCheckin(null)} />
      )}

      {checkin && (
        <CheckinCodeModal
          key={checkin.target.kind === "kill" ? checkin.target.deathRecordId : `${checkin.target.activityId}:${checkin.target.activityInstanceId ?? "new"}`}
          target={checkin.target}
          title={checkin.title}
          time={checkin.time}
          start={checkin.start}
          onClose={() => setCheckin(null)}
        />
      )}



      {/* Floating multi-select action bar */}
      {multiMode && selectedIds.size > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 bg-(--g-11161e) border border-(--g-3f3f46) rounded-xl px-4 py-3 shadow-2xl shadow-black/50 backdrop-blur-xl">
          <span className="text-sm text-(--g-fafafa) font-semibold">{trj("{size} selected", { size: selectedIds.size })}</span>
          <button
            onClick={clearSelection}
            className="text-xs text-(--g-71717a) hover:text-(--g-fafafa) transition"
          >{tr("Clear")}</button>
          <button
            onClick={() => setShowBulkDeathModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-(--g-27272a) border border-(--g-3f3f46) text-(--g-a1a1aa) text-sm font-semibold hover:bg-red-500/25 hover: transition"
          >
            <Skull className="w-3.5 h-3.5" />{tr("Mark as Died")}</button>
        </div>
      )}

      {/* Bulk Death Modal — shared death time + attendance for all selected */}
      {showBulkDeathModal && bulkBoss && (
        <DeathRecordModal
          boss={bulkBoss}
          ownerGuildId={(() => { const n = ownerGuildName(bulkBoss.id); return n ? guilds.find(g => g.name === n)?.id ?? null : null; })()}
          onClose={() => setShowBulkDeathModal(false)}
          onSubmit={(dt, imgs, ids, names, partyLeaders) => {
            handleBulkRecordDeath(dt, imgs, ids, names, partyLeaders);
            setShowBulkDeathModal(false);
          }}
        />
      )}

      {/* Add Custom Boss Modal */}
      <AddBossModal open={showAddBoss} onClose={() => { setShowAddBoss(false); setRefreshKey(k => k + 1); }} />

      {/* Add Custom Activity Modal */}
      <AddActivityModal open={showAddActivity} onClose={() => { setShowAddActivity(false); setRefreshKey(k => k + 1); }} />
      <ConfirmDialog
        open={!!deleteActivityTarget}
        title={tr("Delete Activity")}
        message={tr("Deleting \"{name}\" will hide it permanently. All history and schedule data will be preserved.", { name: deleteActivityTarget?.name ?? "" })}
        confirmLabel={tr("Delete")}
        variant="danger"
        loading={deletingActivity}
        onConfirm={handleDeleteActivity}
        onCancel={() => setDeleteActivityTarget(null)}
      />
    </div>
  );
}

/** Auto-dismissing toast notification */
function ToastMessage({
  toast,
  onDismiss,
}: {
  toast: { type: "success" | "error"; message: string };
  onDismiss: () => void;
}) {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    const timer = setTimeout(() => onDismissRef.current(), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const isSuccess = toast.type === "success";

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 animate-bounce-in">
      <div
        className={`flex items-center gap-3 px-4 py-3 rounded-xl shadow-lg border ${
          isSuccess
            ? "bg-(--g-18181b) border-(--g-27272a) text-(--g-fafafa)"
            : "bg-(--g-18181b) border-(--g-27272a) text-(--g-fafafa)"
        }`}
      >
        {isSuccess ? (
          <CheckCircle className="w-5 h-5 shrink-0 text-(--g-a1a1aa)" />
        ) : (
          <AlertTriangle className="w-5 h-5 shrink-0 text-(--g-a1a1aa)" />
        )}
        <p className="text-sm font-medium">{toast.message}</p>
        <button onClick={onDismiss} className="ml-2 text-(--g-71717a) hover:text-(--g-fafafa) transition">
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
