/**
 * Schedule slots that repeat every N weeks (e.g. Orfen and Core on alternating weeks, a siege
 * every other Saturday).
 *
 * A stored slot is { day, time } in UTC. Two optional fields make it skip weeks:
 *   every_weeks  how many weeks between runs (2 = every other week)
 *   anchor       ISO time of one run, which fixes which weeks are the "on" weeks
 * A slot without them (or with every_weeks 1) runs every week, as before.
 *
 * Weekly occurrences of a UTC slot are exactly 7 days apart, so the number of weeks between an
 * occurrence and the anchor is a whole number; rounding keeps it tolerant if the slot's day or
 * time was edited after the anchor was set.
 */
import type { ScheduleSlot } from "@/shared/types";
import { localSlotToUtc, utcSlotToLocal } from "./scheduleTimezone";

export const WEEK_MS = 7 * 86_400_000;

/** Weeks between runs of a slot: 1 unless it repeats every 2+ weeks and has an anchor. */
export function slotEvery(slot: ScheduleSlot): number {
  const n = Math.round(Number(slot.every_weeks) || 1);
  return n > 1 && slot.anchor && !Number.isNaN(Date.parse(slot.anchor)) ? n : 1;
}

/** Whether the weekly occurrence of `slot` at `at` falls on one of its "on" weeks. */
export function slotRunsAt(slot: ScheduleSlot, at: Date): boolean {
  const n = slotEvery(slot);
  if (n === 1) return true;
  const weeks = Math.round((at.getTime() - Date.parse(slot.anchor!)) / WEEK_MS);
  return ((weeks % n) + n) % n === 0;
}

/** True when any slot skips weeks, so the plain weekly calculation does not apply. */
export function hasMultiWeekSlots(schedule: ScheduleSlot[] | null | undefined): boolean {
  return Array.isArray(schedule) && schedule.some(s => slotEvery(s) > 1);
}

/** The first weekly occurrence of a UTC slot strictly after `after`. */
export function nextWeeklyOccurrence(slot: ScheduleSlot, after: Date): Date {
  const [h, m] = slot.time.split(":").map(Number);
  const d = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate(), h, m || 0, 0, 0));
  d.setUTCDate(d.getUTCDate() + ((slot.day - d.getUTCDay() + 7) % 7));
  if (d.getTime() <= after.getTime()) d.setUTCDate(d.getUTCDate() + 7);
  return d;
}

/** The next run of any slot strictly after `after`, skipping "off" weeks. */
export function nextOccurrence(schedule: ScheduleSlot[], after: Date): Date | null {
  let best: Date | null = null;
  for (const slot of schedule) {
    let d = nextWeeklyOccurrence(slot, after);
    for (let i = 0; i < slotEvery(slot) && !slotRunsAt(slot, d); i++) d = new Date(d.getTime() + WEEK_MS);
    if (!best || d < best) best = d;
  }
  return best;
}

/** The latest run of any slot at or before `atOrBefore`, skipping "off" weeks. */
export function prevOccurrence(schedule: ScheduleSlot[], atOrBefore: Date): Date | null {
  let best: Date | null = null;
  for (const slot of schedule) {
    // the one weekly occurrence in (atOrBefore − 1 week, atOrBefore]
    let d = nextWeeklyOccurrence(slot, new Date(atOrBefore.getTime() - WEEK_MS));
    for (let i = 0; i < slotEvery(slot) && !slotRunsAt(slot, d); i++) d = new Date(d.getTime() - WEEK_MS);
    if (!best || d > best) best = d;
  }
  return best;
}

// ── Forms ───────────────────────────────────────────────────────────────────────────────────
// Forms edit slots in the user's time zone. For a slot that skips weeks the form keeps
// `first_week`: which of the next weekly occurrences (0 = the nearest) is a run.

export interface FormSlot extends ScheduleSlot {
  first_week?: number;
}

/** Stored UTC slot → form slot in time zone `tz`. */
export function slotToForm(slot: ScheduleSlot, tz?: string): FormSlot {
  const local = utcSlotToLocal(slot.day, slot.time, tz);
  const n = slotEvery(slot);
  if (n === 1) return local;
  let d = nextWeeklyOccurrence(slot, new Date());
  let k = 0;
  while (k < n - 1 && !slotRunsAt(slot, d)) { d = new Date(d.getTime() + WEEK_MS); k++; }
  return { ...local, every_weeks: n, first_week: k };
}

/** Form slot → stored UTC slot; a slot that skips weeks is anchored to its next run. */
export function slotFromForm(slot: FormSlot, tz?: string): ScheduleSlot {
  const utc = localSlotToUtc(slot.day, slot.time, tz);
  const n = Math.round(Number(slot.every_weeks) || 1);
  if (n <= 1) return utc;
  const next = nextWeeklyOccurrence(utc, new Date());
  const anchor = new Date(next.getTime() + ((slot.first_week ?? 0) % n) * WEEK_MS);
  return { ...utc, every_weeks: n, anchor: anchor.toISOString() };
}

/**
 * The slot a form shows as soon as «Fixed Schedule» is picked, so the day, the time and the
 * «every 2 weeks» choice are right there: the weekday and time of the start the form had
 * (date YYYY-MM-DD and time HH:MM in the user's time zone), else today at 21:00.
 */
export function firstFormSlot(date?: string, time?: string): FormSlot {
  const [y, m, d] = (date ?? "").split("-").map(Number);
  const day = y && m && d ? new Date(Date.UTC(y, m - 1, d)).getUTCDay() : new Date().getDay();
  return { day, time: time && /^\d{2}:\d{2}$/.test(time) ? time : "21:00" };
}

/** The next `count` weekly occurrences of a form slot, for choosing which week it runs. */
export function formSlotDates(slot: FormSlot, tz: string | undefined, count: number): Date[] {
  const first = nextWeeklyOccurrence(localSlotToUtc(slot.day, slot.time, tz), new Date());
  return Array.from({ length: count }, (_, k) => new Date(first.getTime() + k * WEEK_MS));
}
