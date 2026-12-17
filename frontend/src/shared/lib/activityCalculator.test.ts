import { describe, it, expect } from "vitest";
import { calculateActivityInfo } from "./activityCalculator";

// Clan hall siege: Thursdays 18:00 UTC (21:00 Moscow), every two weeks from 17 Dec 2026.
const siege = {
  id: "siege",
  name: "Осада клан холла",
  schedule_type: "fixed_schedule",
  schedule: [{ day: 4, time: "18:00", anchor: "2026-12-17T18:00:00.000Z", every_weeks: 2 }],
} as any;
const finished = (end: string) => ({ id: "i", activity_id: "siege", start_time: end, end_time: end, created_at: end }) as any;

describe("fixed schedule finished early", () => {
  it("a finish three minutes before the start counts for that slot", () => {
    const info = calculateActivityInfo(siege, finished("2026-12-17T17:57:54Z"), new Date("2026-12-17T18:55:00Z"));
    expect(info.status).toBe("countdown");
    expect(info.startTime.toISOString()).toBe("2026-12-31T18:00:00.000Z");
  });

  it("a finish after the start still counts as before", () => {
    const info = calculateActivityInfo(siege, finished("2026-12-17T19:10:00Z"), new Date("2026-12-17T19:20:00Z"));
    expect(info.status).toBe("countdown");
    expect(info.startTime.toISOString()).toBe("2026-12-31T18:00:00.000Z");
  });

  it("a finish days before the slot does not close it", () => {
    const info = calculateActivityInfo(siege, finished("2026-12-10T18:00:00Z"), new Date("2026-12-17T18:30:00Z"));
    expect(info.status).toBe("active");
  });
});
