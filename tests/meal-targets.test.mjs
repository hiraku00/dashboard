import { describe, expect, test } from "vitest";
import { DEFAULT_PFC, DEFAULT_PROFILE, DEFAULT_TARGET_ROW, dailyTargets, estimatedEnergy, mealShareTargets, pfcGrams, targetInputError, targetStatus } from "../app/lib/meal-targets.ts";
import { ageBand } from "../app/lib/meal-dri.ts";

describe("energy and PFC targets", () => {
  test("age bands", () => {
    expect([17, 18, 29, 30, 49, 50, 64, 65, 90].map(ageBand)).toEqual([0, 0, 0, 1, 1, 2, 2, 3, 3]);
  });
  test("estimated energy = BMR per kg × weight × activity + adjustment", () => {
    // 2026年 - 1990年 = 36歳(30〜49区分)、男性 22.5kcal/kg × 68kg × 1.75
    const profile = { ...DEFAULT_PROFILE, weightKg: 68, activity: "normal", kcalAdjust: -300 };
    expect(estimatedEnergy(profile, "2026-12-02")).toBe(Math.round(22.5 * 68 * 1.75 - 300));
  });
  test("PFC ratios turn into grams (P and C 4 kcal/g, F 9 kcal/g)", () => {
    expect(pfcGrams(2000, { p: 20, f: 25, c: 55 })).toEqual({ protein: 100, fat: 55.6, carbs: 275 });
  });
  test("calc mode ignores the stored kcal; manual mode uses it; no row falls back to the default", () => {
    const calc = { ...DEFAULT_TARGET_ROW, mode: "calc", kcal: 1 };
    expect(dailyTargets(calc, "2026-12-02").kcal.value).toBe(estimatedEnergy(DEFAULT_PROFILE, "2026-12-02"));
    expect(dailyTargets({ ...DEFAULT_TARGET_ROW, kcal: 1800 }, "2026-12-02").kcal.value).toBe(1800);
    expect(dailyTargets(null, "2026-12-02").kcal.value).toBe(2200);
  });
  test("sugar target is carbs minus fiber; overrides replace a nutrient and keep its direction", () => {
    const row = { ...DEFAULT_TARGET_ROW, overrides: { fiber: 25, salt: 6 } };
    const targets = dailyTargets(row, "2026-12-02");
    expect(targets.fiber).toEqual({ value: 25, direction: "min" });
    expect(targets.salt).toEqual({ value: 6, direction: "max" });
    expect(targets.sugar.value).toBeCloseTo(targets.carbs.value - 25, 1);
    expect(targets.cholesterol.direction).toBe("max");
  });
  test("a meal's share is the day's target × its share", () => {
    const daily = dailyTargets(null, "2026-12-02");
    expect(mealShareTargets(daily, "dinner").kcal.value).toBeCloseTo(2200 * 0.35, 1);
    expect(mealShareTargets(daily, "snack").salt.value).toBeCloseTo(daily.salt.value * 0.1, 1);
  });
});

describe("target status", () => {
  const range = { value: 100, direction: "range" };
  const min = { value: 100, direction: "min" };
  const max = { value: 7.5, direction: "max" };
  test("range: under 90% / within 90-110% / over 110%", () => {
    expect(targetStatus(89, range)).toMatchObject({ state: "low", label: "あと 11" });
    expect(targetStatus(90, range)).toMatchObject({ state: "ok", label: "適量" });
    expect(targetStatus(110, range)).toMatchObject({ state: "ok" });
    expect(targetStatus(111, range)).toMatchObject({ state: "over", label: "+11", tone: "warn" });
  });
  test("min: under 100% is low, at or over is reached", () => {
    expect(targetStatus(99, min).label).toBe("あと 1");
    expect(targetStatus(100, min).label).toBe("達成");
    expect(targetStatus(120, min).label).toBe("達成 +20");
  });
  test("max: within is fine, over is red with the excess", () => {
    expect(targetStatus(7.5, max)).toMatchObject({ state: "ok", label: "残り 0" });
    expect(targetStatus(12.71, max)).toMatchObject({ state: "over", label: "+5.2", tone: "danger" });
  });
});

describe("target input validation", () => {
  const ok = { mode: "calc", profile: DEFAULT_PROFILE, kcal: 2200, pfc: DEFAULT_PFC };
  test("accepts a normal input", () => expect(targetInputError(ok)).toBeNull());
  test("rejects ratios that do not total 100%", () => expect(targetInputError({ ...ok, pfc: { p: 20, f: 25, c: 50 } })).toMatch(/合計は100%/));
  test("rejects out-of-range values", () => {
    expect(targetInputError({ ...ok, kcal: 500 })).toMatch(/800/);
    expect(targetInputError({ ...ok, profile: { ...DEFAULT_PROFILE, heightCm: 50 } })).toMatch(/身長/);
    expect(targetInputError({ ...ok, profile: { ...DEFAULT_PROFILE, weightKg: 300 } })).toMatch(/体重/);
    expect(targetInputError({ ...ok, mode: "x" })).toMatch(/mode/);
  });
});
