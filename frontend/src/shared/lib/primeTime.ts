import { tr, LOCALE } from "@/shared/i18n";

/**
 * When a player plays: some days of the week (1–7, Monday = 1) from one time to another, "HH:MM" in
 * the clan's time zone; "to" earlier than "from" runs past midnight. Stored in member_contacts.
 */
export interface PrimeSlot {
  days: number[];
  from: string;
  to: string;
}

export const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const MAX_PRIME_SLOTS = 3;
export const PRIME_NOTE_MAX = 120;

const SHORT_DAY_KEYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const dayShort = (day: number): string => tr(SHORT_DAY_KEYS[day - 1] ?? "?");

/** "Mon–Fri", "Sat, Sun", "Mon, Wed, Fri", "Every day": three or more days in a row become a range. */
export function formatDays(days: readonly number[]): string {
  const sorted = [...new Set(days)].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort((a, b) => a - b);
  if (sorted.length === 7) return tr("Every day");
  const runs: number[][] = [];
  for (const d of sorted) {
    const last = runs[runs.length - 1];
    if (last && d === last[last.length - 1] + 1) last.push(d);
    else runs.push([d]);
  }
  return runs
    .map((run) => (run.length >= 3 ? `${dayShort(run[0])}–${dayShort(run[run.length - 1])}` : run.map(dayShort).join(", ")))
    .join(", ");
}

export const formatSlot = (slot: PrimeSlot): string => `${formatDays(slot.days)} ${slot.from}–${slot.to}`;

/** Short name of the time zone for the visitor's language, e.g. "МСК" or "GMT+3"; the IANA name if the browser has none. */
export function timeZoneLabel(tz: string): string {
  // Browsers write Moscow time as "GMT+3"; players know it as МСК
  if (tz === "Europe/Moscow") return tr("MSK");
  try {
    const part = new Intl.DateTimeFormat(LOCALE, { timeZone: tz, timeZoneName: "short" })
      .formatToParts(new Date())
      .find((p) => p.type === "timeZoneName");
    return part?.value ?? tz;
  } catch {
    return tz;
  }
}

/** A Telegram username: 4–32 Latin letters, digits and _, starting with a letter (checked again by the database). */
export const TELEGRAM_RE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

/** "@name", "name" or a t.me link → "name". */
export function normalizeTelegram(raw: string): string {
  return raw.trim().replace(/^(https?:\/\/)?(www\.)?(t\.me|telegram\.me)\//i, "").replace(/^@/, "");
}
