import { describe, expect, test } from "vitest";
import { defaultMealType, defaultPlaceKind, isMealDay, mealDay, normalizeAnalysis, normalizeDetail, normalizeEatenAt, normalizeFood, normalizeItems, normalizeMealFields, normalizeNotes } from "../app/lib/meal-input.ts";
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
