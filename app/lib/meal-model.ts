/** 食事記録の画面の形(サーバーが D1 から組み立て、クライアントが描く)。I/O の無い型と純関数だけ。 */

import { emptyNutrients, readNutrients, scaleNutrients, sumNutrients, type Nutrients } from "./meal-nutrients.ts";
import { EMPTY_DETAIL, EMPTY_NOTES, normalizeDetail, normalizeNotes, type AnalysisNotes, type Ingredient, type ItemDetail, type ItemSource, type MealType, type PlaceKind } from "./meal-input.ts";

export type MealStatus = "pending" | "analyzing" | "ready" | "failed" | "confirmed";

export const STATUS_LABEL: Record<MealStatus, string> = {
  pending: "解析待ち",
  analyzing: "解析中",
  ready: "確認待ち",
  failed: "解析できませんでした",
  confirmed: "確定",
};

export type MealItemView = {
  id: string;
  name: string;
  nameTh: string;
  grams: number;
  source: ItemSource;
  confidence: number | null;
  portionNote: string;
  per100: Nutrients;
  ingredients: Ingredient[];
  /** 料理ごとの根拠(写真で見たこと・量の根拠・食べた割合など) */
  detail: ItemDetail;
};

export type MealView = {
  id: string;
  eatenAt: string;
  day: string;
  mealType: MealType;
  placeKind: PlaceKind;
  placeName: string;
  placeUrl: string;
  status: MealStatus;
  error: string;
  note: string;
  photoIds: string[];
  items: MealItemView[];
  totals: Nutrients;
  /** 解析の補足(メモの反映・置いた前提・本人に確かめたいこと) */
  notes: AnalysisNotes;
};

/** マイメニューの食材1つ(成分表か自分の食品の、100gあたりの値つき。画面でグラムを変えたとき、その場で計算するため) */
export type MenuItemView = { foodCode: string; label: string; grams: number; per100: Nutrients; unit?: { name: string; grams: number } };

/** 料理(作り方の違いをまとめたもの。例「鶏むねの調理」= 塩+料理酒 / 塩麹のみ)。作り方ごとに食材とグラム */
export type DishVariantView = { id: string; name: string; items: MenuItemView[] };
export type DishView = { id: string; name: string; variants: DishVariantView[] };

/** マイメニューの部品: 食材そのもの、か、料理の参照(variantId は既定の作り方。空なら先頭) */
export type MenuPartView = ({ kind: "food" } & MenuItemView) | { kind: "dish"; dishId: string; variantId: string };

/** マイメニュー(よく食べる食事の定番セット) */
export type MenuView = { id: string; name: string; mealType: MealType | ""; useCount: number; parts: MenuPartView[] };

/** メニューを食材の並びに開いたもの。料理から来た食材には、料理(dishId・group)と作り方(variantId・variant)が付く */
export type ExpandedItem = MenuItemView & { dishId?: string; group?: string; variantId?: string; variant?: string };

/** 料理の作り方を選ぶ(指定が無い・見つからなければ先頭) */
export function pickVariant(dish: DishView, variantId: string | undefined): DishVariantView | null {
  return dish.variants.find((variant) => variant.id === variantId) ?? dish.variants[0] ?? null;
}

/** メニューを食材の並びに開く。choice は、料理ごとに選んだ作り方({ 料理のid: 作り方のid })。無ければ、メニューの既定。
 *  料理が消されている・食材が無い料理は、出さない */
export function expandMenu(menu: Pick<MenuView, "parts">, dishes: DishView[], choice: Record<string, string> = {}): ExpandedItem[] {
  const result: ExpandedItem[] = [];
  for (const part of menu.parts) {
    if (part.kind === "food") {
      const { kind: _kind, ...item } = part;
      void _kind;
      result.push(item);
      continue;
    }
    const dish = dishes.find((entry) => entry.id === part.dishId);
    const variant = dish ? pickVariant(dish, choice[part.dishId] ?? part.variantId) : null;
    if (!dish || !variant) continue;
    for (const item of variant.items) result.push({ ...item, dishId: dish.id, group: dish.name, variantId: variant.id, variant: variant.name });
  }
  return result;
}

/** 自分で足した食品(成分表に無いソース・調味料など) */
export type CustomFoodView = { foodCode: string; name: string; note: string; per100: Nutrients };

export type MealsModel = {
  today: string;
  day: string;
  /** 最近行った店(新しい順)。名前と、最後に貼った地図リンク(無ければ空)。店を選ぶときの候補 */
  recentPlaces: RecentPlace[];
  /** マイメニュー(使った回数の多い順) */
  menus: MenuView[];
  /** 料理(作り方の違いをまとめたもの) */
  dishes: DishView[];
  /** 自分で足した食品 */
  customFoods: CustomFoodView[];
  /** その日の食事(時刻順) */
  meals: MealView[];
  /** 解析待ち・解析中・確認待ち・失敗の食事(新しい順、日をまたいで) */
  inbox: MealView[];
};

export type RecentPlace = { name: string; url: string };

export type MealRow = Record<string, unknown>;

function parseJson(raw: unknown): unknown {
  try {
    return JSON.parse(String(raw ?? "{}"));
  } catch {
    return null;
  }
}

function parseIngredients(raw: unknown): Ingredient[] {
  try {
    const parsed = JSON.parse(String(raw ?? "[]"));
    return Array.isArray(parsed)
      ? parsed.map((entry) => ({ label: String(entry.label ?? ""), grams: Number(entry.grams) || 0, foodCode: typeof entry.foodCode === "string" ? entry.foodCode : null }))
      : [];
  } catch {
    return [];
  }
}

/** 品目の量(g)に100gあたりの値を掛ける。画面で g を直したときも、保存するときも同じ式 */
export function itemNutrients(item: Pick<MealItemView, "grams" | "per100">): Nutrients {
  return scaleNutrients(item.per100, item.grams);
}

export function itemTotals(items: Pick<MealItemView, "grams" | "per100">[]): Nutrients {
  return sumNutrients(items.map(itemNutrients));
}

/** meals の行と、その食事の写真・品目から、画面の形を作る */
export function mealFromRows(row: MealRow, photoIds: string[], itemRows: MealRow[]): MealView {
  const items = itemRows.map((item): MealItemView => ({
    id: String(item.id),
    name: String(item.name),
    nameTh: String(item.name_th ?? ""),
    grams: Number(item.grams),
    source: item.source as ItemSource,
    confidence: item.confidence === null || item.confidence === undefined ? null : Number(item.confidence),
    portionNote: String(item.portion_note ?? ""),
    per100: readNutrients(item.per100) ?? emptyNutrients(),
    ingredients: parseIngredients(item.ingredients),
    detail: normalizeDetail(parseJson(item.detail)) ?? { ...EMPTY_DETAIL },
  }));
  return {
    id: String(row.id),
    eatenAt: String(row.eaten_at),
    day: String(row.day),
    mealType: row.meal_type as MealType,
    placeKind: row.place_kind as PlaceKind,
    placeName: String(row.place_name ?? ""),
    placeUrl: String(row.place_url ?? ""),
    status: row.status as MealStatus,
    error: String(row.error ?? ""),
    note: String(row.note ?? ""),
    photoIds,
    items,
    totals: itemTotals(items),
    notes: normalizeNotes(parseJson(row.analysis_notes)) ?? { ...EMPTY_NOTES },
  };
}

/** 解析が終わっていて、栄養の合計に数える食事(確認待ちも、推定の値として数える) */
export function countsInTotals(meal: Pick<MealView, "status">): boolean {
  return meal.status === "ready" || meal.status === "confirmed";
}

export function dayTotals(meals: Pick<MealView, "status" | "totals">[]): Nutrients {
  return sumNutrients(meals.filter(countsInTotals).map((meal) => meal.totals));
}

/** 日付(YYYY-MM-DD)を日数ずらす(カレンダー上の計算なので、タイムゾーンは関係しない) */
export function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function timeLabel(eatenAt: string): string {
  return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(eatenAt));
}

const BANGKOK_PARTS = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** 時刻を Asia/Bangkok の "YYYY-MM-DDTHH:mm" にする(フォームの「食べた時刻」。送るときに +07:00 を付ける) */
export function bangkokLocal(date: Date): string {
  const parts = BANGKOK_PARTS.formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${value("year")}-${value("month")}-${value("day")}T${value("hour")}:${value("minute")}`;
}

/** "YYYY-MM-DDTHH:mm"(Asia/Bangkok)をタイムゾーン付きの ISO にする */
export function bangkokLocalToIso(local: string): string {
  return `${local.length === 16 ? `${local}:00` : local}+07:00`;
}
