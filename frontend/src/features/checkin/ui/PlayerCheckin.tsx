import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Camera, CheckCircle2, X } from "lucide-react";
import { CheckinForm } from "./CheckinForm";
import type { OpenCheckin } from "@/entities";

import { tr } from "@/shared/i18n";

/** Time left until expiresAt by the server's clock, as m:ss; ticks every second (0 without a time). */
export function useTimeLeft(expiresAt: string | undefined, skew: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const ms = expiresAt ? Math.max(new Date(expiresAt).getTime() - (now + skew), 0) : 0;
  const label = `${Math.floor(ms / 60000)}:${Math.floor((ms % 60000) / 1000).toString().padStart(2, "0")}`;
  return { ms, label };
}

/**
 * On a boss or activity card while its check-in is open: «Check in» with the time left, or a mark
 * that the player is on the attendance already.
 */
export function PlayerCheckinButton({ item, skew, onClick }: { item: OpenCheckin; skew: number; onClick: () => void }) {
  const { ms, label } = useTimeLeft(item.expires_at, skew);
  if (ms <= 0) return null;
  if (item.checked_in) {
    return (
      <div className="mt-3 flex items-center justify-center gap-1.5 rounded-lg border border-emerald-800/50 bg-emerald-950/30 px-3 py-2 text-xs font-medium text-emerald-300 relative z-[1]">
        <CheckCircle2 className="w-3.5 h-3.5" />{tr("You are checked in")}
      </div>
    );
  }
  return (
    <button
      onClick={e => { e.stopPropagation(); onClick(); }}
      title={tr("A check-in is open for this kill: enter the code the raid leader announced")}
      className="mt-3 w-full flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] px-3 py-2 text-sm font-semibold text-white shadow-lg shadow-emerald-900/30 transition relative z-[1]"
    >
      <KeyRound className="w-4 h-4" />
      {tr("Check in")}
      <span className="font-mono text-xs font-normal text-emerald-100/90">{label}</span>
      {item.require_screenshot && <Camera className="w-3.5 h-3.5 text-emerald-100/90" aria-label={tr("screenshot required")} />}
    </button>
  );
}

/** The check-in form for one boss kill or activity, opened from its card. */
export function PlayerCheckinModal({ item, skew, onClose }: { item: OpenCheckin; skew: number; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { ms, label } = useTimeLeft(item.expires_at, skew);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-label={`${tr("Check in")}: ${item.name}`}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-(--g-11161e) border border-(--g-27272a) rounded-xl p-6 w-full max-w-md shadow-2xl shadow-black/40">
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-lg font-bold text-(--g-fafafa) flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-emerald-400" />{tr("Check in")}:{" "}<span className="text-(--g-d4d4d8)">{item.name}</span>
          </h3>
          <button onClick={onClose} className="p-1 rounded-md text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition" aria-label={tr("Close")}>
            <X className="w-5 h-5" />
          </button>
        </div>
        <p className="text-sm text-(--g-a1a1aa) mb-4">
          {tr("Enter the code the raid leader announced")}.{" "}
          {ms > 0
            ? <>{tr("Closes in")}{" "}<span className="font-mono text-(--g-fafafa)">{label}</span></>
            : <span className="text-[#f87171]">{tr("Check-in has closed.")}</span>}
          {item.require_screenshot && <span className="ml-2 inline-flex items-center gap-1 text-amber-300"><Camera className="w-3.5 h-3.5" />{tr("screenshot required")}</span>}
        </p>
        <CheckinForm
          target={item.target_id}
          onResult={r => {
            if (r.status === "ok" || r.status === "already") queryClient.invalidateQueries({ queryKey: ["open_checkins"] });
          }}
        />
      </div>
    </div>
  );
}
