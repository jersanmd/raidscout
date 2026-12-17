import { describe, it, expect } from "vitest";
import { formatDays, formatSlot, normalizeTelegram, timeZoneLabel, TELEGRAM_RE } from "./primeTime";

describe("formatDays", () => {
  it("turns three or more days in a row into a range", () => {
    expect(formatDays([1, 2, 3, 4, 5])).toBe("Mon–Fri");
    expect(formatDays([1, 2, 4, 5, 6])).toBe("Mon, Tue, Thu–Sat");
  });
  it("lists two days or single days", () => {
    expect(formatDays([7, 6])).toBe("Sat, Sun");
    expect(formatDays([5, 1, 3, 3])).toBe("Mon, Wed, Fri");
  });
  it("says every day for the whole week and ignores bad values", () => {
    expect(formatDays([1, 2, 3, 4, 5, 6, 7])).toBe("Every day");
    expect(formatDays([0, 8, 2])).toBe("Tue");
  });
  it("formats a range with its hours", () => {
    expect(formatSlot({ days: [6, 7], from: "12:00", to: "02:00" })).toBe("Sat, Sun 12:00–02:00");
  });
});

describe("Telegram username", () => {
  it("accepts @name, name and t.me links", () => {
    expect(normalizeTelegram(" @Gamma_clan ")).toBe("Gamma_clan");
    expect(normalizeTelegram("https://t.me/gamma_clan")).toBe("gamma_clan");
    expect(normalizeTelegram("t.me/gamma_clan")).toBe("gamma_clan");
  });
  it("checks the format", () => {
    expect(TELEGRAM_RE.test("gamma_clan")).toBe(true);
    expect(TELEGRAM_RE.test("abc")).toBe(false);
    expect(TELEGRAM_RE.test("1gamma")).toBe(false);
    expect(TELEGRAM_RE.test("гамма")).toBe(false);
  });
});

describe("timeZoneLabel", () => {
  it("names Moscow time MSK and others by the browser's short name", () => {
    expect(timeZoneLabel("Europe/Moscow")).toBe("MSK");
    expect(timeZoneLabel("UTC")).toBe("UTC");
    expect(timeZoneLabel("Not/AZone")).toBe("Not/AZone");
  });
});
