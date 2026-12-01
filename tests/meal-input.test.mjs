import { describe, expect, test } from "vitest";
import { defaultMealType, defaultPlaceKind, isMealDay, mealDay, normalizeAnalysis, normalizeDetail, normalizeEatenAt, normalizeFood, normalizeItems, normalizeMealFields, normalizeMenu, normalizeMenuItems, normalizeMenuParts, normalizeNotes, normalizeCustomFood, normalizeDish } from "../app/lib/meal-input.ts";
import { emptyNutrients } from "../app/lib/meal-nutrients.ts";

const NOW = new Date("2026-12-01T06:00:00Z");
const per100 = { ...emptyNutrients(), kcal: 156 };
const ITEM = { name: "ガパオライス", nameTh: "ข้าวกะเพรา", grams: 350, source: "estimate", confidence: 0.85, portionNote: "皿は直径25cm", per100, ingredients: [{ label: "精白米 めし", grams: 200, foodCode: "01088" }] };

describe("time", () => {
  test("a meal's day follows Asia/Bangkok, not UTC", () => {
    expect(mealDay("2026-12-01T18:30:00.000Z")).toBe("2026-12-02");
    expect(mealDay("2026-12-01T16:59:59.000Z")).toBe("2026-12-01");
  });

  test("meal type and place default by the hour", () => {
    expect(defaultMealType(7)).toBe("breakfast");
    expect(defaultMealType(12)).toBe("lunch");
    expect(defaultMealType(16)).toBe("snack");
    expect(defaultMealType(20)).toBe("dinner");
    expect(defaultMealType(2)).toBe("dinner");
    expect(defaultPlaceKind("dinner")).toBe("home");
    expect(defaultPlaceKind("breakfast")).toBe("home");
    expect(defaultPlaceKind("lunch")).toBe("out");
  });

  test("normalizeEatenAt keeps real, not-too-future times and converts to UTC", () => {
    expect(normalizeEatenAt("2026-12-01T12:00:00+07:00", NOW)).toBe("2026-12-01T05:00:00.000Z");
    expect(normalizeEatenAt("2026-12-03T12:00:00+07:00", NOW)).toBeNull();
    expect(normalizeEatenAt("yesterday", NOW)).toBeNull();
    expect(normalizeEatenAt("1999-01-01T00:00:00Z", NOW)).toBeNull();
    expect(normalizeEatenAt(undefined, NOW)).toBeNull();
  });

  test("isMealDay rejects dates that do not exist", () => {
    expect(isMealDay("2026-12-01")).toBe(true);
    expect(isMealDay("2026-02-30")).toBe(false);
    expect(isMealDay("2026-1-1")).toBe(false);
  });
});

describe("normalizeMealFields", () => {
  const base = { eatenAt: "2026-12-01T12:00:00+07:00", mealType: "lunch", placeKind: "out", placeName: "  ร้านป้า \n 2号店 ", note: "" };

  test("accepts a form, tidies the name, and derives the day", () => {
    const result = normalizeMealFields({ ...base, placeLat: "13.75", placeLng: "100.5" }, NOW);
    expect(result.ok).toBe(true);
    expect(result.fields).toMatchObject({ day: "2026-12-01", placeName: "ร้านป้า 2号店", placeLat: 13.75, placeLng: 100.5 });
  });

  test("a home meal keeps no shop name", () => {
    expect(normalizeMealFields({ ...base, placeKind: "home" }, NOW).fields.placeName).toBe("");
  });

  test("rejects a bad type, place kind or time; an out-of-range coordinate becomes null", () => {
    expect(normalizeMealFields({ ...base, mealType: "brunch" }, NOW).ok).toBe(false);
    expect(normalizeMealFields({ ...base, placeKind: "park" }, NOW).ok).toBe(false);
    expect(normalizeMealFields({ ...base, eatenAt: "" }, NOW).ok).toBe(false);
    expect(normalizeMealFields({ ...base, placeLat: "123" }, NOW).fields.placeLat).toBeNull();
  });
});

describe("normalizeItems", () => {
  test("accepts items and clamps confidence", () => {
    const result = normalizeItems([{ ...ITEM, confidence: 7 }]);
    expect(result.ok).toBe(true);
    expect(result.items[0]).toMatchObject({ name: "ガパオライス", grams: 350, confidence: 1, source: "estimate" });
  });

  test("source defaults to estimate; ingredients may be left out", () => {
    const rest = { ...ITEM, source: undefined, ingredients: undefined };
    expect(normalizeItems([rest]).items[0]).toMatchObject({ source: "estimate", ingredients: [] });
  });

  test.each([
    ["not an array", {}],
    ["an empty name", [{ ...ITEM, name: " " }]],
    ["zero grams", [{ ...ITEM, grams: 0 }]],
    ["huge grams", [{ ...ITEM, grams: 9000 }]],
    ["string grams", [{ ...ITEM, grams: "350" }]],
    ["an unknown source", [{ ...ITEM, source: "guess" }]],
    ["negative nutrients", [{ ...ITEM, per100: { kcal: -1 } }]],
    ["missing per100", [{ ...ITEM, per100: undefined }]],
    ["a bad ingredient", [{ ...ITEM, ingredients: [{ label: "", grams: 1 }] }]],
    ["31 items", Array.from({ length: 31 }, () => ITEM)],
  ])("rejects %s", (_name, value) => {
    expect(normalizeItems(value).ok).toBe(false);
  });
});

describe("normalizeAnalysis", () => {
  test("a ready result carries the items, model and raw text", () => {
    const result = normalizeAnalysis({ status: "ready", items: [ITEM], model: "sonnet", seconds: 41.2, raw: "{}" });
    expect(result).toMatchObject({ ok: true, status: "ready", model: "sonnet", seconds: 41.2 });
    expect(result.items).toHaveLength(1);
  });

  test("a ready result with no food becomes a failure that says so", () => {
    expect(normalizeAnalysis({ status: "ready", items: [] })).toMatchObject({ ok: true, status: "failed", error: "食べ物が見つかりませんでした。" });
  });

  test("a failed result keeps its message, with a default", () => {
    expect(normalizeAnalysis({ status: "failed", error: "時間切れ" })).toMatchObject({ ok: true, status: "failed", error: "時間切れ" });
    expect(normalizeAnalysis({ status: "failed" }).error).toBe("解析に失敗しました。");
  });

  test("rejects an unknown status or a bad item", () => {
    expect(normalizeAnalysis({ status: "done" }).ok).toBe(false);
    expect(normalizeAnalysis({ status: "ready", items: [{ ...ITEM, grams: -1 }] }).ok).toBe(false);
    expect(normalizeAnalysis(null).ok).toBe(false);
  });

  test("raw text is cut to a size D1 rows can hold", () => {
    expect(normalizeAnalysis({ status: "failed", raw: "x".repeat(50_000) }).raw).toHaveLength(20_000);
  });
});

describe("normalizeFood", () => {
  test("accepts a food with values; rejects a bad code, name or values", () => {
    expect(normalizeFood({ foodCode: "01088", name: "水稲めし 精白米", values: { kcal: 156 } })).toMatchObject({ foodCode: "01088", values: { kcal: 156, protein: 0 } });
    expect(normalizeFood({ foodCode: "a b", name: "x", values: {} })).toBeNull();
    expect(normalizeFood({ foodCode: "1", name: "", values: {} })).toBeNull();
    expect(normalizeFood({ foodCode: "1", name: "x", values: { kcal: -3 } })).toBeNull();
    expect(normalizeFood(null)).toBeNull();
  });
});

describe("item detail (the analysis's grounds)", () => {
  test("an item without detail gets an empty one", () => {
    expect(normalizeItems([ITEM]).items[0].detail).toEqual({ observations: "", portionBasis: "", alternatives: [], dishRef: "", eatenRatio: 1, cooking: "", flags: [] });
  });

  test("keeps and tidies the grounds", () => {
    const detail = normalizeDetail({ observations: "  平皿に\nご飯  ", portionBasis: "皿25cm → 約200g", alternatives: ["ガパオ(鶏)", " "], dishRef: "gapao_moo", eatenRatio: 0.5, cooking: "stir_fry", flags: ["量が多い"] });
    expect(detail).toEqual({ observations: "平皿に ご飯", portionBasis: "皿25cm → 約200g", alternatives: ["ガパオ(鶏)"], dishRef: "gapao_moo", eatenRatio: 0.5, cooking: "stir_fry", flags: ["量が多い"] });
  });

  test.each([["a string", "x"], ["an array", []], ["a ratio over 1", { eatenRatio: 1.5 }], ["a negative ratio", { eatenRatio: -0.1 }], ["alternatives that are not text", { alternatives: [1] }]])("rejects %s", (_name, value) => {
    expect(normalizeDetail(value)).toBeNull();
    expect(normalizeItems([{ ...ITEM, detail: value }]).ok).toBe(false);
  });
});

describe("analysis notes (memo applied, assumptions, questions)", () => {
  test("defaults to empty lists and caps the number of questions", () => {
    expect(normalizeNotes(undefined)).toEqual({ memoApplied: [], assumptions: [], questions: [] });
    expect(normalizeNotes({ questions: ["a", "b", "c", "d", "e", "f", "g", "h"] }).questions).toHaveLength(6);
  });

  test("a ready result carries them, with the prompt version", () => {
    const result = normalizeAnalysis({ status: "ready", items: [ITEM], promptVersion: "2", notes: { memoApplied: ["ご飯を1.4倍にした"], assumptions: ["砂糖5g"], questions: ["豚ですか"] } });
    expect(result).toMatchObject({ ok: true, status: "ready", promptVersion: "2", notes: { memoApplied: ["ご飯を1.4倍にした"], assumptions: ["砂糖5g"], questions: ["豚ですか"] } });
    expect(normalizeAnalysis({ status: "failed", promptVersion: "2" }).promptVersion).toBe("2");
  });

  test("badly shaped notes are refused", () => {
    expect(normalizeAnalysis({ status: "ready", items: [ITEM], notes: { questions: "豚ですか" } }).ok).toBe(false);
    expect(normalizeNotes([])).toBeNull();
  });
});

describe("my menus", () => {
  const ITEMS = [{ foodCode: "11219", label: "鶏むね(皮つき)", grams: 270 }, { foodCode: "C1a2b3c4d", label: "シラチャー", grams: 15 }];

  test("accepts a menu and tidies the name", () => {
    const result = normalizeMenu({ name: "  夜の\n定番 ", mealType: "dinner", items: ITEMS });
    expect(result).toEqual({ ok: true, menu: { name: "夜の 定番", mealType: "dinner", items: ITEMS.map((item) => ({ kind: "food", ...item })) } });
    expect(normalizeMenu({ name: "x", items: ITEMS }).menu.mealType).toBe("");
  });

  test.each([
    ["no name", { name: " ", items: ITEMS }],
    ["a bad meal type", { name: "x", mealType: "brunch", items: ITEMS }],
    ["no items", { name: "x", items: [] }],
    ["items that are not a list", { name: "x", items: "鶏" }],
    ["a bad food code", { name: "x", items: [{ foodCode: "a b", label: "x", grams: 10 }] }],
    ["an empty label", { name: "x", items: [{ foodCode: "1", label: " ", grams: 10 }] }],
    ["zero grams", { name: "x", items: [{ foodCode: "1", label: "x", grams: 0 }] }],
    ["too many items", { name: "x", items: Array.from({ length: 31 }, () => ITEMS[0]) }],
    ["a non-object body", []],
  ])("rejects %s", (_name, value) => {
    expect(normalizeMenu(value).ok).toBe(false);
  });

  test("normalizeMenuItems is what a recording from a menu sends", () => {
    expect(normalizeMenuItems(ITEMS).ok).toBe(true);
    expect(normalizeMenuItems([]).ok).toBe(false);
  });
});

describe("custom foods (from a nutrition label)", () => {
  test("converts the label's per-serving values to per 100 g, with sodium turned into salt", () => {
    // 1食分15gあたり: 15kcal・炭水化物3.5g・食物繊維0.3g・ナトリウム450mg
    const result = normalizeCustomFood({ name: "シラチャーソース", basisGrams: 15, values: { kcal: 15, protein: 0.3, fat: 0.1, carbs: 3.5, fiber: 0.3 }, sodiumMg: 450, note: "ボトルの表示" });
    expect(result.ok).toBe(true);
    expect(result.food.per100).toMatchObject({ kcal: 100, protein: 2, fat: 0.667, carbs: 23.333, fiber: 2, sugar: 21.333, vit_a: 0 });
    expect(result.food.per100.salt).toBeCloseTo((450 * 100 / 15) * 2.54 / 1000, 2);
    expect(result.food).toMatchObject({ name: "シラチャーソース", note: "ボトルの表示", basisGrams: 15 });
  });

  test("a written sugar is used as it is; a per-100g label is kept", () => {
    const result = normalizeCustomFood({ name: "x", basisGrams: 100, values: { kcal: 106, carbs: 23.8, sugar: 21.1, fiber: 0 } });
    expect(result.food.per100).toMatchObject({ kcal: 106, carbs: 23.8, sugar: 21.1, salt: 0 });
  });

  test.each([
    ["no name", { name: "", basisGrams: 100, values: { kcal: 1 } }],
    ["no energy", { name: "x", basisGrams: 100, values: { protein: 1 } }],
    ["a zero basis", { name: "x", basisGrams: 0, values: { kcal: 1 } }],
    ["a huge basis", { name: "x", basisGrams: 5000, values: { kcal: 1 } }],
    ["a negative value", { name: "x", basisGrams: 100, values: { kcal: -1 } }],
    ["a text value", { name: "x", basisGrams: 100, values: { kcal: "100" } }],
    ["a negative sodium", { name: "x", basisGrams: 100, values: { kcal: 1 }, sodiumMg: -5 }],
    ["values that blow up per 100 g", { name: "x", basisGrams: 1, values: { kcal: 50000 } }],
    ["no values", { name: "x", basisGrams: 100 }],
  ])("rejects %s", (_name, value) => {
    expect(normalizeCustomFood(value).ok).toBe(false);
  });
});

describe("dishes (the same dish made in different ways)", () => {
  const CHICKEN = { foodCode: "11219", label: "鶏むね(皮つき)", grams: 270 };
  const DISH = { name: "鶏むねの調理", variants: [{ id: "salt-sake", name: "塩+料理酒", items: [CHICKEN, { foodCode: "17012", label: "塩", grams: 1.5 }] }, { name: "塩麹のみ", items: [CHICKEN, { foodCode: "C1a2b3c4d", label: "塩麹", grams: 30 }] }] };

  test("accepts a dish, keeps given method ids and makes ids for the rest", () => {
    const result = normalizeDish(DISH);
    expect(result.ok).toBe(true);
    expect(result.dish.variants.map((variant) => variant.name)).toEqual(["塩+料理酒", "塩麹のみ"]);
    expect(result.dish.variants[0].id).toBe("salt-sake");
    expect(result.dish.variants[1].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.dish.variants[0].items).toEqual([CHICKEN, { foodCode: "17012", label: "塩", grams: 1.5 }]);
  });

  test("a dish's foods carry no group or variant of their own", () => {
    const result = normalizeDish({ name: "x", variants: [{ name: "a", items: [{ ...CHICKEN, group: "他の料理", variant: "他の作り方" }] }] });
    expect(result.dish.variants[0].items).toEqual([CHICKEN]);
  });

  test.each([
    ["no name", { ...DISH, name: " " }],
    ["no methods", { name: "x", variants: [] }],
    ["methods that are not a list", { name: "x", variants: "塩" }],
    ["a method without a name", { name: "x", variants: [{ name: " ", items: [CHICKEN] }] }],
    ["a method without foods", { name: "x", variants: [{ name: "a", items: [] }] }],
    ["a bad food in a method", { name: "x", variants: [{ name: "a", items: [{ ...CHICKEN, grams: 0 }] }] }],
    ["a repeated method id", { name: "x", variants: [{ id: "a", name: "a", items: [CHICKEN] }, { id: "a", name: "b", items: [CHICKEN] }] }],
    ["a bad method id", { name: "x", variants: [{ id: "a b", name: "a", items: [CHICKEN] }] }],
    ["nine methods", { name: "x", variants: Array.from({ length: 9 }, (_, index) => ({ name: `m${index}`, items: [CHICKEN] })) }],
  ])("rejects %s", (_name, value) => {
    expect(normalizeDish(value).ok).toBe(false);
  });

  const DISH_ID = "00000000-0000-4000-8000-0000000000d1";

  test("a menu may hold dishes and foods, each dish once", () => {
    const result = normalizeMenu({ name: "夜の定番", mealType: "dinner", items: [{ kind: "dish", dishId: DISH_ID, variantId: "salt-sake" }, CHICKEN] });
    expect(result.ok).toBe(true);
    expect(result.menu.items).toEqual([{ kind: "dish", dishId: DISH_ID, variantId: "salt-sake" }, { kind: "food", ...CHICKEN }]);
    expect(normalizeMenuParts([{ kind: "dish", dishId: DISH_ID }]).parts).toEqual([{ kind: "dish", dishId: DISH_ID, variantId: "" }]);
  });

  test.each([
    ["the same dish twice", [{ kind: "dish", dishId: DISH_ID }, { kind: "dish", dishId: DISH_ID }]],
    ["a dish id that is not an id", [{ kind: "dish", dishId: "nope" }]],
    ["a bad method id", [{ kind: "dish", dishId: DISH_ID, variantId: "a b" }]],
    ["no parts", []],
  ])("a menu rejects %s", (_name, items) => {
    expect(normalizeMenu({ name: "x", items }).ok).toBe(false);
  });

  test("a recording's foods may name their dish and method", () => {
    const result = normalizeMenuItems([{ ...CHICKEN, group: " 鶏むねの調理 ", variant: "塩麹のみ" }, { foodCode: "06395", label: "ブロッコリー", grams: 100 }]);
    expect(result.items).toEqual([{ ...CHICKEN, group: "鶏むねの調理", variant: "塩麹のみ" }, { foodCode: "06395", label: "ブロッコリー", grams: 100 }]);
  });
});

describe("units (adjust by count: 1房 = 20g)", () => {
  const BROCCOLI = { foodCode: "06395", label: "ブロッコリー", grams: 100 };

  test("a food may carry a unit, and keeps it in a menu and in a dish's method", () => {
    const withUnit = { ...BROCCOLI, unitName: " 房 ", unitGrams: 20 };
    expect(normalizeMenuItems([withUnit]).items[0]).toEqual({ ...BROCCOLI, unitName: "房", unitGrams: 20 });
    expect(normalizeMenu({ name: "x", items: [withUnit] }).menu.items[0]).toEqual({ kind: "food", ...BROCCOLI, unitName: "房", unitGrams: 20 });
    const dish = normalizeDish({ name: "付け合わせ", variants: [{ name: "a", items: [{ ...withUnit, group: "無視される" }] }] });
    expect(dish.dish.variants[0].items).toEqual([{ ...BROCCOLI, unitName: "房", unitGrams: 20 }]);
  });

  test("no unit leaves the food as it was", () => {
    expect(normalizeMenuItems([BROCCOLI]).items[0]).toEqual(BROCCOLI);
    expect(normalizeMenuItems([{ ...BROCCOLI, unitName: "", unitGrams: null }]).ok).toBe(true);
  });

  test.each([
    ["a name without grams", { unitName: "房" }],
    ["grams without a name", { unitGrams: 20 }],
    ["zero grams", { unitName: "房", unitGrams: 0 }],
    ["text grams", { unitName: "房", unitGrams: "20" }],
    ["huge grams", { unitName: "房", unitGrams: 99999 }],
  ])("rejects %s", (_name, unit) => {
    expect(normalizeMenuItems([{ ...BROCCOLI, ...unit }]).ok).toBe(false);
  });
});
