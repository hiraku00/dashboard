import { describe, expect, test } from "vitest";
import { averageOver, buildDayStats, dayRange, groupHistory, mealTypeShares, outShare, weeklyAverages } from "../app/lib/meal-stats.ts";
import { emptyNutrients, EXTRA_NUTRIENT_KEYS } from "../app/lib/meal-nutrients.ts";
import { extraCoverage, mealFromRows, totalsByType } from "../app/lib/meal-model.ts";
import { normalizePickedItems } from "../app/lib/meal-input.ts";
import { barWidth } from "../app/meals-bars.tsx";

const totals = (values) => JSON.stringify({ ...emptyNutrients(), ...values });
const row = (day, mealType, kcal, extra = {}) => ({ day, mealType, placeKind: "home", status: "confirmed", totals: totals({ kcal }), ...extra });

describe("day stats", () => {
  const days = buildDayStats([
    row("2026-11-03", "dinner", 700), row("2026-11-02", "breakfast", 300), row("2026-11-02", "lunch", 600, { placeKind: "out" }),
    row("2026-11-02", "snack", 999, { status: "pending" }),
  ]);
  test("sums per day in date order, counts only analysed meals, and notes the pending ones", () => {
    expect(days.map((day) => day.day)).toEqual(["2026-11-02", "2026-11-03"]);
    expect(days[0]).toMatchObject({ mealCount: 2, outCount: 1, pending: 1 });
    expect(days[0].totals.kcal).toBe(900);
    expect(days[0].mealTypeKcal).toEqual({ breakfast: 300, lunch: 600, dinner: 0, snack: 0 });
  });
  test("averages only the recorded days; the shares and the out-of-home share follow", () => {
    expect(averageOver(days, "kcal")).toEqual({ average: 800, recordedDays: 2 });
    expect(averageOver([], "kcal")).toEqual({ average: 0, recordedDays: 0 });
    expect(mealTypeShares(days)).toEqual({ breakfast: 19, lunch: 38, dinner: 44, snack: 0 });
    expect(outShare(days)).toEqual({ out: 1, total: 3, percent: 33 });
  });
  test("weekly averages start on Monday", () => {
    const weeks = weeklyAverages(buildDayStats([row("2026-11-01", "lunch", 1000), row("2026-11-02", "lunch", 2000), row("2026-11-08", "lunch", 500)]), "kcal");
    // 2026-11-01 は日曜(前の週)、11-02 は月曜、11-08 は日曜(11-02 の週)
    expect(weeks).toEqual([{ weekStart: "2026-10-26", average: 1000, recordedDays: 1 }, { weekStart: "2026-11-02", average: 1250, recordedDays: 2 }]);
  });
  test("a day range includes both ends", () => {
    expect(dayRange("2026-11-01", "2026-11-03")).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"]);
  });
});

describe("history", () => {
  test("groups the same name, keeping the latest amount, most frequent first", () => {
    const per100 = emptyNutrients();
    const rows = [
      { id: "a", name: "ご飯", grams: 200, per100, eatenAt: "2026-11-03T12:00", placeKind: "home", placeName: "", placeUrl: "" },
      { id: "b", name: "納豆", grams: 50, per100, eatenAt: "2026-11-02T12:00" },
      { id: "c", name: "ご飯", grams: 150, per100, eatenAt: "2026-11-01T12:00", placeKind: "out", placeName: "テスト食堂", placeUrl: "" },
    ];
    const items = groupHistory(rows);
    expect(items.map((item) => [item.name, item.count, item.grams, item.itemId])).toEqual([["ご飯", 2, 200, "a"], ["納豆", 1, 50, "b"]]);
    expect(items[0].placeKind).toBe("home");
    expect(groupHistory(rows, 1)).toHaveLength(1);
  });
});

describe("picked items input", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  test("accepts foods and past items, and rejects bad ones", () => {
    expect(normalizePickedItems([{ kind: "food", foodCode: "01088", label: "ご飯", grams: 200 }, { kind: "past", itemId: id, grams: 50 }]).ok).toBe(true);
    expect(normalizePickedItems([]).ok).toBe(false);
    expect(normalizePickedItems("x").ok).toBe(false);
    expect(normalizePickedItems([{ kind: "food", foodCode: "01088", label: "", grams: 100 }]).ok).toBe(false);
    expect(normalizePickedItems([{ kind: "past", itemId: "nope", grams: 100 }]).ok).toBe(false);
    expect(normalizePickedItems([{ kind: "food", foodCode: "01088", label: "x", grams: 99999 }]).ok).toBe(false);
    expect(normalizePickedItems([{ kind: "other", grams: 1 }]).ok).toBe(false);
  });
});

describe("extra nutrients coverage", () => {
  const meal = (mealType, per100) => mealFromRows({ id: "m", eaten_at: "2026-11-01T05:00:00.000Z", day: "2026-11-01", meal_type: mealType, place_kind: "home", status: "confirmed" }, [], [{ id: "i", name: "x", grams: 100, source: "manual", per100: JSON.stringify(per100), ingredients: "[]" }]);
  test("an item whose saved per100 lacks the added nutrients is unknown, and the day counts known / total", () => {
    const full = Object.fromEntries(EXTRA_NUTRIENT_KEYS.map((key) => [key, 1]));
    const meals = [meal("lunch", { kcal: 100, ...full }), meal("dinner", { kcal: 100 })];
    expect(meals.map((entry) => entry.items[0].hasExtra)).toEqual([true, false]);
    expect(extraCoverage(meals)).toEqual({ known: 1, total: 2 });
    expect(extraCoverage(meals, "lunch")).toEqual({ known: 1, total: 1 });
    expect(totalsByType(meals, "dinner").kcal).toBe(100);
    expect(totalsByType(meals, "snack").kcal).toBe(0);
  });
});

describe("bar width", () => {
  test("100% sits at 80% of the track, 150% fills it", () => {
    expect([0, 0.5, 1, 1.25, 1.5, 3].map(barWidth)).toEqual([0, 40, 80, 90, 100, 100]);
  });
});
