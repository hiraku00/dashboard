import { describe, expect, test } from "vitest";
import { exifDateToIso } from "../app/lib/exif.ts";
import { JAPAN_STAYS, mealDay, mealLocal, mealLocalToIso, mealPromptTime, mealZoneLabel, timeLabel } from "../app/lib/meal-time.ts";

const CLOSED = [{ from: "2026-12-26", to: "2027-01-10" }];

describe("meal time", () => {
  test("before the stay, times and days stay in Bangkok", () => {
    expect(mealDay("2026-12-01T18:30:00.000Z")).toBe("2026-12-02");
    expect(mealDay("2026-12-01T16:59:59.000Z")).toBe("2026-12-01");
    expect(timeLabel("2026-12-01T05:10:00.000Z")).toBe("12:10");
    expect(mealLocalToIso("2026-12-25T12:00")).toBe("2026-12-25T12:00:00+07:00");
    expect(mealZoneLabel("2026-12-25T12:00")).toBe("バンコク時間");
  });

  test("a late dinner in Bangkok on the 25th does not move into the stay", () => {
    expect(mealLocal(new Date("2026-12-25T16:30:00Z"))).toBe("2026-12-25T23:30");
  });

  test("from Dec 26, times and days are in Japan", () => {
    expect(JAPAN_STAYS[0].from).toBe("2026-12-26");
    expect(timeLabel("2026-12-26T03:10:00.000Z")).toBe("12:10");
    expect(mealDay("2026-12-26T14:59:59.000Z")).toBe("2026-12-26");
    expect(mealDay("2026-12-26T15:00:00.000Z")).toBe("2026-12-27");
    expect(mealLocalToIso("2026-12-26T12:00")).toBe("2026-12-26T12:00:00+09:00");
    expect(mealZoneLabel("2026-12-26T12:00")).toBe("日本時間");
    expect(mealPromptTime("2026-12-26T03:10:00.000Z")).toBe("2026-12-26 12:10(日本時間)");
  });

  test("a photo without an offset uses the zone of its day", () => {
    expect(exifDateToIso("2026:12:25 12:00:00", null)).toBe("2026-12-25T12:00:00+07:00");
    expect(exifDateToIso("2026:12:26 12:00:00", null)).toBe("2026-12-26T12:00:00+09:00");
  });

  test("after the last day, it returns to Bangkok", () => {
    expect(mealLocal(new Date("2027-01-10T14:30:00Z"), CLOSED)).toBe("2027-01-10T23:30");
    expect(mealLocal(new Date("2027-01-11T05:00:00Z"), CLOSED)).toBe("2027-01-11T12:00");
    expect(mealLocalToIso("2027-01-10T23:30", CLOSED)).toBe("2027-01-10T23:30:00+09:00");
    expect(mealLocalToIso("2027-01-11T12:00", CLOSED)).toBe("2027-01-11T12:00:00+07:00");
  });
});
