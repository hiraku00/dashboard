import { describe, expect, test } from "vitest";
import { NUTRIENTS, NUTRIENT_KEYS, emptyNutrients, per100FromTotal, readNutrients, scaleNutrients, sumNutrients } from "../app/lib/meal-nutrients.ts";
import { countsInTotals, dayTotals, itemTotals, mealFromRows } from "../app/lib/meal-model.ts";
import { shiftDay } from "../app/lib/day.ts";

const RICE = { ...emptyNutrients(), kcal: 156, carbs: 35.6, fiber: 0.3, sugar: 35.3, protein: 2.5 };

describe("nutrients", () => {
  test("has the 23 items, each key once", () => {
    expect(NUTRIENTS).toHaveLength(23);
    expect(new Set(NUTRIENT_KEYS).size).toBe(23);
    expect(NUTRIENTS.filter((n) => n.group === "main")).toHaveLength(7);
  });

  test("scales per-100g values by grams", () => {
    const scaled = scaleNutrients(RICE, 200);
    expect(scaled.kcal).toBe(312);
    expect(scaled.protein).toBe(5);
    expect(scaleNutrients(RICE, 0).kcal).toBe(0);
  });

  test("sums and converts back to per-100g", () => {
    const total = sumNutrients([scaleNutrients(RICE, 100), scaleNutrients(RICE, 50)]);
    expect(total.kcal).toBe(234);
    expect(per100FromTotal(total, 150).kcal).toBe(156);
    expect(per100FromTotal(total, 0)).toEqual(emptyNutrients());
  });

  test("readNutrients fills missing keys with 0 and rejects bad values", () => {
    expect(readNutrients({ kcal: 10 }).protein).toBe(0);
    expect(readNutrients(JSON.stringify({ kcal: 10 })).kcal).toBe(10);
    expect(readNutrients({ kcal: -1 })).toBeNull();
    expect(readNutrients({ kcal: "10" })).toBeNull();
    expect(readNutrients({ kcal: Number.NaN })).toBeNull();
    expect(readNutrients({ kcal: 1e9 })).toBeNull();
    expect(readNutrients("not json")).toBeNull();
    expect(readNutrients([1])).toBeNull();
    expect(readNutrients(null)).toBeNull();
  });
});

describe("meal model", () => {
  const row = { id: "m1", eaten_at: "2026-12-01T05:00:00.000Z", day: "2026-12-01", meal_type: "lunch", place_kind: "out", place_name: "屋台", status: "ready", error: "", note: "" };
  const items = [
    { id: "i1", name: "ご飯", name_th: "", grams: 200, source: "estimate", confidence: 0.8, portion_note: "", per100: JSON.stringify(RICE), ingredients: "[]" },
    { id: "i2", name: "目玉焼き", name_th: "ไข่ดาว", grams: 50, source: "manual", confidence: null, portion_note: "", per100: JSON.stringify({ kcal: 200 }), ingredients: JSON.stringify([{ label: "鶏卵", grams: 50, foodCode: "12004" }]) },
  ];

  test("builds a meal and totals it from the items (not from a stored total)", () => {
    const meal = mealFromRows(row, ["p1"], items);
    expect(meal.totals.kcal).toBe(412);
    expect(meal.items[1]).toMatchObject({ nameTh: "ไข่ดาว", source: "manual", confidence: null });
    expect(meal.items[1].ingredients).toEqual([{ label: "鶏卵", grams: 50, foodCode: "12004" }]);
    expect(itemTotals(meal.items).kcal).toBe(412);
  });

  test("a broken per100 reads as zeros rather than breaking the page", () => {
    const meal = mealFromRows(row, [], [{ ...items[0], per100: "oops", ingredients: "oops" }]);
    expect(meal.totals.kcal).toBe(0);
    expect(meal.items[0].ingredients).toEqual([]);
  });

  test("the day total counts analysed meals only", () => {
    const ready = { status: "ready", totals: { ...emptyNutrients(), kcal: 400 } };
    const confirmed = { status: "confirmed", totals: { ...emptyNutrients(), kcal: 600 } };
    const pending = { status: "pending", totals: { ...emptyNutrients(), kcal: 999 } };
    expect(dayTotals([ready, confirmed, pending]).kcal).toBe(1000);
    expect(countsInTotals({ status: "failed" })).toBe(false);
  });

  test("shiftDay moves across month and year ends", () => {
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
  });
});
