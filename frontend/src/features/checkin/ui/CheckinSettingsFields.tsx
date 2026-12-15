import { Camera } from "lucide-react";
import { tr, trj } from "@/shared/i18n";

/** How long players have to enter the code (the database allows 1 to 120 minutes). */
export const CHECKIN_DURATIONS = [2, 3, 5, 10, 15, 30, 60, 120];

/** How a check-in opens. */
export interface CheckinSettings {
  /** Minutes the code stays valid */
  minutes: number;
  /** Players must attach a screenshot */
  requireShot: boolean;
  /** The officer's own code; empty for a random one */
  code: string;
}

const STORAGE_KEY = "dkp.checkin.settings";

/** The minutes and screenshot choice last used in this browser. The code is never kept. */
export function loadCheckinSettings(): CheckinSettings {
  const s: CheckinSettings = { minutes: 5, requireShot: true, code: "" };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (saved && CHECKIN_DURATIONS.includes(saved.minutes)) s.minutes = saved.minutes;
    if (saved && typeof saved.requireShot === "boolean") s.requireShot = saved.requireShot;
  } catch { /* no storage */ }
  return s;
}

export function saveCheckinSettings(s: CheckinSettings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ minutes: s.minutes, requireShot: s.requireShot }));
  } catch { /* no storage */ }
}

/** What the code field keeps of the typed text: Latin letters and digits, upper case, 12 at most. */
export function cleanCheckinCode(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
}

/** Why the officer's own code cannot be used, or null (an empty code means a random one). */
export function checkinCodeProblem(code: string): string | null {
  return code && code.length < 4 ? tr("The code must be 4 to 12 Latin letters or digits.") : null;
}

/** The fields an officer sets before opening a check-in: the code, the time to enter it, a screenshot. */
export function CheckinSettingsFields({ value, onChange, idPrefix = "checkin" }: {
  value: CheckinSettings;
  onChange: (value: CheckinSettings) => void;
  /** Keeps the field ids unique when two forms are on the page */
  idPrefix?: string;
}) {
  const set = (patch: Partial<CheckinSettings>) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`${idPrefix}-code`} className="block text-sm text-(--g-a1a1aa) mb-1">{tr("Code")}</label>
        <input
          id={`${idPrefix}-code`}
          value={value.code}
          onChange={e => set({ code: cleanCheckinCode(e.target.value) })}
          placeholder={tr("Random")}
          autoComplete="off"
          spellCheck={false}
          className="w-full px-3 py-2 bg-(--g-11161e) border border-(--g-27272a) rounded-lg font-mono tracking-[0.2em] text-(--g-fafafa) placeholder:font-sans placeholder:tracking-normal placeholder:text-(--g-52525b) outline-none focus:border-(--g-3f3f46) transition"
        />
        <p className="mt-1 text-xs text-(--g-71717a)">{tr("Leave it empty for a random code, or type your own: 4 to 12 Latin letters or digits.")}</p>
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor={`${idPrefix}-minutes`} className="text-sm text-(--g-a1a1aa)">{tr("Time to enter the code")}</label>
        <select
          id={`${idPrefix}-minutes`}
          value={value.minutes}
          onChange={e => set({ minutes: Number(e.target.value) })}
          className="bg-(--g-11161e) border border-(--g-27272a) rounded-lg px-2 py-1.5 text-sm text-(--g-fafafa) outline-none"
        >
          {CHECKIN_DURATIONS.map(d => <option key={d} value={d}>{trj("{d} min", { d })}</option>)}
        </select>
      </div>
      <label className="flex items-center gap-2 text-sm text-(--g-d4d4d8) cursor-pointer">
        <input type="checkbox" checked={value.requireShot} onChange={e => set({ requireShot: e.target.checked })} className="accent-emerald-500" />
        <Camera className="w-3.5 h-3.5 text-(--g-a1a1aa)" />
        {tr("Require a screenshot")}
      </label>
    </div>
  );
}
