import { describe, it, expect } from "vitest";
import { nextOccurrence, prevOccurrence, slotRunsAt, slotFromForm, slotToForm, nextWeeklyOccurrence, WEEK_MS } from "./scheduleRepeat";
import { calculateSpawnInfo } from "./spawnCalculator";
import { calculateActivityInfo } from "./activityCalculator";

// 2026-12-09 is a Wednesday (day 3). Orfen and Core share Wednesday 18:00 UTC on alternate weeks.
const orfen = { day: 3, time: "18:00", every_weeks: 2, anchor: "2026-12-09T18:00:00.000Z" };
const core = { day: 3, time: "18:00", every_weeks: 2, anchor: "2026-12-16T18:00:00.000Z" };
const at = (iso: string) => new Date(iso);

describe("slots that repeat every 2 weeks", () => {
  it("alternates two bosses week by week", () => {
    const tue = at("2026-12-08T12:00:00Z");
    expect(nextOccurrence([orfen], tue)?.toISOString()).toBe("2026-12-09T18:00:00.000Z");
    expect(nextOccurrence([core], tue)?.toISOString()).toBe("2026-12-16T18:00:00.000Z");
    expect(nextOccurrence([orfen], at("2026-12-09T19:00:00Z"))?.toISOString()).toBe("2026-12-23T18:00:00.000Z");
    expect(nextOccurrence([core], at("2026-12-16T18:00:00Z"))?.toISOString()).toBe("2026-12-30T18:00:00.000Z");
  });

  it("finds the latest run, skipping the off week", () => {
    const sun = at("2026-12-20T00:00:00Z");
    expect(prevOccurrence([orfen], sun)?.toISOString()).toBe("2026-12-09T18:00:00.000Z");
    expect(prevOccurrence([core], sun)?.toISOString()).toBe("2026-12-16T18:00:00.000Z");
    expect(prevOccurrence([orfen], at("2026-12-09T18:00:00Z"))?.toISOString()).toBe("2026-12-09T18:00:00.000Z");
  });

  it("works with an anchor far in the past", () => {
    const old = { ...orfen, anchor: "2026-01-07T18:00:00.000Z" }; // 48 weeks before 2026-12-09
    expect(slotRunsAt(old, at("2026-12-09T18:00:00Z"))).toBe(true);
    expect(slotRunsAt(old, at("2026-12-16T18:00:00Z"))).toBe(false);
  });

  it("leaves weekly slots as they were", () => {
    const weekly = { day: 3, time: "18:00" };
    expect(nextOccurrence([weekly], at("2026-12-10T00:00:00Z"))?.toISOString()).toBe("2026-12-16T18:00:00.000Z");
    expect(slotRunsAt(weekly, at("2026-12-16T18:00:00Z"))).toBe(true);
  });

  it("boss is alive on its week and counts down two weeks after a kill", () => {
    const boss = { id: "b", name: "Orfen", spawn_type: "fixed_schedule", respawn_hours: null, schedule: [orfen], created_at: "" } as any;
    const alive = calculateSpawnInfo(boss, null, at("2026-12-09T19:00:00Z"));
    expect(alive.status).toBe("alive");

    const killed = calculateSpawnInfo(boss, { id: "d", boss_id: "b", death_time: "2026-12-09T18:40:00Z" } as any, at("2026-12-09T19:00:00Z"));
    expect(killed.status).toBe("countdown");
    expect(killed.nextSpawn?.toISOString()).toBe("2026-12-23T18:00:00.000Z");

    // the off week: no spawn on 2026-12-16
    const offWeek = calculateSpawnInfo(boss, null, at("2026-12-16T19:00:00Z"));
    expect(offWeek.status).toBe("countdown");
    expect(offWeek.nextSpawn?.toISOString()).toBe("2026-12-23T18:00:00.000Z");
  });

  it("activity (siege) skips its off week", () => {
    const siege = { id: "a", name: "Siege", schedule_type: "fixed_schedule", schedule: [{ day: 6, time: "17:00", every_weeks: 2, anchor: "2026-12-19T17:00:00.000Z" }] } as any;
    const info = calculateActivityInfo(siege, null, at("2026-12-08T12:00:00Z"));
    expect(info.startTime.toISOString()).toBe("2026-12-19T17:00:00.000Z");
    const afterRun = calculateActivityInfo(siege, { id: "i", activity_id: "a", start_time: "2026-12-19T18:00:00Z", end_time: "2026-12-19T18:00:00Z", created_at: "" } as any, at("2026-12-20T12:00:00Z"));
    expect(afterRun.startTime.toISOString()).toBe("2027-01-02T17:00:00.000Z");
  });

  it("form round trip keeps which week the slot runs", () => {
    for (const firstWeek of [0, 1]) {
      const stored = slotFromForm({ day: 3, time: "18:00", every_weeks: 2, first_week: firstWeek }, "UTC");
      expect(stored.every_weeks).toBe(2);
      expect(slotToForm(stored, "UTC")).toMatchObject({ day: 3, time: "18:00", every_weeks: 2, first_week: firstWeek });
      const now = new Date();
      const expected = nextWeeklyOccurrence({ day: 3, time: "18:00" }, now).getTime() + firstWeek * WEEK_MS;
      expect(nextOccurrence([stored], now)?.getTime()).toBe(expected);
    }
    expect(slotFromForm({ day: 3, time: "18:00" }, "UTC")).toEqual({ day: 3, time: "18:00" });
  });
});
