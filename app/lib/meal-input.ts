/** 食事記録(/meals)の入力の検証と、時刻まわりの純関数。I/O は無い(単体テストが workerd 抜きで読み込める)。
 *  ブラウザの POST /api/meals と PUT /api/meals/:id、Mac の POST /api/meals/:id/analysis が、どれもここを通る。 */

import { emptyNutrients, readNutrients, type Nutrients } from "./meal-nutrients.ts";
import { todoDate } from "./todo-date.ts";

export const MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack"] as const;
export type MealType = (typeof MEAL_TYPES)[number];
export const MEAL_TYPE_LABEL: Record<MealType, string> = { breakfast: "朝", lunch: "昼", dinner: "夜", snack: "間食" };

export const PLACE_KINDS = ["home", "out"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

export const ITEM_SOURCES = ["label", "official", "my_food", "estimate", "manual"] as const;
export type ItemSource = (typeof ITEM_SOURCES)[number];
export const ITEM_SOURCE_LABEL: Record<ItemSource, string> = { label: "表示", official: "公式", my_food: "マイ食品", estimate: "推定", manual: "手入力" };

export const MAX_PHOTOS = 4;
/** ブラウザで縮小した JPEG の上限。長辺1568px・品質0.85なら300〜600KBなので、これを超えるのは縮小を通っていない */
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const MAX_ITEMS = 30;
const MAX_GRAMS = 5000;
const MAX_RAW_CHARS = 20_000;

/** 食事の「日」(1日の境目は他の画面と同じ Asia/Bangkok) */
export function mealDay(eatenAt: string): string {
  return todoDate(new Date(eatenAt));
}

/** 時刻(Asia/Bangkok の時)から、朝・昼・夜・間食の既定を決める */
export function defaultMealType(hour: number): MealType {
  if (hour >= 5 && hour < 10) return "breakfast";
  if (hour >= 10 && hour < 15) return "lunch";
  if (hour >= 15 && hour < 17) return "snack";
  return "dinner";
}

/** 場所の既定(夜・朝は家、昼・間食は外) */
export function defaultPlaceKind(type: MealType): PlaceKind {
  return type === "lunch" || type === "snack" ? "out" : "home";
}

export function isMealDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** ISO の日時(タイムゾーン付き)を UTC の ISO にそろえる。読めない・遠すぎる未来・古すぎるものは null */
export function normalizeEatenAt(value: unknown, now = new Date()): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return null;
  if (time.getTime() > now.getTime() + 24 * 3600_000) return null;
  if (time.getFullYear() < 2000) return null;
  return time.toISOString();
}

export type MealFields = {
  eatenAt: string;
  day: string;
  mealType: MealType;
  placeKind: PlaceKind;
  placeName: string;
  /** お店の地図リンク(http/https、500字まで)。家の食事は空 */
  placeUrl: string;
  placeLat: number | null;
  placeLng: number | null;
  note: string;
};

const text = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

function coordinate(value: unknown, limit: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
}

/** 地図リンク: 空なら ""、http(s) の URL ならそのまま、それ以外(javascript: など・長すぎる)は null */
export function normalizePlaceUrl(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length > 500) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** 新しい食事のフォーム(撮った時刻・食事の種類・場所・メモ)を検証する */
export function normalizeMealFields(raw: Record<string, unknown>, now = new Date()): { ok: true; fields: MealFields } | { ok: false; error: string } {
  const eatenAt = normalizeEatenAt(raw.eatenAt, now);
  if (!eatenAt) return { ok: false, error: "eatenAtは、タイムゾーン付きのISO日時で指定してください。" };
  if (!MEAL_TYPES.includes(raw.mealType as MealType)) return { ok: false, error: "mealTypeは breakfast・lunch・dinner・snack のどれかです。" };
  if (!PLACE_KINDS.includes(raw.placeKind as PlaceKind)) return { ok: false, error: "placeKindは home か out です。" };
  const placeKind = raw.placeKind as PlaceKind;
  const placeUrl = placeKind === "home" ? "" : normalizePlaceUrl(raw.placeUrl);
  if (placeUrl === null) return { ok: false, error: "placeUrlは、http(s)で始まる500字までのURLにしてください。" };
  return {
    ok: true,
    fields: {
      eatenAt,
      day: mealDay(eatenAt),
      mealType: raw.mealType as MealType,
      placeKind,
      // 家のときは店名を持たない(あとで外へ直しても、消えた店名が残らないように)
      placeName: placeKind === "home" ? "" : text(raw.placeName, 100),
      placeUrl,
      placeLat: coordinate(raw.placeLat, 90),
      placeLng: coordinate(raw.placeLng, 180),
      note: text(raw.note, 300),
    },
  };
}

export type Ingredient = { label: string; grams: number; foodCode: string | null };

/** 料理ごとの根拠(Claude が書く。画面の「内容を見る」に出し、直すときの手がかりにする) */
export type ItemDetail = {
  /** 写真で見たこと(器・大きさの手がかり・調理の様子) */
  observations: string;
  /** 量の根拠(体積・個数・器との比) */
  portionBasis: string;
  /** 迷った候補の料理名 */
  alternatives: string[];
  /** 標準レシピ(dishes.tsv)の dish_id。無ければ "custom" か空 */
  dishRef: string;
  /** 食べた割合(0〜1) */
  eatenRatio: number;
  /** 調理法(none・stir_fry・pan_fry・deep_fry・boil・grill・raw) */
  cooking: string;
  /** コードの確認で付けた注意(「エネルギーが標準の範囲外」など) */
  flags: string[];
};

export const EMPTY_DETAIL: ItemDetail = { observations: "", portionBasis: "", alternatives: [], dishRef: "", eatenRatio: 1, cooking: "", flags: [] };

/** 解析全体の補足(メモの反映・置いた前提・本人に確かめたいこと) */
export type AnalysisNotes = { memoApplied: string[]; assumptions: string[]; questions: string[] };

export const EMPTY_NOTES: AnalysisNotes = { memoApplied: [], assumptions: [], questions: [] };

const MAX_NOTE_LINES = 12;

function lines(value: unknown, maxLines: number, maxChars: number): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const entry of value.slice(0, maxLines)) {
    if (typeof entry !== "string") return null;
    const line = entry.replace(/\s+/g, " ").trim().slice(0, maxChars);
    if (line) result.push(line);
  }
  return result;
}

export function normalizeDetail(raw: unknown): ItemDetail | null {
  if (raw === undefined || raw === null) return { ...EMPTY_DETAIL };
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const alternatives = lines(record.alternatives, 5, 100);
  const flags = lines(record.flags, 6, 200);
  const ratio = record.eatenRatio;
  if (!alternatives || !flags) return null;
  if (ratio !== undefined && (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0 || ratio > 1)) return null;
  return {
    observations: text(record.observations, 600),
    portionBasis: text(record.portionBasis, 600),
    alternatives,
    dishRef: text(record.dishRef, 60),
    eatenRatio: typeof ratio === "number" ? ratio : 1,
    cooking: text(record.cooking, 20),
    flags,
  };
}

export function normalizeNotes(raw: unknown): AnalysisNotes | null {
  if (raw === undefined || raw === null) return { ...EMPTY_NOTES };
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const memoApplied = lines(record.memoApplied, MAX_NOTE_LINES, 300);
  const assumptions = lines(record.assumptions, MAX_NOTE_LINES, 300);
  const questions = lines(record.questions, 6, 200);
  return memoApplied && assumptions && questions ? { memoApplied, assumptions, questions } : null;
}

export type MealItemInput = {
  name: string;
  nameTh: string;
  grams: number;
  source: ItemSource;
  confidence: number | null;
  portionNote: string;
  per100: Nutrients;
  ingredients: Ingredient[];
  detail: ItemDetail;
};

function normalizeIngredients(raw: unknown): Ingredient[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 40) return null;
  const result: Ingredient[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const record = entry as Record<string, unknown>;
    const label = text(record.label, 100);
    const grams = record.grams;
    if (!label || typeof grams !== "number" || !Number.isFinite(grams) || grams < 0 || grams > MAX_GRAMS) return null;
    result.push({ label, grams, foodCode: typeof record.foodCode === "string" && record.foodCode ? record.foodCode.slice(0, 20) : null });
  }
  return result;
}

/** 品目(料理)の並びを検証する。画面で直した結果と、Mac の解析結果が同じ形 */
export function normalizeItems(raw: unknown): { ok: true; items: MealItemInput[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "itemsは配列で指定してください。" };
  if (raw.length > MAX_ITEMS) return { ok: false, error: `itemsは${MAX_ITEMS}件までです。` };
  const items: MealItemInput[] = [];
  for (const [index, entry] of raw.entries()) {
    const where = `items[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return { ok: false, error: `${where}がオブジェクトではありません。` };
    const record = entry as Record<string, unknown>;
    const name = text(record.name, 100);
    if (!name) return { ok: false, error: `${where}.nameが空です。` };
    const grams = record.grams;
    if (typeof grams !== "number" || !Number.isFinite(grams) || grams <= 0 || grams > MAX_GRAMS) return { ok: false, error: `${where}.gramsは0より大きく${MAX_GRAMS}以下の数にしてください。` };
    const source = record.source ?? "estimate";
    if (!ITEM_SOURCES.includes(source as ItemSource)) return { ok: false, error: `${where}.sourceが正しくありません。` };
    const per100 = readNutrients(record.per100);
    if (!per100) return { ok: false, error: `${where}.per100は、栄養の値(0以上の数)のオブジェクトにしてください。` };
    const ingredients = normalizeIngredients(record.ingredients);
    if (!ingredients) return { ok: false, error: `${where}.ingredientsが正しくありません。` };
    const detail = normalizeDetail(record.detail);
    if (!detail) return { ok: false, error: `${where}.detailが正しくありません(eatenRatioは0〜1)。` };
    const confidence = record.confidence;
    items.push({
      name,
      nameTh: text(record.nameTh, 100),
      grams,
      source: source as ItemSource,
      confidence: typeof confidence === "number" && Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : null,
      portionNote: text(record.portionNote, 200),
      per100,
      ingredients,
      detail,
    });
  }
  return { ok: true, items };
}

export type AnalysisInput =
  | { ok: true; status: "ready"; items: MealItemInput[]; notes: AnalysisNotes; promptVersion: string; model: string; seconds: number | null; raw: string }
  | { ok: true; status: "failed"; error: string; promptVersion: string; model: string; seconds: number | null; raw: string };

/** Mac の解析結果({ status: "ready", items, model, seconds, raw } か { status: "failed", error })を検証する */
export function normalizeAnalysis(raw: unknown): AnalysisInput | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "本文がオブジェクトではありません。" };
  const body = raw as Record<string, unknown>;
  const model = text(body.model, 80);
  const seconds = typeof body.seconds === "number" && Number.isFinite(body.seconds) && body.seconds >= 0 ? body.seconds : null;
  const rawText = typeof body.raw === "string" ? body.raw.slice(0, MAX_RAW_CHARS) : "";
  const promptVersion = text(body.promptVersion, 20);
  if (body.status === "failed") {
    return { ok: true, status: "failed", error: text(body.error, 500) || "解析に失敗しました。", promptVersion, model, seconds, raw: rawText };
  }
  if (body.status !== "ready") return { ok: false, error: "statusは ready か failed です。" };
  const items = normalizeItems(body.items);
  if (!items.ok) return items;
  if (!items.items.length) return { ok: true, status: "failed", error: "食べ物が見つかりませんでした。", promptVersion, model, seconds, raw: rawText };
  const notes = normalizeNotes(body.notes);
  if (!notes) return { ok: false, error: "notesが正しくありません(memoApplied・assumptions・questions は文字列の配列)。" };
  return { ok: true, status: "ready", items: items.items, notes, promptVersion, model, seconds, raw: rawText };
}

/** 成分表の取り込み(POST /api/meals/foods)の1件。キーは food_composition の列 */
export type FoodInput = { foodCode: string; name: string; values: Nutrients };

export function normalizeFood(raw: unknown): FoodInput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const foodCode = typeof record.foodCode === "string" ? record.foodCode.trim() : "";
  const name = text(record.name, 200);
  const values = readNutrients(record.values);
  if (!/^[0-9A-Za-z_-]{1,20}$/.test(foodCode) || !name || !values) return null;
  return { foodCode, name, values };
}

export const MAX_FOODS_PER_REQUEST = 40;

/* ───────── マイメニュー・自分の食品 ───────── */

/** 食材1つ(成分表か自分の食品の番号と量)。group・variant は、料理(作り方の違いをまとめたもの)から来た食材に付く(記録の品目に残す) */
export type MenuItemInput = { foodCode: string; label: string; grams: number; group?: string; variant?: string; unitName?: string; unitGrams?: number };

/** マイメニューの1つの部品: 食材そのもの、か、料理(作り方の違いをまとめたもの)の参照。料理は、記録のときに作り方(variantId)を選べる */
export type MenuPartInput = ({ kind?: "food" } & MenuItemInput) | { kind: "dish"; dishId: string; variantId: string };
export type MenuInput = { name: string; mealType: MealType | ""; items: MenuPartInput[] };

const FOOD_CODE = /^[0-9A-Za-z_-]{1,20}$/;
const UUID = /^[0-9a-f-]{36}$/;
const VARIANT_ID = /^[0-9A-Za-z_-]{1,40}$/;
const MAX_VARIANTS = 8;

function normalizeMenuItem(entry: unknown, where: string): { ok: true; item: MenuItemInput } | { ok: false; error: string } {
  const record = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
  const foodCode = typeof record?.foodCode === "string" ? record.foodCode.trim() : "";
  const label = text(record?.label, 100);
  const grams = record?.grams;
  if (!FOOD_CODE.test(foodCode)) return { ok: false, error: `${where}.foodCodeが正しくありません。` };
  if (!label) return { ok: false, error: `${where}.labelが空です。` };
  if (typeof grams !== "number" || !Number.isFinite(grams) || grams <= 0 || grams > MAX_GRAMS) return { ok: false, error: `${where}.gramsは0より大きく${MAX_GRAMS}以下の数にしてください。` };
  const group = text(record?.group, 60);
  const variant = text(record?.variant, 40);
  // 単位(例: ブロッコリー 1房 = 20g)。名前と1つぶんのグラムが両方あるときだけ持つ。画面で個数(−1/＋1)で量を直せる
  const unitName = text(record?.unitName, 10);
  const unitGrams = record?.unitGrams;
  const hasUnit = unitName !== "" || (unitGrams !== undefined && unitGrams !== null);
  if (hasUnit && (!unitName || typeof unitGrams !== "number" || !Number.isFinite(unitGrams) || unitGrams <= 0 || unitGrams > MAX_GRAMS)) {
    return { ok: false, error: `${where}の単位は、名前(10字まで)と、1つぶんのグラム(0より大きく${MAX_GRAMS}以下)を両方入れてください。` };
  }
  return { ok: true, item: { foodCode, label, grams, ...(group ? { group } : {}), ...(variant ? { variant } : {}), ...(hasUnit ? { unitName, unitGrams: unitGrams as number } : {}) } };
}

/** 食材の並び(料理の作り方の中身か、メニューから記録するときの、その日の食材とグラム)。成分表の食品番号と量だけを持つ */
export function normalizeMenuItems(raw: unknown): { ok: true; items: MenuItemInput[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "itemsは配列で指定してください。" };
  if (!raw.length) return { ok: false, error: "食材を1つ以上入れてください。" };
  if (raw.length > MAX_ITEMS) return { ok: false, error: `食材は${MAX_ITEMS}個までです。` };
  const items: MenuItemInput[] = [];
  for (const [index, entry] of raw.entries()) {
    const item = normalizeMenuItem(entry, `items[${index}]`);
    if (!item.ok) return item;
    items.push(item.item);
  }
  return { ok: true, items };
}

/** メニューの部品の並び(食材と、料理の参照) */
export function normalizeMenuParts(raw: unknown): { ok: true; parts: MenuPartInput[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "itemsは配列で指定してください。" };
  if (!raw.length) return { ok: false, error: "食材か料理を1つ以上入れてください。" };
  if (raw.length > MAX_ITEMS) return { ok: false, error: `部品は${MAX_ITEMS}個までです。` };
  const parts: MenuPartInput[] = [];
  const dishes = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const record = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
    if (record?.kind === "dish") {
      const dishId = typeof record.dishId === "string" ? record.dishId : "";
      const variantId = record.variantId === undefined || record.variantId === null ? "" : record.variantId;
      if (!UUID.test(dishId)) return { ok: false, error: `items[${index}].dishIdが正しくありません。` };
      if (typeof variantId !== "string" || (variantId !== "" && !VARIANT_ID.test(variantId))) return { ok: false, error: `items[${index}].variantIdが正しくありません。` };
      if (dishes.has(dishId)) return { ok: false, error: "同じ料理を2回入れることはできません。" };
      dishes.add(dishId);
      parts.push({ kind: "dish", dishId, variantId });
      continue;
    }
    const item = normalizeMenuItem(entry, `items[${index}]`);
    if (!item.ok) return item;
    parts.push({ kind: "food", ...item.item });
  }
  return { ok: true, parts };
}

export function normalizeMenu(raw: unknown): { ok: true; menu: MenuInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "本文がオブジェクトではありません。" };
  const record = raw as Record<string, unknown>;
  const name = text(record.name, 60);
  if (!name) return { ok: false, error: "メニューの名前を入れてください。" };
  const mealType = record.mealType ?? "";
  if (mealType !== "" && !MEAL_TYPES.includes(mealType as MealType)) return { ok: false, error: "mealTypeは breakfast・lunch・dinner・snack か空です。" };
  const parts = normalizeMenuParts(record.items);
  if (!parts.ok) return parts;
  return { ok: true, menu: { name, mealType: mealType as MealType | "", items: parts.parts } };
}

/** 料理(作り方の違いをまとめたもの): 例「鶏むねの調理」= 塩+料理酒 / 塩麹のみ / … それぞれが食材とグラムの並び */
export type DishVariantInput = { id: string; name: string; items: MenuItemInput[] };
export type DishInput = { name: string; variants: DishVariantInput[] };

export function normalizeDish(raw: unknown): { ok: true; dish: DishInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "本文がオブジェクトではありません。" };
  const record = raw as Record<string, unknown>;
  const name = text(record.name, 60);
  if (!name) return { ok: false, error: "料理の名前を入れてください。" };
  if (!Array.isArray(record.variants) || !record.variants.length) return { ok: false, error: "作り方(バリエーション)を1つ以上入れてください。" };
  if (record.variants.length > MAX_VARIANTS) return { ok: false, error: `作り方は${MAX_VARIANTS}つまでです。` };
  const variants: DishVariantInput[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of record.variants.entries()) {
    const variant = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
    const variantName = text(variant?.name, 40);
    if (!variantName) return { ok: false, error: `variants[${index}]に名前を入れてください(例: 塩+料理酒)。` };
    const given = variant?.id;
    if (given !== undefined && given !== null && (typeof given !== "string" || !VARIANT_ID.test(given))) return { ok: false, error: `variants[${index}].idが正しくありません。` };
    const id = typeof given === "string" && given ? given : crypto.randomUUID();
    if (seen.has(id)) return { ok: false, error: "作り方のidが重なっています。" };
    seen.add(id);
    const items = normalizeMenuItems(variant?.items);
    if (!items.ok) return { ok: false, error: `variants[${index}]: ${items.error}` };
    variants.push({ id, name: variantName, items: items.items.map(({ foodCode, label, grams, unitName, unitGrams }) => ({ foodCode, label, grams, ...(unitName ? { unitName, unitGrams } : {}) })) });
  }
  return { ok: true, dish: { name, variants } };
}

export type CustomFoodInput = { name: string; note: string; basisGrams: number; per100: Nutrients };

/** 自分の食品(成分表に無い食品)。栄養表示の「基準量あたり」の値から、100gあたりを出す。
 *  糖質は、書かれていなければ「炭水化物 − 食物繊維」。食塩相当量は、ナトリウム(mg)から換算する。表示に無い項目は 0 */
export function normalizeCustomFood(raw: unknown): { ok: true; food: CustomFoodInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "本文がオブジェクトではありません。" };
  const record = raw as Record<string, unknown>;
  const name = text(record.name, 100);
  if (!name) return { ok: false, error: "食品の名前を入れてください。" };
  const basis = record.basisGrams;
  if (typeof basis !== "number" || !Number.isFinite(basis) || basis < 1 || basis > 1000) return { ok: false, error: "基準量(g)は、1〜1000の数にしてください(栄養表示の「1食分」「100gあたり」の量)。" };
  const values = record.values && typeof record.values === "object" && !Array.isArray(record.values) ? (record.values as Record<string, unknown>) : null;
  if (!values) return { ok: false, error: "valuesが必要です。" };
  const number = (key: string): number | null | "bad" => {
    const value = values[key];
    if (value === undefined || value === null || value === "") return null;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100_000 ? value : "bad";
  };
  const per: Record<string, number | null> = {};
  for (const key of ["kcal", "protein", "fat", "carbs", "sugar", "fiber"]) {
    const value = number(key);
    if (value === "bad") return { ok: false, error: `${key}は0以上の数にしてください。` };
    per[key] = value;
  }
  // ナトリウム(mg)は、values の中でも、本文の直下でも受ける
  const sodiumRaw = record.sodiumMg ?? values.sodiumMg;
  const sodium = sodiumRaw === undefined || sodiumRaw === null || sodiumRaw === "" ? null : typeof sodiumRaw === "number" && Number.isFinite(sodiumRaw) && sodiumRaw >= 0 && sodiumRaw <= 100_000 ? sodiumRaw : "bad";
  if (sodium === "bad") return { ok: false, error: "sodiumMgは0以上の数にしてください。" };
  if (per.kcal === null) return { ok: false, error: "エネルギー(kcal)は必須です。" };
  const round3 = (value: number) => Math.round(value * 1000) / 1000;
  const scale = (value: number | null) => (value === null ? 0 : round3((value * 100) / basis));
  const carbs = scale(per.carbs);
  const fiber = scale(per.fiber);
  const result = emptyNutrients();
  result.kcal = scale(per.kcal);
  result.protein = scale(per.protein);
  result.fat = scale(per.fat);
  result.carbs = carbs;
  result.fiber = fiber;
  result.sugar = per.sugar === null ? Math.max(0, round3(carbs - fiber)) : scale(per.sugar);
  result.salt = sodium === null ? 0 : round3(((sodium * 100) / basis) * 2.54 / 1000);
  const checked = readNutrients(result);
  if (!checked) return { ok: false, error: "100gあたりに直すと大きすぎる値があります。基準量(g)と値を確かめてください。" };
  return { ok: true, food: { name, note: text(record.note, 200), basisGrams: basis, per100: checked } };
}
