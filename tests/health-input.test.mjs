import { describe, expect, test } from "vitest";
import { buildSleepNights, normalizeLocalTime, parseHealthPayload, readBodyFat, readDayText, readNumber, readSleepStage, unionMinutes } from "../app/lib/health-input.ts";

const NOW = new Date("2026-12-06T02:00:00Z"); // バンコクで 12/6 09:00
const sample = (start, end, stage) => ({ start, end, stage });

describe("values from the shortcut", () => {
  test("numbers are read from strings with commas and units, empty is missing", () => {
    expect(readNumber("8,123")).toBe(8123);
    expect(readNumber("6.12 km")).toBe(6.12);
    expect(readNumber(42)).toBe(42);
    expect(readNumber("")).toBe(null);
    expect(readNumber("abc")).toBe(null);
  });

  test("body fat given as a fraction becomes a percentage", () => {
    expect(readBodyFat(0.182)).toBe(18.2);
    expect(readBodyFat("18.2%")).toBe(18.2);
    expect(readBodyFat(95)).toBe(null);
  });

  test("sleep stages are read in English and Japanese", () => {
    expect(["In Bed", "Asleep", "Core", "Deep", "REM", "Awake"].map(readSleepStage)).toEqual(["inBed", "asleep", "core", "deep", "rem", "awake"]);
    expect(["ベッド内", "睡眠中", "コア", "深い", "レム", "覚醒中"].map(readSleepStage)).toEqual(["inBed", "asleep", "core", "deep", "rem", "awake"]);
    expect(readSleepStage("???")).toBe(null);
  });

  test("times keep their offset; UTC times are shown in Bangkok time", () => {
    expect(normalizeLocalTime("2026-12-05T23:40:12+07:00")?.iso).toBe("2026-12-05T23:40+07:00");
    expect(normalizeLocalTime("2026-12-05T16:40:00Z")?.iso).toBe("2026-12-05T23:40+07:00");
    expect(normalizeLocalTime("yesterday")).toBe(null);
  });

  test("overlapping intervals are counted once", () => {
    const t = (hhmm) => Date.parse(`2026-12-05T${hhmm}:00Z`);
    expect(unionMinutes([[t("00:00"), t("01:00")], [t("00:30"), t("02:00")], [t("03:00"), t("03:10")]])).toBe(130);
  });
});

describe("sleep nights", () => {
  test("a night is attributed to the day you woke up, with stages summed and gaps under 90 minutes joined", () => {
    const parsed = parseHealthPayload({
      sleepFrom: "2026-12-05",
      sleep: [
        sample("2026-12-05T23:00:00+07:00", "2026-12-06T07:30:00+07:00", "In Bed"),
        sample("2026-12-05T23:20:00+07:00", "2026-12-06T01:00:00+07:00", "Core"),
        sample("2026-12-06T01:00:00+07:00", "2026-12-06T02:00:00+07:00", "Deep"),
        sample("2026-12-06T02:00:00+07:00", "2026-12-06T02:10:00+07:00", "Awake"),
        sample("2026-12-06T02:10:00+07:00", "2026-12-06T03:00:00+07:00", "REM"),
        // 1時間の中断のあと、また眠る(同じ晩)
        sample("2026-12-06T04:00:00+07:00", "2026-12-06T07:00:00+07:00", "Core"),
        // iPhone の記録が Watch と重なっても二重に数えない
        sample("2026-12-05T23:30:00+07:00", "2026-12-06T00:30:00+07:00", "Asleep"),
      ],
    }, NOW);
    expect(parsed.ok).toBe(true);
    expect(parsed.payload.nights).toEqual([{
      day: "2026-12-06", startAt: "2026-12-05T23:20+07:00", endAt: "2026-12-06T07:00+07:00",
      asleepMin: 100 + 60 + 50 + 180, inBedMin: 510, coreMin: 100 + 180, deepMin: 60, remMin: 50, awakeMin: 10,
    }]);
  });

  test("a nap is not the night's sleep; the longest block on the day is", () => {
    const nights = buildSleepNights([
      { start: "2026-12-05T00:00+07:00", end: "2026-12-05T06:00+07:00", startMs: Date.parse("2026-12-05T00:00+07:00"), endMs: Date.parse("2026-12-05T06:00+07:00"), stage: "asleep" },
      { start: "2026-12-05T14:00+07:00", end: "2026-12-05T14:30+07:00", startMs: Date.parse("2026-12-05T14:00+07:00"), endMs: Date.parse("2026-12-05T14:30+07:00"), stage: "asleep" },
    ]);
    expect(nights).toHaveLength(1);
    expect(nights[0].asleepMin).toBe(360);
  });

  test("nights that ended before sleepFrom are dropped (their start may be outside what was sent)", () => {
    const parsed = parseHealthPayload({
      days: [{ day: "2026-12-05", steps: 100 }],
      sleep: [
        sample("2026-12-04T03:00:00+07:00", "2026-12-04T07:00:00+07:00", "Asleep"),
        sample("2026-12-04T23:00:00+07:00", "2026-12-05T07:00:00+07:00", "Asleep"),
      ],
    }, NOW);
    expect(parsed.payload.nights.map((night) => night.day)).toEqual(["2026-12-05"]);
  });
});

describe("payload", () => {
  test("days keep only what was sent and readable; bad values become warnings", () => {
    const parsed = parseHealthPayload({ days: [
      { day: "2026-12-05", steps: "8,123", distanceKm: "6.1", activeKcal: "", restingHr: 58, hrv: "abc", weightKg: "70.24", bodyFatPct: 0.182 },
      { day: "2026-13-01", steps: 1 },
      { day: "2026-12-09", steps: 1 },
    ] }, NOW);
    expect(parsed.ok).toBe(true);
    expect(parsed.payload.days).toEqual([{ day: "2026-12-05", metrics: { steps: 8123, distance_km: 6.1, resting_hr: 58 }, weightKg: 70.2, bodyFatPct: 18.2 }]);
    expect(parsed.payload.warnings).toHaveLength(3);
  });

  test("unknown sleep stages are reported once", () => {
    const parsed = parseHealthPayload({ sleep: [sample("2026-12-05T23:00:00+07:00", "2026-12-06T06:00:00+07:00", "Zzz"), sample("2026-12-05T23:00:00+07:00", "2026-12-06T06:00:00+07:00", "Zzz")] }, NOW);
    expect(parsed.payload.warnings).toEqual(['睡眠の段階の名前が分からない記録を飛ばしました: "Zzz"']);
  });

  test("the wrong shape is refused", () => {
    expect(parseHealthPayload(null).ok).toBe(false);
    expect(parseHealthPayload({ days: {} }).ok).toBe(false);
    expect(parseHealthPayload({ days: Array.from({ length: 121 }, () => ({})) }).ok).toBe(false);
  });
});

describe("series lines from the shortcut", () => {
  test("dates written as text are read in the forms the phone produces", () => {
    expect(readDayText("2026/12/04, 7:29")).toBe("2026-12-04");
    expect(readDayText("2026/12/4 7:29")).toBe("2026-12-04");
    expect(readDayText("2026-12-04")).toBe("2026-12-04");
    expect(readDayText("2026年12月4日 7:29")).toBe("2026-12-04");
    expect(readDayText("Dec 4, 2026 at 7:29 AM")).toBe("2026-12-04");
    expect(readDayText("December 4, 2026")).toBe("2026-12-04");
    expect(readDayText("Yesterday, 8:51")).toBe(null);
    expect(readDayText("2026/13/40")).toBe(null);
  });

  test("lines of date|value become per-day rows, merged across items and with days", () => {
    const parsed = parseHealthPayload({
      days: [{ day: "2026-12-05", restingHr: 58 }],
      series: {
        steps: ["2026/12/04, 7:29|13439", "2026/12/05, 8:51|4,663", "2026/12/06, 7:06|0"],
        distanceKm: "2026/12/05 8:51|3.2\n2026/12/04 7:29|9.8",
        weightKg: ["2026/12/05|70.24"],
      },
    }, NOW);
    expect(parsed.ok).toBe(true);
    expect(parsed.payload.warnings).toEqual([]);
    const byDay = Object.fromEntries(parsed.payload.days.map((day) => [day.day, day]));
    expect(Object.keys(byDay).sort()).toEqual(["2026-12-04", "2026-12-05"]);
    expect(byDay["2026-12-04"].metrics).toEqual({ steps: 13439, distance_km: 9.8 });
    expect(byDay["2026-12-05"].metrics).toEqual({ steps: 4663, distance_km: 3.2, resting_hr: 58 });
    expect(byDay["2026-12-05"].weightKg).toBe(70.2);
  });

  test("unreadable lines and unknown items are reported, not fatal", () => {
    const parsed = parseHealthPayload({ series: { steps: ["no date|5", "2026/12/05 8:00", "2026/12/05 8:00|abc", ""], bogus: ["2026/12/05|1"] } }, NOW);
    expect(parsed.ok).toBe(true);
    expect(parsed.payload.days).toEqual([]);
    expect(parsed.payload.warnings).toHaveLength(4);
  });

  test("a wrong shape is refused", () => {
    expect(parseHealthPayload({ series: [] }, NOW).ok).toBe(false);
    expect(parseHealthPayload({ series: { steps: 5 } }, NOW).ok).toBe(false);
    expect(parseHealthPayload({ series: { steps: Array.from({ length: 122 }, () => "2026/12/05|1") } }, NOW).ok).toBe(false);
  });
});

describe("typed lines (type|date|value) from one loop", () => {
  test("every item comes in one list, named in English, Japanese or by key", () => {
    const parsed = parseHealthPayload({
      lines: [
        "Steps|Dec 4, 2026 at 7:29 AM|13439",
        "Walking + Running Distance|Dec 4, 2026 at 7:29 AM|9.84",
        "Active Energy|Dec 4, 2026 at 7:29 AM|512",
        "Resting Heart Rate|Dec 4, 2026 at 7:29 AM|58",
        "Heart Rate Variability|Dec 4, 2026 at 7:29 AM|45",
        "Weight|Dec 4, 2026 at 7:29 AM|70.2",
        "Body Fat Percentage|Dec 4, 2026 at 7:29 AM|0.182",
        "体重|2026/12/05 8:00|70.0",
        "歩数|2026/12/05 8:00|0",
        "bodyFatPct|2026/12/05 8:00|18.1",
      ].join("\n"),
    }, NOW);
    expect(parsed.ok).toBe(true);
    expect(parsed.payload.warnings).toEqual([]);
    const byDay = Object.fromEntries(parsed.payload.days.map((day) => [day.day, day]));
    expect(byDay["2026-12-04"].metrics).toEqual({ steps: 13439, distance_km: 9.84, active_kcal: 512, resting_hr: 58, hrv: 45 });
    expect(byDay["2026-12-04"].weightKg).toBe(70.2);
    expect(byDay["2026-12-04"].bodyFatPct).toBe(18.2);
    expect(byDay["2026-12-05"].metrics).toEqual({});
    expect(byDay["2026-12-05"].weightKg).toBe(70);
    expect(byDay["2026-12-05"].bodyFatPct).toBe(18.1);
  });

  test("Active Calories (the name the Health picker shows) is the active energy", () => {
    const parsed = parseHealthPayload({ lines: ["Active Calories|Dec 4, 2026 at 7:29|608.6991761965987", "アクティブカロリー|2026/12/05 8:00|136.096"] }, NOW);
    expect(parsed.payload.warnings).toEqual([]);
    const byDay = Object.fromEntries(parsed.payload.days.map((day) => [day.day, day]));
    expect(byDay["2026-12-04"].metrics.active_kcal).toBe(609);
    expect(byDay["2026-12-05"].metrics.active_kcal).toBe(136);
  });

  test("sleepLines (start|end|stage text rows) become sleep samples", () => {
    const parsed = parseHealthPayload({
      sleepLines: [
        "Dec 4, 2026 at 23:40|Dec 5, 2026 at 1:10|Core",
        "Dec 5, 2026 at 1:10|Dec 5, 2026 at 2:00|Deep",
        "Dec 5, 2026 at 2:00|Dec 5, 2026 at 6:30 AM|REM",
        "garbage",
      ].join("\n"),
    }, NOW);
    expect(parsed.ok).toBe(true);
    expect(parsed.payload.warnings).toHaveLength(1);
    expect(parsed.payload.nights).toHaveLength(1);
    expect(parsed.payload.nights[0].day).toBe("2026-12-05");
    expect(parsed.payload.nights[0].asleepMin).toBe(410);
    expect(parseHealthPayload({ sleepLines: 5 }, NOW).ok).toBe(false);
  });

  test("unknown types and unreadable lines are reported; a wrong shape is refused", () => {
    const parsed = parseHealthPayload({ lines: ["Mood|2026/12/05|3", "Steps|nodate|3", "justtext", ""] }, NOW);
    expect(parsed.ok).toBe(true);
    expect(parsed.payload.warnings).toHaveLength(3);
    expect(parseHealthPayload({ lines: 5 }, NOW).ok).toBe(false);
    expect(parseHealthPayload({ lines: Array.from({ length: 961 }, () => "Steps|2026/12/05|1") }, NOW).ok).toBe(false);
  });
});
