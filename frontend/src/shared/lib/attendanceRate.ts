// Attendance as a share of the clan's events: boss kills and finished activities.
// Pure functions, so the profile's numbers can be tested without a database.

export interface ClanEvent {
  /** death_records.id for a kill, activity_instances.id for an activity. */
  id: string;
  /** Kill time or activity end, in ms. */
  time: number;
}

export interface AttendanceRate {
  /** Clan events in the period. */
  events: number;
  /** Of those, the ones the member was checked in on. */
  attended: number;
  /** attended / events in whole percent, or null when the clan had no events. */
  pct: number | null;
}

/** Attendance over [from, to). */
export function attendanceRate(events: ClanEvent[], attendedIds: ReadonlySet<string>, from: number, to: number): AttendanceRate {
  let total = 0, attended = 0;
  for (const e of events) {
    if (e.time < from || e.time >= to) continue;
    total++;
    if (attendedIds.has(e.id)) attended++;
  }
  return { events: total, attended, pct: total > 0 ? Math.round((attended / total) * 100) : null };
}

export interface WeekAttendance extends AttendanceRate {
  /** Week end in ms. */
  end: number;
  pct: number;
}

export const WEEK = 7 * 86400000;

/**
 * Attendance for each of the last `weeks` 7-day windows ending at `now`, oldest first.
 * The latest window stays open, so an event stamped a little ahead of this clock still counts.
 * Weeks in which the clan had no events, or that ended before the member joined, are left out.
 */
export function weeklyAttendance(events: ClanEvent[], attendedIds: ReadonlySet<string>, now: number, weeks = 12, joinedAt = 0): WeekAttendance[] {
  const out: WeekAttendance[] = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const end = now - w * WEEK;
    if (end <= joinedAt) continue;
    const r = attendanceRate(events, attendedIds, Math.max(end - WEEK, joinedAt), w === 0 ? Infinity : end);
    if (r.pct != null) out.push({ ...r, pct: r.pct, end });
  }
  return out;
}
