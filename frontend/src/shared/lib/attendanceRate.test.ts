import { describe, it, expect } from "vitest";
import { attendanceRate, weeklyAttendance, WEEK } from "./attendanceRate";

const now = Date.UTC(2026, 11, 8, 21, 0);
const ev = (id: string, daysAgo: number) => ({ id, time: now - daysAgo * 86400000 });

describe("attendance as a share of the clan's events", () => {
  const events = [ev("k1", 1), ev("k2", 2), ev("a1", 3), ev("k3", 9), ev("k4", 10)];

  it("counts the events attended out of the clan's events", () => {
    expect(attendanceRate(events, new Set(["k1", "a1", "k3"]), now - 4 * WEEK, Infinity))
      .toEqual({ events: 5, attended: 3, pct: 60 });
  });

  it("has no rate when the clan had no events", () => {
    expect(attendanceRate([], new Set(["k1"]), now - WEEK, Infinity)).toEqual({ events: 0, attended: 0, pct: null });
  });

  it("ignores attendance on events that are not the clan's", () => {
    expect(attendanceRate(events, new Set(["k1", "k2", "a1", "other"]), now - WEEK, Infinity).pct).toBe(100);
  });

  it("gives each week its own share and keeps weeks the member missed", () => {
    const weeks = weeklyAttendance(events, new Set(["k1", "k2"]), now, 12);
    expect(weeks.map(w => [w.attended, w.events, w.pct])).toEqual([[0, 2, 0], [2, 3, 67]]);
  });

  it("starts counting on the day the member joined", () => {
    const weeks = weeklyAttendance(events, new Set(["k1"]), now, 12, now - 1.5 * 86400000);
    expect(weeks.map(w => [w.attended, w.events, w.pct])).toEqual([[1, 1, 100]]);
  });

  it("counts an event stamped a little ahead of the local clock", () => {
    const weeks = weeklyAttendance([{ id: "k", time: now + 5000 }], new Set(["k"]), now, 12);
    expect(weeks.map(w => w.pct)).toEqual([100]);
  });
});
