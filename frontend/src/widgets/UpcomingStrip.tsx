import { useMemo } from "react";
import { useBossSpawns } from "@/features/boss/model/useBossSpawns";
import { useTimer } from "@/shared/hooks/useTimer";
import { CountdownTimer } from "@/shared/ui/CountdownTimer";
import { BossImage } from "@/features/boss/ui/BossImage";
import { Clock, Shield } from "lucide-react";
import { guildColor } from "@/shared/config/constants";
import type { BossWithSpawn } from "@/shared/types";

import { tr } from "@/shared/i18n";
/**
 * Compact horizontal strip showing the next 3 upcoming bosses.
 * Dark "Priority Lane" with threat-level color coding.
 * Only shows "countdown" status — no already-spawned/alive bosses.
 */
export function UpcomingStrip({ ownerGuildName }: { ownerGuildName: (bossId: string) => string | undefined }) {
  const { spawns } = useBossSpawns();

  const upcoming = useMemo(() => {
    return spawns
      .filter((s) => s.status === "countdown" && s.remainingMs > 0)
      .slice(0, 3);
  }, [spawns]);

  if (upcoming.length === 0) {
    return (
      <div className="rounded-xl border border-(--g-27272a) bg-(--g-18181b) p-6 text-center">
        <p className="text-(--g-52525b) text-sm">{tr("No upcoming spawns — record some deaths to start timers")}</p>
      </div>
    );
  }

  const formatTime = (d: Date) =>
    d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="rounded-xl border border-(--g-27272a) bg-(--g-18181b) overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-3 border-b border-(--g-27272a)">
        <Clock className="w-4 h-4 text-(--g-71717a)" />
        <span className="text-sm font-medium text-(--g-fafafa)">{tr("Upcoming")}</span>
      </div>

      {/* 3-column strip — threat-level colors */}
      <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-(--g-ink)/[0.04]">
        {upcoming.map((s) => {
          const mins = s.remainingMs / 60_000;
          const threat = mins <= 5 ? "critical" : mins <= 60 ? "warning" : "normal";
          return (
            <UpcomingSlot
              key={s.boss.id}
              spawn={s}
              threatLevel={threat}
              formatTime={formatTime}
              guildName={ownerGuildName(s.boss.id)}
            />
          );
        })}
        {Array.from({ length: Math.max(0, 3 - upcoming.length) }).map((_, i) => (
          <div key={`empty-${i}`} className="flex items-center justify-center p-6 text-(--g-3f3f46) text-sm font-mono">
            —
          </div>
        ))}
      </div>
    </div>
  );
}

const threatStyles = {
  critical: { dot: "bg-red-500", label: tr("Now"), labelColor: "text-red-400" },
  warning: { dot: "bg-amber-500", label: tr("Soon"), labelColor: "text-amber-400" },
  normal: { dot: "bg-(--g-52525b)", label: tr("Upcoming"), labelColor: "text-(--g-71717a)" },
} as const;

function UpcomingSlot({
  spawn,
  threatLevel: initialThreat,
  formatTime,
  guildName,
}: {
  spawn: BossWithSpawn;
  threatLevel: "critical" | "warning" | "normal";
  formatTime: (d: Date) => string;
  guildName?: string;
}) {
  const timer = useTimer(spawn.nextSpawn);
  // Dynamically determine threat from live timer, not static remainingMs
  const threatLevel: "critical" | "warning" | "normal" = timer.isPast
    ? "normal"
    : timer.totalSeconds <= 300
      ? "critical"
      : timer.totalSeconds <= 3600
        ? "warning"
        : initialThreat;
  const t = threatStyles[threatLevel];

  return (
    <div className={`relative flex items-center gap-3 p-4 ${threatLevel === "critical" ? "boss-card-urgent" : threatLevel === "warning" ? "boss-card-warning" : ""}`}>
      {/* Boss image or generated icon */}
      {spawn.boss.image_url ? (
        <img src={spawn.boss.image_url} alt={spawn.boss.name} className="w-14 h-14 rounded-xl object-cover border border-(--g-27272a) shrink-0" />
      ) : (
        <BossImage bossName={spawn.boss.name} size="sm" />
      )}

      {/* Name + time */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className={`font-medium text-sm truncate ${threatLevel === "critical" ? "boss-name-alive text-red-400" : threatLevel === "warning" ? "boss-name-alive text-amber-400" : "text-(--g-fafafa)"}`}>
            {spawn.boss.name}
          </span>
          {guildName && (() => { const c = guildColor(guildName); return (
            <span className={`flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded border shrink-0 ${c.bg} ${c.text} ${c.border}`}>
              <Shield className="w-2.5 h-2.5" />
              {guildName}
            </span>
          ); })()}
        </div>
        <div className="flex items-center gap-2 mt-0.5">
          <span className="text-xs text-(--g-52525b) font-mono">
            {spawn.nextSpawn ? formatTime(spawn.nextSpawn) : "—"}
          </span>
          <span className={`inline-flex items-center gap-1 text-[11px] ${t.labelColor}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${t.dot}`} />
            {t.label}
          </span>
        </div>
      </div>

      {/* Live countdown */}
      <div className="shrink-0 text-right">
        <CountdownTimer target={spawn.nextSpawn} />
      </div>
    </div>
  );
}
