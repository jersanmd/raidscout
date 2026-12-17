import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/entities/session/AuthContext";
import { useServer, useHasPermission } from "@/entities/server/ServerContext";
import { CountdownTimer } from "@/shared/ui/CountdownTimer";
import { DeathRecordModal } from "@/features/death/ui/DeathRecordModal";
import { CheckinCodeModal } from "@/features/checkin/ui/CheckinCodeModal";
import type { CheckinSettings } from "@/features/checkin/ui/CheckinSettingsFields";
import { PlayerCheckinButton, useTimeLeft } from "@/features/checkin/ui/PlayerCheckin";
import type { OpenCheckin } from "@/entities";
import { BossImage } from "./BossImage";
import ShareableBossCard from "./ShareableBossCard";
import { Repeat, Timer, Skull, CheckSquare, Square, Shield, Pencil, X, Calendar, Users, Star, CheckCircle, Plus, KeyRound, Trash2 } from "lucide-react";
import { useUserTimezone, formatInTimezone } from "@/shared/hooks/useUserTimezone";
import { utcSlotToLocal } from "@/shared/lib/scheduleTimezone";
import { slotEvery } from "@/shared/lib/scheduleRepeat";
import { useTimer } from "@/shared/hooks/useTimer";
import { guildColor } from "@/shared/config/constants";
import { fetchStaticParties, assignPartyToBoss, assignPartyToActivity, createParty, deleteParty, addMemberToParty, removeMemberFromParty, fetchGuilds, type StaticParty } from "@/entities";
import { useServerId } from "@/entities/server/ServerContext";
import { useMembers } from "@/features/member/model/useMembers";
import { useEscapeKey } from "@/shared/hooks/useEscapeKey";
import type { BossWithSpawn, Activity, Guild, Member, ScanResults } from "@/shared/types";

import { tr, trj } from "@/shared/i18n";
interface BossCardProps {
  spawn: BossWithSpawn;
  onRecordDeath?: (bossId: string, deathTime: Date, rallyImages: File[], attendeeIds: string[], attendeeNames: string[], partyLeaders?: Record<string, string> | null, scanResults?: ScanResults | null) => void;
  onSetSpawnDate?: (bossId: string, spawnDate: Date) => void;
  onUrgentSpawn?: (bossName: string) => void;
  onCriticalSpawn?: (bossName: string) => void;
  onSpawned?: (bossName: string) => void;
  compact?: boolean;
  multiMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (bossId: string) => void;
  ownerGuildName?: string;
  /** Multiple guild names (for activities owned by several guilds) */
  ownerGuildNames?: string[];
  ownerGuildId?: string | null;
  /** Guild rotation — ordered list of guild names with colors */
  rotationGuilds?: { name: string; color: { bg: string; text: string; border: string } }[];
  /** Current rotation index */
  rotationCurrentIndex?: number;
  /** Rotation mode label ("rotation" or "daily") */
  rotationMode?: string;
  /** Called when user clicks a guild to set rotation to that index */
  onSetRotation?: (targetIndex: number) => void;
  /** Whether viewers are allowed to edit spawn time */
  viewerCanEdit?: boolean;
  /** Whether viewers are allowed to mark as died */
  viewerCanMarkDied?: boolean;
  /** Whether this boss has any guild assignments at all */
  hasGuilds?: boolean;
  justKilled?: boolean;
  /** Render as an activity card instead of a boss card */
  activity?: Activity;
  /** Called when user clicks "Finish" on an activity */
  onFinishActivity?: (activityId: string) => void;
  /** Called when user records an activity end with time + attendance (same signature as onRecordDeath) */
  onRecordEnd?: (activityId: string, endTime: Date, rallyImages: File[], attendeeIds: string[], attendeeNames: string[], scanResults?: ScanResults | null) => void;
  /** Called when user edits an activity's next start date & time */
  onEditActivityTime?: (activityId: string, dateStr: string, timeStr: string) => void;
  /** Activity card: delete it (the parent asks for confirmation and checks the right to) */
  onDeleteActivity?: (activity: Activity) => void;
  /** Hide schedule/time display even when status is countdown (e.g., fixed_hours after first finish) */
  hideScheduleTime?: boolean;
  /** Activities: opens the check-in code panel (rendered by the page, so it outlives this card) */
  onActivityCheckin?: (activityId: string) => void;
  /** Officers: «Mark Dead» / «Finish» asks for the time and the check-in settings, then this records
   *  the kill or the activity end and opens its code (id is the boss id, or the activity id). */
  onKillCheckin?: (id: string, time: Date, settings: CheckinSettings) => void;
  /** Players: the check-in open for this boss or activity right now (shows «Check in» on the card) */
  playerCheckin?: OpenCheckin;
  /** server clock minus this browser's, for the check-in countdown */
  checkinSkew?: number;
  onPlayerCheckin?: () => void;
}

export function BossCard({ spawn, onRecordDeath, onSetSpawnDate, onUrgentSpawn, onCriticalSpawn, onSpawned, compact = false, multiMode = false, selected = false, onToggleSelect, ownerGuildName, ownerGuildId, ownerGuildNames, rotationGuilds, rotationCurrentIndex, rotationMode, onSetRotation, viewerCanEdit, viewerCanMarkDied, hasGuilds, justKilled, activity, onFinishActivity, onRecordEnd, onEditActivityTime, onDeleteActivity, hideScheduleTime = false, onActivityCheckin, onKillCheckin, playerCheckin, checkinSkew = 0, onPlayerCheckin }: BossCardProps) {
  const { isViewer } = useAuth();
  const { currentServer } = useServer();
  const navigate = useNavigate();
  const { timezone: tz } = useUserTimezone(currentServer?.timezone);
  const [showModal, setShowModal] = useState(false);
  const [showCheckin, setShowCheckin] = useState(false);
  const [showEditSpawnModal, setShowEditSpawnModal] = useState(false);
  const [editSpawnDate, setEditSpawnDate] = useState("");
  const [showEditTimeModal, setShowEditTimeModal] = useState(false);
  const [editDateValue, setEditDateValue] = useState("");
  const [editTimeValue, setEditTimeValue] = useState("");
  const [optimisticOwner, setOptimisticOwner] = useState<string | null>(null);
  const [showPartyModal, setShowPartyModal] = useState(false);
  const [showCustomPartyModal, setShowCustomPartyModal] = useState(false);
  useEscapeKey(() => {
    setShowEditSpawnModal(false);
    setShowEditTimeModal(false);
    setShowPartyModal(false);
    setShowCustomPartyModal(false);
  });
  const [parties, setParties] = useState<StaticParty[]>([]);
  const [guilds, setGuilds] = useState<Guild[]>([]);
  // New party creation state (matches MembersView)
  const [newPartyGuildFilter, setNewPartyGuildFilter] = useState<string>("");
  const [newPartySize, setNewPartySize] = useState<number>(5);
  const [newPartyBoxes, setNewPartyBoxes] = useState<string[][]>([]);
  const [newPartyUnassignedSearch, setNewPartyUnassignedSearch] = useState("");
  const [creatingParties, setCreatingParties] = useState(false);
  const [showAllStatic, setShowAllStatic] = useState(false);
  const serverId = useServerId();
  const { data: members = [] } = useMembers();

  // Clear optimistic override once the parent prop catches up
  useEffect(() => {
    if (optimisticOwner && ownerGuildName === optimisticOwner) {
      setOptimisticOwner(null);
    }
  }, [ownerGuildName, optimisticOwner]);

  // Load parties on mount
  useEffect(() => {
    if (serverId) {
      fetchStaticParties(serverId).then(setParties).catch(() => setParties([]));
    }
  }, [serverId]);

  // Load guilds on mount
  useEffect(() => {
    if (serverId) {
      fetchGuilds(serverId).then(setGuilds).catch(() => setGuilds([]));
    }
  }, [serverId]);

  const canSetSpawn = useHasPermission("can_manage_spawns");
  const canRecordDeath = useHasPermission("can_record_death");
  const canRotateGuilds = useHasPermission("can_manage_spawns");

  const isActivity = !!activity;
  const displayOwner = optimisticOwner ?? ownerGuildName;
  const { boss, status, nextSpawn } = spawn;
  const canEdit = !isActivity && ((isViewer && viewerCanEdit) || (!isViewer && canSetSpawn)) && currentServer && !!onSetSpawnDate && (
    boss.spawn_type === "fixed_hours" && status !== "alive"
  ) && !currentServer?.isExpired;
  const canMarkDied = ((isViewer && viewerCanMarkDied) || (!isViewer && canRecordDeath)) && !currentServer?.isExpired;

  const statusConfigMap = {
    unknown: {
      bg: "bg-(--g-18181b)",
      border: "border-(--g-27272a)",
      accentBorder: "border-l-(--g-27272a)",
      badge: "text-(--g-71717a)",
      badgeText: tr("Unknown"),
      dot: "bg-(--g-a1a1aa)",
      header: "text-(--g-fafafa)",
      glow: "",
    },
    alive: {
      bg: "bg-(--g-18181b)",
      border: "border-(--g-27272a)",
      accentBorder: "border-l-(--g-27272a)",
      badge: "text-emerald-400 border-emerald-500/30",
      badgeText: tr("Alive"),
      dot: "bg-emerald-500",
      header: "text-(--g-fafafa)",
      glow: "",
    },
    countdown: {
      bg: "bg-(--g-18181b)",
      border: "border-(--g-27272a)",
      accentBorder: "border-l-(--g-27272a)",
      badge: "text-(--g-71717a)",
      badgeText: tr("Timer"),
      dot: "bg-amber-500",
      header: "text-(--g-fafafa)",
      glow: "",
    },
  } as const;

  // Detect countdown expiry so badge auto-updates to ALIVE without page interaction
  const timer = useTimer(nextSpawn);
  // An activity that has just ended keeps its card while the check-in code can be entered; the
  // countdown to its next start begins once the code entry closes.
  const codeEntry = useTimeLeft(isActivity ? playerCheckin?.expires_at : undefined, checkinSkew ?? 0);
  const codeEntryOpen = codeEntry.ms > 0;
  const effectiveStatus = (timer.isPast && status === "countdown") ? "alive" as const : status;
  // Before a scheduled activity (a siege) starts, its card has no «Finish», «Edit Time» or
  // «Check-in»; before a boss respawns, no «Mark Dead» or «Check-in». They appear once it has started
  // or respawned.
  const beforeScheduledStart = isActivity && activity!.schedule_type === "fixed_schedule" && effectiveStatus === "countdown";
  const beforeRespawn = !isActivity && effectiveStatus === "countdown";
  // One-time boss that has been killed: show "Completed"
  const isCompleted = boss.is_recurring === false && (spawn as any).deathRecord;
  const displayStatus = isCompleted ? "unknown" as const : effectiveStatus;
  const config = statusConfigMap[displayStatus];
  const isUrgent = !timer.isPast && timer.totalSeconds > 0 && timer.totalSeconds <= 300;
  const isWarning = !timer.isPast && timer.totalSeconds > 300 && timer.totalSeconds <= 3600;

  const formatDateTime = (d: Date) =>
    formatInTimezone(d, tz, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });

  return (
    <>
      <div
        onClick={() => multiMode && !isActivity && onToggleSelect?.(boss.id)}
        className={`relative h-full flex flex-col rounded-xl border ${config.border} ${config.accentBorder} border-l-2 ${config.bg} p-3 sm:p-4 transition-all duration-300 ${config.glow} backdrop-blur-sm overflow-hidden ${displayStatus === "alive" ? "boss-card-alive" : ""} ${isUrgent ? "boss-card-urgent" : isWarning ? "boss-card-warning" : ""} ${
          justKilled && !isActivity ? "animate-[fadeOut_0.4s_ease-out] scale-95 opacity-0" : ""
        } ${
          multiMode && !isActivity ? "cursor-pointer" : ""
        } hover:border-(--g-52525b) hover:-translate-y-0.5 ${
          selected && !isActivity ? "ring-1 ring-(--g-52525b) border-(--g-52525b)" : ""
        }`}
      >
        
        {multiMode && !isActivity && (
          <div className="absolute top-3 right-3 z-10">
            {selected ? (
              <CheckSquare className="w-5 h-5 text-(--g-a1a1aa) " />
            ) : (
              <Square className="w-5 h-5 text-(--g-3f3f46)" />
            )}
          </div>
        )}
        <div className="flex gap-3 sm:gap-4 relative z-[1]">
          {/* Boss image / Activity image or icon */}
          <div className="flex flex-col items-center gap-1 shrink-0">
          {isActivity ? (
            activity.image_url ? (
              <img
                src={activity.image_url}
                alt={activity.name}
                className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl object-cover border border-(--g-27272a) shrink-0"
              />
            ) : (
              <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl bg-(--g-09090b) border border-(--g-27272a) flex items-center justify-center shrink-0">
                <Calendar className="w-5 h-5 sm:w-6 sm:h-6 text-(--g-a1a1aa)" />
            </div>
            )
          ) : (
            boss.image_url ? (
              <img
                src={boss.image_url}
                alt={boss.name}
                className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl object-cover border border-(--g-27272a) shrink-0"
              />
            ) : (
            <BossImage bossName={boss.name} size="lg" />
            )
          )}
          {!isActivity && (
            <ShareableBossCard
              spawn={spawn}
              ownerGuildName={ownerGuildName}
              serverName={currentServer?.name}
            />
          )}
          </div>

          {/* Right side: all info */}
          <div className="flex-1 min-w-0 space-y-1.5">
            {/* Row 1: name + type icon + guild badge + status badge */}
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
              <h3 className={`font-bold truncate text-xs sm:text-sm tracking-wide ${displayStatus === "alive" ? "boss-name-alive text-emerald-300" : isUrgent ? "boss-name-alive text-red-400" : isWarning ? "boss-name-alive text-amber-400" : "text-(--g-fafafa)"}`}>
                {isActivity ? activity.name : boss.name}
              </h3>
              {isActivity ? (
                activity.schedule_type === "fixed_hours" ? (
                  <span title={tr("Fixed hours")}><Timer className="w-3.5 h-3.5 text-(--g-a1a1aa) shrink-0" /></span>
                ) : activity.schedule_type === "fixed_schedule" ? (
                  <span title={tr("Fixed schedule")}><Calendar className="w-3.5 h-3.5 text-(--g-a1a1aa) shrink-0" /></span>
                ) : (
                  <span title={tr("One time")}><Calendar className="w-3.5 h-3.5 text-(--g-a1a1aa) shrink-0" /></span>
                )
              ) : boss.spawn_type === "fixed_schedule" ? (
                <span title={tr("Fixed schedule")}><Repeat className="w-3.5 h-3.5 text-(--g-a1a1aa) shrink-0" /></span>
              ) : (
                <span title={tr("Fixed hours")}><Timer className="w-3.5 h-3.5 text-(--g-a1a1aa) shrink-0" /></span>
              )}
              {ownerGuildNames && ownerGuildNames.length > 0 ? (
                ownerGuildNames.map((gn, i) => {
                  const c = guildColor(gn);
                  return (
                    <span key={i} className={`flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded border shrink-0 ${c.bg} ${c.text} ${c.border}`}>
                      <Shield className="w-3 h-3" />
                      {gn}
                    </span>
                  );
                })
              ) : displayOwner && (() => { const c = guildColor(displayOwner); return (
                <span className={`flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded border shrink-0 ${c.bg} ${c.text} ${c.border}`}>
                  <Shield className="w-3 h-3" />
                  {displayOwner}
                </span>
              ); })()}
            </div>

            {/* Row 2: Activity schedule info / Boss countdown */}
            {isActivity ? (
              <div className="space-y-1">
                {codeEntryOpen ? (
                  <div className="space-y-1">
                    {!compact && (
                      <div className="flex items-baseline gap-2">
                        <span className="text-emerald-400 font-mono font-medium tabular-nums text-base tracking-tight">{codeEntry.label}</span>
                      </div>
                    )}
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className="text-emerald-400 font-mono uppercase tracking-wider">{tr("CODE ENTRY")}</span>
                      {compact && <span className="text-emerald-400 font-mono tabular-nums">{codeEntry.label}</span>}
                    </div>
                    <div className="text-[11px] text-(--g-52525b)">{tr("The countdown to the next one starts when the code entry closes")}</div>
                  </div>
                ) : nextSpawn ? (
                  <div className="space-y-1">
                    {!compact && (
                      <div className="flex items-baseline gap-2">
                        <CountdownTimer target={nextSpawn} bossName={activity.name} onUrgent={onUrgentSpawn} onCritical={onCriticalSpawn} onSpawned={onSpawned} isActivity />
                      </div>
                    )}
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className="text-(--g-71717a) font-mono uppercase tracking-wider">{status === "alive" ? tr("ACTIVE") : tr("NEXT")}</span>
                      <span className="text-(--g-a1a1aa) font-mono">{formatDateTime(nextSpawn)}</span>
                    </div>
                    {/* Recurrence / schedule info */}
                    {activity.schedule_type === "fixed_hours" && activity.duration_minutes ? (
                      <div className="text-[11px] text-(--g-52525b) font-mono">{trj("Every {v1}", { v1: activity.duration_minutes >= 60 ? `${Math.floor(activity.duration_minutes / 60)}h${activity.duration_minutes % 60 > 0 ? ` ${activity.duration_minutes % 60}m` : ""}` : `${activity.duration_minutes}m` })}</div>
                    ) : Array.isArray(activity.schedule) && activity.schedule.length > 0 ? (
                      <div className="text-[11px] text-(--g-52525b) font-mono">
                        {activity.schedule
                          .map((s: any) => {
                            const local = utcSlotToLocal(s.day, s.time, tz);
                            return `${tr(["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][local.day])} ${local.time}${slotEvery(s) > 1 ? ` ${tr("every {n} wk", { n: slotEvery(s) })}` : ""}`;
                          })
                          .join("  ·  ")}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {status !== "alive" && !hideScheduleTime && !nextSpawn && (
                  <>
                {activity.schedule_type === "fixed_hours" ? (
                    <div className="text-[11px] text-(--g-a1a1aa) font-mono">{tr("Fixed Hours")}</div>
                  ) : activity.schedule_type === "fixed_schedule" ? (
                    <div className="text-[11px] text-(--g-a1a1aa) font-mono">{tr("Fixed Schedule")}</div>
                  ) : (
                    <div className="text-[11px] text-(--g-a1a1aa) font-mono">{tr("One Time")}</div>
                  )
                }
                </>
                )}
              </div>
            ) : (
              <>
                {isCompleted ? (
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="text-(--g-71717a) font-medium">{tr("Completed")}</span>
                    <span className="text-(--g-3f3f46)">—</span>
                    <span className="text-(--g-a1a1aa) font-mono">{trj("Killed {formatDateTime}", { formatDateTime: formatDateTime(new Date(spawn.deathRecord!.death_time)) })}</span>
                  </div>
                ) : nextSpawn ? (
                  <div className="space-y-1">
                    {!compact && (
                      <div className="flex items-baseline gap-2">
                        <CountdownTimer target={nextSpawn} bossName={boss.name} onUrgent={onUrgentSpawn} onCritical={onCriticalSpawn} onSpawned={onSpawned} />
                      </div>
                    )}
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className={`font-mono uppercase tracking-wider ${status === "alive" ? "text-emerald-400" : "text-(--g-71717a)"}`}>
                        {isActivity ? (status === "alive" ? tr("ACTIVE") : tr("STARTING")) : (status === "alive" ? tr("SPAWN") : tr("SPAWNING"))}
                      </span>
                      <span className="text-(--g-a1a1aa) font-mono">{formatDateTime(nextSpawn)}</span>
                    </div>
                    {/* Respawn / schedule info */}
                    {boss.spawn_type === "fixed_schedule" && boss.schedule && Array.isArray(boss.schedule) && boss.schedule.length > 0 ? (
                      <div className="text-[11px] text-(--g-52525b) font-mono">
                        {boss.schedule
                          .map((s: any) => {
                            const local = utcSlotToLocal(s.day, s.time, tz);
                            return `${tr(["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][local.day])} ${local.time}${slotEvery(s) > 1 ? ` ${tr("every {n} wk", { n: slotEvery(s) })}` : ""}`;
                          })
                          .join("  ·  ")}
                      </div>
                    ) : boss.respawn_hours ? (
                      <div className="text-[11px] text-(--g-52525b) font-mono">{trj("+{respawn_hours}h respawn", { respawn_hours: boss.respawn_hours })}</div>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <span className="text-(--g-71717a) font-mono">{isActivity ? tr("Set start time") : tr("Set spawn time to start timer")}</span>
                  </div>
                )}

              </>
            )}
          </div>
        </div>

        {/* The card stretches to the tallest card in its row: the spare height goes here, so the
            buttons and the guild line sit at the bottom of every card */}
        <div className="flex-1" aria-hidden />

        {/* A check-in is open: the player enters the code here, on the boss they were at */}
        {!compact && !multiMode && playerCheckin && onPlayerCheckin && (
          <PlayerCheckinButton item={playerCheckin} skew={checkinSkew} onClick={onPlayerCheckin} />
        )}

        {/* Bottom action buttons — activities */}
        {!compact && !multiMode && isActivity && (onFinishActivity || onEditActivityTime) && (
          <div className="flex items-center justify-end gap-1.5 mt-3 pt-3 border-t border-(--g-ink)/[0.05] relative z-[1] flex-wrap">
            {onDeleteActivity && activity && (
              <button
                onClick={() => onDeleteActivity(activity)}
                title={tr("Delete activity")}
                aria-label={tr("Delete activity")}
                className="mr-auto flex items-center justify-center p-1.5 rounded-lg border border-transparent text-(--g-52525b) hover:text-[#f87171] hover:bg-red-950/30 hover:border-red-900/40 active:scale-95 transition-all duration-200"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
            {onEditActivityTime && (activity?.schedule_type === "fixed_schedule" ? !beforeScheduledStart : displayStatus !== "alive") && ((isViewer && viewerCanEdit) || (!isViewer && canSetSpawn)) && !currentServer?.isExpired && (
              <button
                onClick={() => {
                  // Default to the current next start time (in user's timezone)
                  const defaultDate = nextSpawn ?? new Date();
                  const dateStr = defaultDate.toLocaleDateString('en-CA', { timeZone: tz });
                  const timeStr = defaultDate.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
                  setEditTimeValue(timeStr);
                  setEditDateValue(dateStr);
                  setShowEditTimeModal(true);
                }}
                className="flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-(--g-fafafa) text-[11px] font-medium hover:bg-(--g-27272a) active:scale-95 transition-all duration-200 whitespace-nowrap"
              >
                <Pencil className="w-3 h-3" />{tr("Edit Time")}</button>
            )}
            {onFinishActivity && ((isViewer && viewerCanMarkDied) || (!isViewer && canRecordDeath)) && !currentServer?.isExpired && (
            <button
                onClick={() => { setShowPartyModal(true); setShowAllStatic(false); }}
                className={`flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium active:scale-95 transition-all duration-200 whitespace-nowrap relative ${parties.some(p => p.activity_id === activity?.id) ? "bg-emerald-900/20 border-emerald-800/50 text-emerald-400" : "bg-(--g-18181b) border-(--g-27272a) text-(--g-a1a1aa) hover:bg-(--g-27272a) hover:text-(--g-fafafa)"}`}
              >
                {parties.some(p => p.activity_id === activity?.id) ? (
                  <CheckCircle className="w-3 h-3" />
                ) : (
                  <Users className="w-3 h-3" />
                )}{tr("Party")}</button>
            )}
            {onActivityCheckin && !beforeScheduledStart && !isViewer && canRecordDeath && !currentServer?.isExpired && (
            <button
              onClick={() => onActivityCheckin(activity!.id)}
              title={tr("Open a check-in code for this activity")}
              className="flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-emerald-400 text-[11px] font-medium hover:bg-(--g-27272a) active:scale-95 transition-all duration-200 whitespace-nowrap"
            >
              <KeyRound className="w-3 h-3" />
              {tr("Check-in")}
            </button>
            )}
            {onFinishActivity && !beforeScheduledStart && ((isViewer && viewerCanMarkDied) || (!isViewer && canRecordDeath)) && !currentServer?.isExpired && (
            <button
              onClick={() => setShowModal(true)}
              className="flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-(--g-fafafa) text-[11px] font-medium hover:bg-(--g-27272a) active:scale-95 transition-all duration-200 whitespace-nowrap"
            >
              <CheckCircle className="w-3 h-3" />{tr("Finish")}</button>
            )}
          </div>
        )}

        {/* Bottom action buttons — bosses only */}
        {!compact && !multiMode && !isActivity && (canEdit || canMarkDied) && (
          <div className="flex items-center justify-end gap-1.5 mt-3 pt-3 border-t border-(--g-ink)/[0.05] relative z-[1] flex-wrap">
            {canEdit && status !== "unknown" && (
              <button
                onClick={() => {
                  const d = nextSpawn || new Date();
                  // Format in server timezone for datetime-local input (matching bot's editkilltime)
                  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
                  const local = `${parts.find(p => p.type === "year")?.value}-${parts.find(p => p.type === "month")?.value}-${parts.find(p => p.type === "day")?.value}T${parts.find(p => p.type === "hour")?.value}:${parts.find(p => p.type === "minute")?.value}`;
                  setEditSpawnDate(local);
                  setShowEditSpawnModal(true);
                }}
                className="flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-(--g-fafafa) text-[11px] font-medium hover:bg-(--g-27272a) active:scale-95 transition-all duration-200 whitespace-nowrap"
              >
                <Pencil className="w-3 h-3" />{tr("Edit Spawn")}</button>
            )}
            {canMarkDied && status !== "unknown" && (
            <button
                onClick={() => { setShowPartyModal(true); setShowAllStatic(false); }}
                className={`flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium active:scale-95 transition-all duration-200 whitespace-nowrap relative ${parties.some(p => p.boss_id === boss.id) ? "bg-emerald-900/20 border-emerald-800/50 text-emerald-400" : "bg-(--g-18181b) border-(--g-27272a) text-(--g-a1a1aa) hover:bg-(--g-27272a) hover:text-(--g-fafafa)"}`}
              >
                {parties.some(p => p.boss_id === boss.id) ? (
                  <CheckCircle className="w-3 h-3" />
                ) : (
                  <Users className="w-3 h-3" />
                )}{tr("Party")}</button>
            )}
            {!isViewer && canMarkDied && spawn.deathRecord && !beforeRespawn && (
            <button
              onClick={() => setShowCheckin(true)}
              title={tr("Open a check-in code for the last kill")}
              className="flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-emerald-400 text-[11px] font-medium hover:bg-(--g-27272a) active:scale-95 transition-all duration-200 whitespace-nowrap"
            >
              <KeyRound className="w-3 h-3" />
              {tr("Check-in")}
            </button>
            )}
            {canMarkDied && !beforeRespawn && (
            <button
              onClick={() => setShowModal(true)}
              className="flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-(--g-fafafa) text-[11px] font-medium hover:bg-(--g-27272a) active:scale-95 transition-all duration-200 whitespace-nowrap"
            >
              <Skull className="w-3 h-3" />{tr("Mark Dead")}</button>
            )}
          </div>
        )}

        {/* No guild assigned — bosses only */}
        {!compact && !multiMode && !isViewer && !isActivity && !hasGuilds && canRotateGuilds && (
          <div className="mt-2 pt-2 border-t border-(--g-ink)/[0.05] relative z-[1]">
            <span className="text-[11px] text-(--g-71717a) font-mono uppercase tracking-wider">{tr("Guild")}</span>
            <div className="flex items-center gap-1 mt-1.5">
              <button
                onClick={() => navigate(`/server-settings?tab=boss-guilds`)}
                className="flex-1 text-center px-2 py-1 rounded text-[11px] font-semibold border border-dashed border-(--g-3f3f46) text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:border-(--g-52525b) hover:bg-(--g-27272a) transition"
              >
                <span className="flex items-center justify-center gap-1">
                  <Shield className="w-3 h-3" />{tr("Assign Guild")}</span>
              </button>
            </div>
          </div>
        )}
        {/* Placeholder — bosses with no guilds, no permission (keeps card height consistent) */}
        {!compact && !multiMode && !isViewer && !isActivity && !hasGuilds && !canRotateGuilds && (
          <div className="mt-2 pt-2 border-t border-(--g-ink)/[0.05] relative z-[1]">
            <span className="text-[11px] text-(--g-3f3f46) font-mono uppercase tracking-wider">{tr("Guild")}</span>
            <div className="flex items-center gap-1 mt-1.5">
              <span className="flex-1 text-center px-2 py-1 rounded text-[11px] font-semibold text-(--g-3f3f46)">—</span>
            </div>
          </div>
        )}

        {/* No guild assigned — activities */}
        {!compact && !multiMode && !isViewer && isActivity && !hasGuilds && canRotateGuilds && (
          <div className="mt-2 pt-2 border-t border-(--g-ink)/[0.05] relative z-[1]">
            <span className="text-[11px] text-(--g-71717a) font-mono uppercase tracking-wider">{tr("Guild")}</span>
            <div className="flex items-center gap-1 mt-1.5">
              <button
                onClick={() => navigate(`/server-settings?tab=activity-guilds`)}
                className="flex-1 text-center px-2 py-1 rounded text-[11px] font-semibold border border-dashed border-(--g-3f3f46) text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:border-(--g-52525b) hover:bg-(--g-27272a) transition"
              >
                <span className="flex items-center justify-center gap-1">
                  <Shield className="w-3 h-3" />{tr("Assign Guild")}</span>
              </button>
            </div>
          </div>
        )}
        {/* Placeholder — activities with no guilds, no permission */}
        {!compact && !multiMode && !isViewer && isActivity && !hasGuilds && !canRotateGuilds && (
          <div className="mt-2 pt-2 border-t border-(--g-ink)/[0.05] relative z-[1]">
            <span className="text-[11px] text-(--g-3f3f46) font-mono uppercase tracking-wider">{tr("Guild")}</span>
            <div className="flex items-center gap-1 mt-1.5">
              <span className="flex-1 text-center px-2 py-1 rounded text-[11px] font-semibold text-(--g-3f3f46)">—</span>
            </div>
          </div>
        )}

        {/* Rotation guild row — activities */}
        {!compact && !multiMode && !isViewer && isActivity && rotationGuilds && rotationGuilds.length > 0 && (
          <div className="mt-2 pt-2 border-t border-(--g-ink)/[0.05] relative z-[1]">
            <span className="text-[11px] text-(--g-71717a) font-mono uppercase tracking-wider">{trj("Rotation {v1}", { v1: rotationMode ? `· ${tr(rotationMode)}` : "" })}</span>
            <div className="flex items-center gap-1 mt-1.5 flex-wrap">
              {rotationGuilds.map((g, i) => {
                const isCurrent = i === rotationCurrentIndex;
                return (
                  <div
                    key={i}
                    className={`flex-1 text-center px-2 py-1 rounded text-[11px] font-semibold border ${isCurrent ? `${g.color.bg} ${g.color.text} ${g.color.border} shadow-sm` : "bg-(--g-18181b) border-(--g-27272a) text-(--g-52525b)"}`}
                  >
                    {g.name}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Rotation guild row — bosses only */}
        {!compact && !multiMode && !isViewer && !isActivity && rotationGuilds && rotationGuilds.length > 0 && canRotateGuilds && (
          <div className="mt-2 pt-2 border-t border-(--g-ink)/[0.05] relative z-[1]">
            <span className="text-[11px] text-(--g-71717a) font-mono uppercase tracking-wider">{trj("Rotation {v1}", { v1: rotationMode ? `· ${tr(rotationMode)}` : "" })}</span>
            <div className="flex items-center gap-1 mt-1.5 flex-wrap">
              {rotationGuilds.map((g, i) => {
                const isCurrent = i === rotationCurrentIndex;
                return (
                  <button
                    key={i}
                    onClick={(e) => { e.stopPropagation(); setOptimisticOwner(g.name); onSetRotation?.(i); }}
                    className={`flex-1 text-center px-2 py-1 rounded text-[11px] font-semibold border transition-all duration-200 hover:scale-105 active:scale-95 ${
                      isCurrent
                        ? `${g.color.bg} ${g.color.text} ${g.color.border} shadow-sm`
                        : "bg-(--g-18181b) border-(--g-27272a) text-(--g-52525b) hover:text-(--g-a1a1aa) hover:border-(--g-3f3f46)"
                    }`}
                    title={isCurrent ? tr("Current: {name}", { name: g.name }) : tr("Set rotation to {name}", { name: g.name })}
                  >
                    {g.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {showCheckin && spawn.deathRecord && (
        <CheckinCodeModal
          target={{ kind: "kill", deathRecordId: spawn.deathRecord.id }}
          title={boss.name}
          time={spawn.deathRecord.death_time}
          onClose={() => setShowCheckin(false)}
        />
      )}

      {showModal && (
        <DeathRecordModal
          boss={boss}
          isActivity={isActivity}
          activityName={activity?.name}
          ownerGuildId={ownerGuildId}
          onClose={() => setShowModal(false)}
          onCheckin={onKillCheckin && !isViewer ? (dt, settings) => {
            setShowModal(false);
            onKillCheckin(isActivity ? activity!.id : boss.id, dt, settings);
          } : undefined}
          onSubmit={(dt, imgs, ids, names, partyLeaders, scanResults) => {
            if (isActivity && onRecordEnd) {
              onRecordEnd(activity!.id, dt, imgs, ids, names, scanResults);
            } else if (onRecordDeath) {
              onRecordDeath(boss.id, dt, imgs, ids, names, partyLeaders, scanResults);
            }
            setShowModal(false);
          }}
        />
      )}

      {/* Create Party Builder Modal — drag & drop, mirrors MembersView parties tab */}
      {showCustomPartyModal && (() => {
        // Filtered unassigned members
        const filteredMembers = members.filter(m => {
          if (newPartyGuildFilter && m.guild_id !== newPartyGuildFilter) return false;
          return !newPartyBoxes.some(box => box.includes(m.id));
        });
        const searchedMembers = filteredMembers.filter(m =>
          !newPartyUnassignedSearch || m.name.toLowerCase().includes(newPartyUnassignedSearch.toLowerCase())
        );

        const handleGenerateBoxes = () => {
          const filtered = members.filter(m => !newPartyGuildFilter || m.guild_id === newPartyGuildFilter);
          const count = Math.max(1, Math.ceil(filtered.length / Math.max(1, newPartySize)));
          setNewPartyBoxes(Array.from({ length: count }, () => []));
        };

        const handleDropInSlot = (boxIndex: number, slotIndex: number, memberId: string) => {
          setNewPartyBoxes(prev => {
            const boxes = [...prev];
            const cleaned = boxes.map(box => box.filter(id => id !== memberId));
            const target = [...(cleaned[boxIndex] ?? [])];
            target.splice(slotIndex, 0, memberId);
            cleaned[boxIndex] = target.slice(0, newPartySize);
            return cleaned;
          });
        };

        const handleDropUnassigned = (memberId: string) => {
          setNewPartyBoxes(prev => prev.map(box => box.filter(id => id !== memberId)));
        };

        const handleAutoAssign = (memberId: string) => {
          setNewPartyBoxes(prev => {
            const boxes = [...prev];
            for (let i = 0; i < boxes.length; i++) {
              if (boxes[i].length < newPartySize && !boxes[i].includes(memberId)) {
                const next = boxes.map(box => box.filter(id => id !== memberId));
                next[i] = [...next[i], memberId];
                return next;
              }
            }
            return prev;
          });
        };

        const handleSaveParties = async () => {
          setCreatingParties(true);
          try {
            for (let i = 0; i < newPartyBoxes.length; i++) {
              const box = newPartyBoxes[i];
              if (box.length === 0) continue;
              const guildId = newPartyGuildFilter || null;
              // Compute actual guild names from the members in this box
              const boxGuildNames = [...new Set(box
                .map(mid => members.find(m => m.id === mid)?.guild_id)
                .filter(Boolean)
                .map(gid => guilds.find(g => g.id === gid)?.name)
                .filter(Boolean))]
                .join(", ");
              const partyId = await createParty(
                isActivity ? `${activity!.name} Party ${i + 1}` : `${boss.name} Party ${i + 1}`,
                guildId,
                isActivity ? null : boss.id,
                isActivity ? activity!.id : null,
                isActivity ? activity!.name : boss.name,
                isActivity ? activity!.name : null,
                boxGuildNames || undefined
              );
              for (const memberId of box) {
                const m = members.find(mem => mem.id === memberId);
                await addMemberToParty(partyId, memberId, serverId, m?.name).catch(() => {});
              }
            }
            // Refresh parties list
            if (serverId) {
              const updated = await fetchStaticParties(serverId);
              setParties(updated);
            }
            setShowCustomPartyModal(false);
            setNewPartyBoxes([]);
          } catch (err) { console.error("[BossCard] custom party save failed:", err); }
          setCreatingParties(false);
        };

        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2">
          <div className="absolute inset-0 bg-black/60" onClick={() => { setShowCustomPartyModal(false); setNewPartyBoxes([]); }} />
          <div className="relative bg-(--g-18181b) border border-(--g-27272a) rounded-xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl">
            {/* Header */}
            <div className="flex items-center justify-between p-4 border-b border-(--g-27272a) shrink-0">
              <div>
                <h3 className="text-sm font-semibold text-(--g-fafafa)">{trj("Create Parties for {v1}", { v1: isActivity ? activity?.name : boss.name })}</h3>
                <p className="text-[11px] text-(--g-71717a)">{tr("Drag members into party boxes, then save to assign")}</p>
              </div>
              <button onClick={() => { setShowCustomPartyModal(false); setNewPartyBoxes([]); }} className="p-1.5 rounded-lg text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Controls */}
            <div className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-(--g-27272a) shrink-0">
              {guilds.length > 0 && (
                <select value={newPartyGuildFilter} onChange={(e) => { setNewPartyGuildFilter(e.target.value); setNewPartyBoxes([]); }}
                  className="px-2 py-1.5 bg-(--g-09090b) border border-(--g-27272a) rounded-lg text-xs text-(--g-a1a1aa) outline-none focus:border-(--g-52525b)">
                  <option value="">{tr("All guilds")}</option>
                  {guilds.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
              )}
              <label className="flex items-center gap-1.5 text-xs text-(--g-a1a1aa)">{tr("Party size:")}<input type="number" value={newPartySize} onChange={(e) => setNewPartySize(Math.max(1, Number(e.target.value) || 1))}
                  min={1} className="w-16 px-2 py-1.5 bg-(--g-09090b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) text-xs text-center focus:outline-none focus:border-(--g-52525b)" />
              </label>
              <button onClick={handleGenerateBoxes}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition">{tr("Generate Boxes")}</button>
              {newPartyBoxes.length > 0 && (
                <button onClick={handleSaveParties} disabled={creatingParties}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#22c55e] text-(--g-09090b) hover:bg-[#16a34a] disabled:opacity-50 transition ml-auto">
                  {creatingParties ? tr("Saving…") : tr("Save & Assign to {name}", { name: boss.name })}
                </button>
              )}
            </div>

            {/* Body: drag & drop area */}
            <div className="flex-1 overflow-y-auto p-4">
              {newPartyBoxes.length === 0 ? (
                <p className="text-xs text-(--g-52525b) text-center py-12">{tr("Select a guild (optional), set party size, then click \"Generate Boxes\" to start.")}</p>
              ) : (
                <div className="flex gap-4 h-full">
                  {/* Left: Unassigned */}
                  <div className="w-56 shrink-0 rounded-lg border border-dashed border-(--g-3f3f46) bg-(--g-09090b)/50 p-2 space-y-1 self-start"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); const mid = e.dataTransfer.getData("text/plain"); if (mid) handleDropUnassigned(mid); }}>
                    <p className="text-[11px] text-(--g-52525b) uppercase tracking-wider px-2 py-1">{trj("Unassigned ({length})", { length: filteredMembers.length })}</p>
                    <div className="px-1">
                      <input type="text" value={newPartyUnassignedSearch} onChange={(e) => setNewPartyUnassignedSearch(e.target.value)}
                        placeholder={tr("Search...")} className="w-full px-2 py-1 bg-(--g-09090b) border border-(--g-27272a) rounded text-[11px] text-(--g-fafafa) placeholder-(--g-52525b) focus:outline-none focus:border-(--g-52525b)" />
                    </div>
                    {searchedMembers.length === 0 ? (
                      <p className="text-[11px] text-(--g-3f3f46) text-center py-4">{tr("All members placed")}</p>
                    ) : (
                      searchedMembers.map(m => {
                        const g = guilds.find(g => g.id === m.guild_id);
                        const c = g ? guildColor(g.name) : null;
                        return (
                          <div key={m.id} draggable
                            onDragStart={(e) => { e.dataTransfer.setData("text/plain", m.id); e.dataTransfer.effectAllowed = "move"; }}
                            onDoubleClick={() => handleAutoAssign(m.id)}
                            className="flex items-center gap-2 px-2 py-1.5 rounded bg-(--g-18181b) border border-(--g-27272a) text-xs text-(--g-d4d4d8) cursor-grab active:cursor-grabbing hover:border-(--g-52525b) transition">
                            <span className="w-5 h-5 rounded bg-(--g-09090b) flex items-center justify-center text-[11px] text-(--g-71717a) font-bold shrink-0">{m.name.charAt(0)}</span>
                            <span className="truncate flex-1">{m.name}</span>
                            {g && c && (
                              <span className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] border ${c.bg} ${c.text} ${c.border}`}>
                                <Shield className="w-2.5 h-2.5" />{g.name}
                              </span>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Right: Party boxes */}
                  <div className="flex-1 flex flex-wrap gap-2 items-start content-start">
                    {newPartyBoxes.map((box, i) => {
                      const boxMembers = box.map(id => members.find(m => m.id === id)).filter(Boolean) as Member[];
                      const slots: (Member | null)[] = Array.from({ length: newPartySize }, (_, s) => boxMembers[s] ?? null);
                      return (
                        <div key={i} className="w-[180px] shrink-0 rounded-lg border border-(--g-27272a) bg-(--g-18181b)/30 p-2 space-y-0.5">
                          <p className="text-[11px] text-(--g-52525b) uppercase tracking-wider px-1 flex items-center justify-between">
                            <span>{trj("Party {v1}", { v1: i + 1 })}{" "}<span className="text-(--g-3f3f46)">({box.length}/{newPartySize})</span></span>
                            {box.length > 0 && (
                              <button onClick={() => setNewPartyBoxes(prev => { const b = [...prev]; b[i] = []; return b; })}
                                className="text-(--g-52525b) hover:text-[#f87171] transition" title={tr("Clear")}>
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </p>
                          {slots.map((m, s) =>
                            m ? (() => {
                              const g = guilds.find(g => g.id === m.guild_id);
                              const c = g ? guildColor(g.name) : null;
                              return (
                                <div key={m.id} draggable
                                  onDragStart={(e) => { e.dataTransfer.setData("text/plain", m.id); e.dataTransfer.effectAllowed = "move"; }}
                                  onDragOver={(e) => e.preventDefault()}
                                  onDrop={(e) => { e.preventDefault(); e.stopPropagation(); const mid = e.dataTransfer.getData("text/plain"); if (mid) handleDropInSlot(i, s, mid); }}
                                  className="flex items-center gap-1.5 px-2 py-1 rounded bg-(--g-09090b) border border-(--g-27272a) text-xs text-(--g-d4d4d8) group cursor-grab active:cursor-grabbing">
                                  <span className="w-4 h-4 rounded bg-(--g-18181b) flex items-center justify-center text-[11px] text-(--g-71717a) font-bold shrink-0">{m.name.charAt(0)}</span>
                                  <span className="truncate flex-1">{m.name}</span>
                                  {g && c && (
                                    <span className={`shrink-0 inline-flex items-center gap-0.5 px-1 py-0 rounded text-[8px] border ${c.bg} ${c.text} ${c.border}`}>
                                      <Shield className="w-2 h-2" />{g.name}
                                    </span>
                                  )}
                                  <button onClick={() => setNewPartyBoxes(prev => { const b = [...prev]; b[i] = b[i].filter(id => id !== m.id); return b; })}
                                    className="opacity-0 group-hover:opacity-100 text-(--g-52525b) hover:text-[#f87171] transition">
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              );
                            })() : (
                              <div key={`empty-${s}`}
                                className="flex items-center justify-center px-2 py-2 rounded border border-dashed border-(--g-3f3f46) text-[11px] text-(--g-52525b) min-h-[28px]"
                                onDragOver={(e) => e.preventDefault()}
                                onDrop={(e) => { e.preventDefault(); const mid = e.dataTransfer.getData("text/plain"); if (mid) handleDropInSlot(i, s, mid); }}>
                                <span className="text-(--g-27272a)">{tr("Drop slot")}</span>
                              </div>
                            )
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {showEditSpawnModal && !isActivity && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowEditSpawnModal(false)} />
          <div className="relative bg-(--g-11161e) border border-(--g-27272a) rounded-xl p-6 w-full max-w-sm shadow-2xl shadow-black/40 backdrop-blur-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-(--g-fafafa)">{tr("Edit Spawn Time")}</h3>
              <button onClick={() => setShowEditSpawnModal(false)} className="p-1 rounded-md text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-(--g-a1a1aa) mb-3">{tr("Set a new spawn time for")}{" "}<span className="text-(--g-fafafa) font-medium">{boss.name}</span>
            </p>
            <input
              type="datetime-local"
              value={editSpawnDate}
              onChange={(e) => setEditSpawnDate(e.target.value)}
              className="w-full bg-(--g-18181b) border border-(--g-27272a) rounded-xl px-3 py-2.5 text-sm text-(--g-fafafa) outline-none focus:border-(--g-52525b) focus:ring-1 focus:ring-(--g-27272a) transition-all duration-200 mb-4"
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowEditSpawnModal(false)}
                className="px-4 py-2 rounded-lg text-sm text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition"
              >{tr("Cancel")}</button>
              <button
                onClick={() => {
                  if (editSpawnDate && onSetSpawnDate) {
                    const [datePart, timePart] = editSpawnDate.split("T");
                    const [y, m, d] = datePart.split("-").map(Number);
                    const [hh, mm] = timePart.split(":").map(Number);
                    // Convert local server time to UTC (matching bot's editkilltime logic)
                    const noonUtc = Date.UTC(y, m - 1, d, 12, 0, 0);
                    const noonLocal = new Intl.DateTimeFormat("en-US" /* fixed: parsed below */, { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(noonUtc));
                    const [noonH] = noonLocal.split(":").map(Number);
                    let tzOffsetH = noonH - 12;
                    if (tzOffsetH > 12) tzOffsetH -= 24;
                    if (tzOffsetH < -12) tzOffsetH += 24;
                    const utcDate = new Date(Date.UTC(y, m - 1, d, hh - tzOffsetH, mm));
                    localStorage.setItem(`alert-urgent-${boss.name}-${utcDate.getTime()}`, "1");
                    localStorage.setItem(`alert-critical-${boss.name}-${utcDate.getTime()}`, "1");
                    onSetSpawnDate(boss.id, utcDate);
                  }
                  setShowEditSpawnModal(false);
                }}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-(--g-fafafa) hover:bg-(--g-e4e4e7) text-(--g-09090b) transition"
              >{tr("Save")}</button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Activity Time modal */}
      {showEditTimeModal && isActivity && onEditActivityTime && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowEditTimeModal(false)} />
          <div className="relative bg-(--g-11161e) border border-(--g-27272a) rounded-xl p-6 w-full max-w-sm shadow-2xl shadow-black/40 backdrop-blur-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-(--g-fafafa)">{tr("Edit Time")}</h3>
              <button onClick={() => setShowEditTimeModal(false)} className="p-1 rounded-md text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-(--g-a1a1aa) mb-3">{tr("Set the next start date & time for")}{" "}<span className="text-(--g-fafafa) font-medium">{activity.name}</span>
            </p>
            <div className="flex gap-2 mb-4">
              <input
                type="date"
                value={editDateValue}
                onChange={(e) => setEditDateValue(e.target.value)}
                min={new Date().toLocaleDateString('en-CA', { timeZone: tz })}
                className="flex-1 bg-(--g-18181b) border border-(--g-27272a) rounded-xl px-3 py-2.5 text-sm text-(--g-fafafa) outline-none focus:border-(--g-52525b) focus:ring-1 focus:ring-(--g-27272a) transition-all duration-200 [color-scheme:dark] [&::-webkit-calendar-picker-indicator]:!invert [&::-webkit-calendar-picker-indicator]:brightness-0"
                autoFocus
              />
              <input
                type="time"
                value={editTimeValue}
                onChange={(e) => setEditTimeValue(e.target.value)}
                min={editDateValue === new Date().toLocaleDateString('en-CA', { timeZone: tz }) ? new Date().toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }) : undefined}
                className="flex-1 bg-(--g-18181b) border border-(--g-27272a) rounded-xl px-3 py-2.5 text-sm text-(--g-fafafa) outline-none focus:border-(--g-52525b) focus:ring-1 focus:ring-(--g-27272a) transition-all duration-200 [color-scheme:dark] [&::-webkit-calendar-picker-indicator]:!invert [&::-webkit-calendar-picker-indicator]:brightness-0"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowEditTimeModal(false)}
                className="px-4 py-2 rounded-lg text-sm text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition"
              >{tr("Cancel")}</button>
              <button
                onClick={() => {
                  if (editDateValue && editTimeValue) {
                    onEditActivityTime(activity.id, editDateValue, editTimeValue);
                  }
                  setShowEditTimeModal(false);
                }}
                disabled={!editDateValue || !editTimeValue}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-(--g-fafafa) hover:bg-(--g-e4e4e7) text-(--g-09090b) transition disabled:opacity-40 disabled:cursor-not-allowed"
              >{tr("Save")}</button>
            </div>
          </div>
        </div>
      )}

      {/* Party Assignment Modal */}
      {showPartyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowPartyModal(false)} />
          <div className="relative bg-(--g-18181b) border border-(--g-27272a) rounded-xl w-full max-w-md max-h-[80vh] overflow-hidden flex flex-col shadow-2xl">
            {/* Header */}
            <div className="flex items-center justify-between p-4 border-b border-(--g-27272a) shrink-0">
              <div>
                <h3 className="text-sm font-semibold text-(--g-fafafa)">{tr("Party Assignment")}</h3>
                <p className="text-[11px] text-(--g-71717a)">{isActivity ? activity?.name : boss.name}</p>
              </div>
              <button onClick={() => setShowPartyModal(false)} className="p-1.5 rounded-lg text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Party list */}
            <div className="flex-1 overflow-y-auto p-4">
              {(() => {
                const linked = parties.filter(p => isActivity ? p.activity_id === activity?.id : p.boss_id === boss.id);
                const nonEmpty = parties.filter(p => p.member_ids.length > 0);

                // If this boss has custom parties AND user hasn't toggled to show all
                if (linked.length > 0 && !showAllStatic) {
                  const renderParty = (party: StaticParty) => {
                    const partyMembers = party.member_ids.map(id => members.find(m => m.id === id)).filter(Boolean) as Member[];
                    const g = party.guild_name ? { name: party.guild_name } : null;
                    const c = g ? guildColor(g.name) : null;
                    // Compute unique guilds from party members
                    const memberGuilds = [...new Set(partyMembers.map(m => m.guild_id).filter(Boolean))];
                    const memberGuildNames = memberGuilds
                      .map(gid => guilds.find(g => g.id === gid)?.name)
                      .filter(Boolean) as string[];
                    return (
                      <div key={party.id} className="rounded-lg border border-emerald-800/50 bg-emerald-900/10 p-2.5">
                        <div className="flex items-center justify-between mb-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <CheckCircle className="w-3 h-3 text-emerald-400 shrink-0" />
                            <span className="text-[11px] font-medium text-(--g-fafafa) truncate">{party.name}</span>
                            {memberGuildNames.length === 1 ? (
                              <span className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] border ${guildColor(memberGuildNames[0]).bg} ${guildColor(memberGuildNames[0]).text} ${guildColor(memberGuildNames[0]).border}`}>
                                <Shield className="w-2.5 h-2.5" />{memberGuildNames[0]}
                              </span>
                            ) : memberGuildNames.length > 1 ? (
                              <span className="shrink-0 text-[11px] text-(--g-71717a)">({memberGuildNames.join(", ")})</span>
                            ) : g && c ? (
                              <span className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] border ${c.bg} ${c.text} ${c.border}`}>
                                <Shield className="w-2.5 h-2.5" />{g.name}
                              </span>
                            ) : null}
                          </div>
                          <span className="text-[11px] text-(--g-52525b) shrink-0 ml-1">{partyMembers.length}</span>
                        </div>
                        {partyMembers.length > 0 ? (
                          <div className="flex flex-wrap gap-1 mb-1.5">
                            {partyMembers.map(m => (
                              <span key={m.id} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-(--g-18181b) border border-(--g-27272a) text-[11px] text-(--g-d4d4d8)">
                                <span className="w-3.5 h-3.5 rounded bg-(--g-09090b) flex items-center justify-center text-[11px] text-(--g-71717a) font-bold">{m.name.charAt(0)}</span>
                                {m.name}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[11px] text-(--g-3f3f46) mb-1.5">{tr("Empty party")}</p>
                        )}
                        <button
                          onClick={async () => {
                            const { unlinkParty } = await import("@/entities");
                            await unlinkParty(party.id, serverId ?? undefined, party.name, party.guild_name ?? undefined, boss.name).catch(() => {});
                            setParties(prev => prev.map(p => p.id === party.id ? { ...p, boss_id: null } : p));
                          }}
                          className="w-full text-center px-2 py-1 text-[11px] text-(--g-71717a) hover:text-[#f87171] rounded hover:bg-(--g-27272a) transition">{trj("Unlink from {name}", { name: boss.name })}</button>
                      </div>
                    );
                  };

                  return (
                    <div className="space-y-2">
                      <p className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{trj("Custom parties for {name} ({length})", { name: boss.name, length: linked.length })}</p>
                      {linked.map(renderParty)}
                      <button
                        onClick={() => setShowAllStatic(true)}
                        className="w-full mt-3 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-(--g-3f3f46) text-[11px] text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:border-(--g-52525b) hover:bg-(--g-27272a) transition">
                        <Shield className="w-3 h-3" />{tr("View all static parties")}</button>
                    </div>
                  );
                }

                // Show static party list (or reset toggle when modal reopens)
                // Reset toggle when no linked parties
                if (linked.length === 0 && showAllStatic) {
                  // This will be caught on next render
                }

                if (nonEmpty.length === 0) {
                  return (
                    <div className="space-y-3">
                      <p className="text-xs text-(--g-52525b) text-center py-8">{tr("No parties yet. Create one in the Members → Parties tab.")}</p>
                      {linked.length > 0 && (
                        <button onClick={() => setShowAllStatic(false)}
                          className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-(--g-3f3f46) text-[11px] text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:border-(--g-52525b) hover:bg-(--g-27272a) transition">{tr("Back to custom parties")}</button>
                      )}
                    </div>
                  );
                }

                // Group by guild_name
                const grouped: Record<string, StaticParty[]> = {};
                for (const p of nonEmpty) {
                  const key = p.guild_name || "Other";
                  if (!grouped[key]) grouped[key] = [];
                  grouped[key].push(p);
                }
                const guildKeys = Object.keys(grouped);

                const renderStaticParty = (party: StaticParty) => {
                  const isLinked = isActivity
                    ? party.activity_id === activity?.id
                    : party.boss_id === boss.id;
                  const partyMembers = party.member_ids.map(id => members.find(m => m.id === id)).filter(Boolean) as Member[];
                  const g = party.guild_name ? { name: party.guild_name } : null;
                  const c = g ? guildColor(g.name) : null;
                  // Compute unique guilds from party members
                  const memberGuilds = [...new Set(partyMembers.map(m => m.guild_id).filter(Boolean))];
                  const memberGuildNames = memberGuilds
                    .map(gid => guilds.find(g => g.id === gid)?.name)
                    .filter(Boolean) as string[];
                  return (
                    <div key={party.id} className={`rounded-lg border p-2.5 transition ${isLinked ? "border-emerald-800/50 bg-emerald-900/10" : "border-(--g-27272a) bg-(--g-09090b)/50"}`}>
                      <div className="flex items-center justify-between mb-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {isLinked && <CheckCircle className="w-3 h-3 text-emerald-400 shrink-0" />}
                          <span className="text-[11px] font-medium text-(--g-fafafa) truncate">{party.name}</span>
                          {memberGuildNames.length === 1 ? (
                            <span className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] border ${guildColor(memberGuildNames[0]).bg} ${guildColor(memberGuildNames[0]).text} ${guildColor(memberGuildNames[0]).border}`}>
                              <Shield className="w-2.5 h-2.5" />{memberGuildNames[0]}
                            </span>
                          ) : memberGuildNames.length > 1 ? (
                            <span className="shrink-0 text-[11px] text-(--g-71717a)">({memberGuildNames.join(", ")})</span>
                          ) : g && c ? (
                            <span className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] border ${c.bg} ${c.text} ${c.border}`}>
                              <Shield className="w-2.5 h-2.5" />{g.name}
                            </span>
                          ) : null}
                        </div>
                        <span className="text-[11px] text-(--g-52525b) shrink-0 ml-1">{partyMembers.length}</span>
                      </div>
                      <div className="flex flex-wrap gap-1 mb-1.5">
                        {partyMembers.map(m => (
                          <span key={m.id} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-(--g-18181b) border border-(--g-27272a) text-[11px] text-(--g-d4d4d8)">
                            <span className="w-3.5 h-3.5 rounded bg-(--g-09090b) flex items-center justify-center text-[11px] text-(--g-71717a) font-bold">{m.name.charAt(0)}</span>
                            {m.name}
                          </span>
                        ))}
                      </div>
                      {isLinked ? (
                        <button
                          onClick={async () => {
                            const { unlinkParty } = await import("@/entities");
                            await unlinkParty(party.id, serverId ?? undefined, party.name, party.guild_name ?? undefined, isActivity ? activity?.name : boss.name).catch(() => {});
                            setParties(prev => prev.map(p => p.id === party.id ? { ...p, boss_id: null, activity_id: null } : p));
                          }}
                          className="w-full text-center px-2 py-1 text-[11px] text-(--g-71717a) hover:text-[#f87171] rounded hover:bg-(--g-27272a) transition">{tr("Unlink")}</button>
                      ) : (
                        <button
                          onClick={async () => {
                            if (!serverId) return;
                            if (isActivity && activity) {
                              await assignPartyToActivity(party.id, activity.id, serverId ?? undefined, party.name, activity.name, party.guild_name ?? undefined).catch(() => {});
                              setParties(prev => prev.map(p => p.id === party.id ? { ...p, activity_id: activity.id, activity_name: activity.name } : p));
                            } else {
                              await assignPartyToBoss(party.id, boss.id, serverId ?? undefined, party.name, boss.name, party.guild_name ?? undefined).catch(() => {});
                              setParties(prev => prev.map(p => p.id === party.id ? { ...p, boss_id: boss.id, boss_name: boss.name } : p));
                            }
                          }}
                          className="w-full text-center px-2 py-1.5 rounded text-[11px] font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition">{trj("Assign to {v1}", { v1: isActivity ? activity?.name : boss.name })}</button>
                      )}
                    </div>
                  );
                };

                return (
                  <div className="space-y-3">
                    {linked.length > 0 && (
                      <button onClick={() => setShowAllStatic(false)}
                        className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-(--g-3f3f46) text-[11px] text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:border-(--g-52525b) hover:bg-(--g-27272a) transition">{tr("Back to custom parties")}</button>
                    )}
                    <div className={guildKeys.length > 1 ? "grid grid-cols-2 gap-3" : "space-y-2"}>
                      {guildKeys.map(guildName => {
                        const col = guildColor(guildName);
                        const guildParties = grouped[guildName];
                        return (
                          <div key={guildName} className="space-y-2">
                            <div className="flex items-center gap-1.5 pb-1.5 border-b border-(--g-27272a)">
                              {guildName !== "Other" && col && (
                                <span className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] border ${col.bg} ${col.text} ${col.border}`}>
                                  <Shield className="w-2.5 h-2.5" />{guildName}
                                </span>
                              )}
                              {guildName === "Other" && (
                                <span className="text-[11px] text-(--g-52525b) uppercase tracking-wider">{tr("Other")}</span>
                              )}
                              <span className="text-[11px] text-(--g-3f3f46)">{guildParties.length} {guildParties.length === 1 ? tr("party") : tr("parties")}</span>
                            </div>
                            {guildParties.map(renderStaticParty)}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Footer */}
            <div className="p-3 border-t border-(--g-27272a) shrink-0">
              <button
                onClick={() => { setShowPartyModal(false); setShowCustomPartyModal(true); }}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-(--g-3f3f46) text-[11px] text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:border-(--g-52525b) hover:bg-(--g-27272a) transition"
              >
                <Plus className="w-3 h-3" />{tr("Create custom party")}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
