import { ZoomableImage } from "@/shared/ui/ZoomableImage";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X, KeyRound, Copy, Check, RefreshCw, Lock, UserCheck, Camera, Trash2, UserPlus } from "lucide-react";
import {
  openCheckin, closeCheckin, getCheckinStatus, openActivityCheckin, closeActivityCheckin, getActivityCheckinStatus,
  getCheckinScreenshotUrls, removeAttendance, awardDkpOnKill, markActivityAttendance, recordActivityEnd, getCurrentServerId,
} from "@/entities";
import type { CheckinStatus, CheckinAttendee } from "@/entities";
import { CheckinSettingsFields, loadCheckinSettings, saveCheckinSettings, checkinCodeProblem, type CheckinSettings } from "./CheckinSettingsFields";
import { ParticipantModal } from "@/features/member/ui/ParticipantModal";

import { tr, trj, LOCALE } from "@/shared/i18n";
const POLL_MS = 4000;

/** What the code is for: one boss kill, or one held activity (siege, event). */
export type CheckinTarget =
  | { kind: "kill"; deathRecordId: string }
  /** activityInstanceId null: the activity is recorded as held when the check-in opens */
  | { kind: "activity"; activityId: string; activityInstanceId: string | null };

interface Props {
  target: CheckinTarget;
  /** Boss or activity name */
  title: string;
  /** Kill time or the time the activity was held */
  time?: string;
  /** Open the check-in at once with these settings (chosen in the «Mark Dead» window) */
  start?: CheckinSettings;
  onClose: () => void;
}

/**
 * Officer panel: opens a short code for one kill or activity (optionally requiring a screenshot)
 * and shows who has checked in, with their screenshots and multipliers. A bad screenshot can be
 * removed from the attendance here; the points and DKP for it are taken back.
 */
export function CheckinCodeModal({ target, title, time, start, onClose }: Props) {
  const queryClient = useQueryClient();
  const isActivity = target.kind === "activity";
  // the activity instance, once it exists (created by the first "Open check-in" if needed)
  const [instanceId, setInstanceId] = useState<string | null>(target.kind === "activity" ? target.activityInstanceId : null);
  const [heldAt, setHeldAt] = useState<string | undefined>(time);
  const targetId = target.kind === "kill" ? target.deathRecordId : instanceId;

  const [status, setStatus] = useState<CheckinStatus | null>(null);
  const [settings, setSettings] = useState<CheckinSettings>(() => start ?? loadCheckinSettings());
  // the participant editor, for adding people by hand
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState(false);
  // error of the officer's last action; loadError of the status poll, which clears only its own
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState<CheckinAttendee | null>(null);
  // difference between the DB clock and this browser's clock, so the countdown matches the server
  const skewRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!targetId) return;
    try {
      const s = isActivity ? await getActivityCheckinStatus(targetId) : await getCheckinStatus(targetId);
      skewRef.current = new Date(s.server_time).getTime() - Date.now();
      setStatus(s);
      setLoadError(null);
    } catch (e: any) {
      setLoadError(e?.message || tr("Failed to load check-in status"));
    }
  }, [targetId, isActivity]);

  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(poll); clearInterval(tick); };
  }, [refresh]);

  // view links for screenshots we have not signed yet
  const attendees = status?.attendees ?? [];
  const missing = attendees.map(a => a.screenshot).filter((p): p is string => !!p && !urls[p]);
  const missingKey = missing.join("|");
  useEffect(() => {
    if (!missing.length) return;
    getCheckinScreenshotUrls(missing).then(u => setUrls(prev => ({ ...prev, ...u }))).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingKey]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); await refresh(); }
    catch (e: any) { setError(e?.message || tr("Something went wrong")); }
    finally { setBusy(false); }
  };

  /** code: the officer's own code, or empty for a random one */
  const open = (require: boolean, code: string) => run(async () => {
    if (target.kind === "kill") {
      await openCheckin(target.deathRecordId, settings.minutes, require, code);
      return;
    }
    let id = instanceId;
    if (!id) {
      // record the activity as held now (as "Finish" does, without participants), then open
      const at = new Date();
      id = await recordActivityEnd(target.activityId, at, [], [], getCurrentServerId());
      setInstanceId(id);
      setHeldAt(at.toISOString());
      queryClient.invalidateQueries({ queryKey: ["activities"] });
      queryClient.invalidateQueries({ queryKey: ["activity_instances"] });
    }
    await openActivityCheckin(id, settings.minutes, require, code);
    if (id !== targetId) {
      // refresh() still points at the old (empty) target until the next render
      const s = await getActivityCheckinStatus(id);
      skewRef.current = new Date(s.server_time).getTime() - Date.now();
      setStatus(s);
    }
  });

  const openWithSettings = () => {
    const problem = checkinCodeProblem(settings.code);
    if (problem) { setError(problem); return; }
    saveCheckinSettings(settings);
    open(settings.requireShot, settings.code);
  };

  // opened from «Mark Dead»: the officer has chosen the settings already
  const started = useRef(false);
  useEffect(() => {
    if (!start || started.current) return;
    started.current = true;
    open(start.requireShot, start.code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => run(() => target.kind === "kill" ? closeCheckin(target.deathRecordId) : closeActivityCheckin(instanceId!));

  const remove = (a: CheckinAttendee) => {
    const question = isActivity
      ? tr("Remove {name} from this activity's attendance? Their points and DKP for it are taken back.", { name: a.name })
      : tr("Remove {name} from this kill's attendance? Their points and DKP for it are taken back.", { name: a.name });
    if (!confirm(question)) return;
    setZoom(null);
    run(async () => {
      if (target.kind === "kill") {
        await removeAttendance(a.attendance_id, a.name, title);
        await awardDkpOnKill(target.deathRecordId).catch(() => {});
      } else {
        // the DKP is taken back by the database trigger on activity attendance
        await markActivityAttendance(instanceId!, a.member_id, false);
      }
    });
  };

  const remainingMs = status?.expires_at ? new Date(status.expires_at).getTime() - (now + skewRef.current) : 0;
  const isOpen = !!status?.code && remainingMs > 0;
  const mm = Math.floor(Math.max(remainingMs, 0) / 60000);
  const ss = Math.floor((Math.max(remainingMs, 0) % 60000) / 1000).toString().padStart(2, "0");
  const byCode = attendees.filter(a => a.by_code).length;
  const withShot = attendees.filter(a => a.screenshot).length;

  const copyCode = async () => {
    if (!status?.code) return;
    try { await navigator.clipboard.writeText(status.code); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };

  const when = heldAt ? new Date(heldAt).toLocaleString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;

  return (
    <>
    <div className={`fixed inset-0 z-50 flex items-center justify-center p-4 ${manual ? "hidden" : ""}`} role="dialog" aria-label={tr("Check-in code")}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-(--g-11161e) border border-(--g-27272a) rounded-xl p-6 w-full max-w-lg shadow-2xl shadow-black/40 backdrop-blur-xl">
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-lg font-bold text-(--g-fafafa) flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-emerald-400" />{" "}{tr("Check-in code")}</h3>
          <button onClick={onClose} className="p-1 rounded-md text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition" aria-label={tr("Close")}>
            <X className="w-5 h-5" />
          </button>
        </div>
        <p className="text-sm text-(--g-a1a1aa) mb-4">
          <span className="text-(--g-fafafa) font-medium">{title}</span>
          {when && <>{" "}{isActivity ? tr("· held {v1}", { v1: when }) : trj("· killed {v1}", { v1: when })}</>}
        </p>

        {isOpen ? (
          <div className="rounded-xl border border-emerald-800/50 bg-emerald-950/20 p-4 mb-4 text-center">
            <div className="text-[11px] uppercase tracking-wider text-emerald-400/80 mb-1">{tr("Announce this code to the raid")}</div>
            <button onClick={copyCode} className="group inline-flex items-center gap-3" title={tr("Copy code")}>
              <span data-testid="checkin-code" className="font-mono text-4xl font-bold tracking-[0.3em] text-(--g-fafafa)">{status!.code}</span>
              {copied ? <Check className="w-5 h-5 text-emerald-400" /> : <Copy className="w-5 h-5 text-(--g-71717a) group-hover:text-(--g-fafafa)" />}
            </button>
            <div className="mt-1 text-xs text-(--g-a1a1aa)">{tr("Players enter it with the «Check in» button on this card, each with their own account.")}</div>
            <div className="mt-2 text-sm text-(--g-a1a1aa)">{tr("Closes in")}{" "}<span className="font-mono text-(--g-fafafa)">{mm}:{ss}</span>
              {status?.require_screenshot && <span className="ml-2 inline-flex items-center gap-1 text-amber-300"><Camera className="w-3.5 h-3.5" />{tr("screenshot required")}</span>}
            </div>
            <div className="mt-3 flex justify-center gap-2">
              <button disabled={busy} onClick={() => open(status?.require_screenshot ?? settings.requireShot, "")}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-(--g-a1a1aa) text-xs hover:text-(--g-fafafa) hover:bg-(--g-27272a) disabled:opacity-40 transition">
                <RefreshCw className="w-3.5 h-3.5" />{" "}{tr("New code")}</button>
              <button disabled={busy} onClick={close}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-[#f87171] text-xs hover:bg-(--g-27272a) disabled:opacity-40 transition">
                <Lock className="w-3.5 h-3.5" />{" "}{tr("Close check-in")}</button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-(--g-27272a) bg-(--g-18181b) p-4 mb-4">
            <p className="text-sm text-(--g-a1a1aa) mb-3">
              {isActivity
                ? tr("Players who have claimed their character enter the code on the site and are added to this activity's attendance.")
                : tr("Players who have claimed their character enter the code on the site and are added to this kill's attendance.")}
              {isActivity && !instanceId && <>{" "}<span className="text-amber-200">{tr("Opening the check-in records {name} as held now.", { name: title })}</span></>}
            </p>
            <CheckinSettingsFields value={settings} onChange={s => { setSettings(s); setError(null); }} />
            <div className="flex justify-end mt-3">
              <button disabled={busy} onClick={openWithSettings}
                className="px-4 py-2 rounded-lg bg-(--g-f8fafc) text-(--g-040816) text-sm font-semibold hover:bg-white disabled:opacity-40 transition">{tr("Open check-in")}</button>
            </div>
          </div>
        )}

        {(error ?? loadError) && <div className="text-sm text-[#f87171] mb-3">{error ?? loadError}</div>}

        <div className="flex items-center justify-between mb-2">
          <span className="text-xs uppercase tracking-wider text-(--g-71717a)">{trj("Attendance · {length}", { length: attendees.length })}</span>
          <span className="text-xs text-(--g-71717a)">{trj("{byCode} by code", { byCode })}{withShot > 0 && <>{" · "}{tr("{withShot} with screenshot", { withShot })}</>}</span>
        </div>
        {targetId && (
          <div className="flex justify-end mb-2">
            <button onClick={() => setManual(true)} title={tr("Add people who could not enter the code")}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-(--g-a1a1aa) text-xs hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition">
              <UserPlus className="w-3.5 h-3.5" />{" "}{tr("Add manually")}</button>
          </div>
        )}
        <div className="max-h-72 overflow-y-auto rounded-lg border border-(--g-27272a) divide-y divide-(--g-27272a)">
          {attendees.length === 0 ? (
            <div className="px-3 py-4 text-sm text-(--g-52525b) text-center">{tr("Nobody yet")}</div>
          ) : attendees.map(a => (
            <div key={a.member_id} className="flex items-center gap-2 px-3 py-2 text-sm">
              {a.screenshot ? (
                <button onClick={() => setZoom(a)} title={tr("Open screenshot")}
                  className="w-12 h-8 shrink-0 rounded border border-(--g-27272a) bg-(--g-18181b) overflow-hidden">
                  {urls[a.screenshot] && <img src={urls[a.screenshot]} alt="" className="w-full h-full object-cover" />}
                </button>
              ) : <span className="w-12 h-8 shrink-0" />}
              <span className="text-(--g-fafafa) truncate">{a.name}</span>
              {Number(a.multiplier) !== 1 && (
                <span className="text-[11px] px-1.5 py-0.5 rounded bg-(--g-27272a) text-(--g-d4d4d8)" title={tr("Points multiplier")}>×{Number(a.multiplier)}</span>
              )}
              <span className="ml-auto shrink-0">
                {a.by_code
                  ? <span className="flex items-center gap-1 text-xs text-emerald-400"><UserCheck className="w-3.5 h-3.5" />{" "}{tr("by code")}</span>
                  : <span className="text-xs text-(--g-52525b)">{tr("added by officer")}</span>}
              </span>
              <button disabled={busy} onClick={() => remove(a)} title={tr("Remove from attendance")}
                className="p-1 rounded text-(--g-52525b) hover:text-[#f87171] hover:bg-(--g-27272a) disabled:opacity-40 transition">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {zoom?.screenshot && (
        <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center p-4 bg-black/85" onClick={() => setZoom(null)}>
          <div className="mb-3 flex items-center gap-3 text-sm text-(--g-fafafa)" onClick={e => e.stopPropagation()}>
            <b>{zoom.name}</b>
            {Number(zoom.multiplier) !== 1 && <span className="text-(--g-a1a1aa)">×{Number(zoom.multiplier)}</span>}
            <button disabled={busy} onClick={() => remove(zoom)}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-[#f87171] text-xs hover:bg-(--g-27272a) disabled:opacity-40 transition">
              <Trash2 className="w-3.5 h-3.5" />{" "}{tr("Remove from attendance")}</button>
            <button onClick={() => setZoom(null)} className="p-1 rounded-md text-(--g-a1a1aa) hover:text-(--g-fafafa)" aria-label={tr("Close")}><X className="w-5 h-5" /></button>
          </div>
          {urls[zoom.screenshot]
            ? <ZoomableImage src={urls[zoom.screenshot]} alt={zoom.name} className="max-w-full max-h-[80vh] rounded-lg" />
            : <div className="text-(--g-a1a1aa) text-sm">{tr("Loading…")}</div>}
        </div>
      )}
    </div>

    {manual && targetId && (
      <ParticipantModal
        deathRecordId={target.kind === "kill" ? target.deathRecordId : ""}
        activityInstanceId={target.kind === "activity" ? targetId : undefined}
        bossName={title}
        deathTime={heldAt ?? new Date().toISOString()}
        onClose={() => { setManual(false); refresh(); }}
      />
    )}
    </>
  );
}
