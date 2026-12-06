/** 食事記録の画面の形(サーバーが D1 から組み立て、クライアントが描く)。I/O の無い型と純関数だけ。 */

import { EXTRA_NUTRIENT_KEYS, emptyNutrients, readNutrients, scaleNutrients, sumNutrients, type Nutrients } from "./meal-nutrients.ts";
import type { TargetRow } from "./meal-targets.ts";
import { EMPTY_DETAIL, EMPTY_NOTES, normalizeAnswers, normalizeDetail, normalizeNotes, type AnalysisNotes, type QuestionAnswer, type Ingredient, type ItemDetail, type ItemSource, type MealType, type PlaceKind } from "./meal-input.ts";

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
  /** per100 に、後から足した栄養素(リン・亜鉛・葉酸・コレステロール)の値が入っているか。古い記録は false(値は「不明」) */
  hasExtra: boolean;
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
  /** 最後に変わった時刻。保存のときに baseUpdatedAt として送り返すと、ほかの画面で直されていたら 409 になる */
  updatedAt: string;
  photoIds: string[];
  items: MealItemView[];
  totals: Nutrients;
  /** 解析の補足(メモの反映・置いた前提・本人に確かめたいこと) */
  notes: AnalysisNotes;
  /** 「確かめたいこと」への本人の答え(メモとは別に持ち、解析し直すときに解析へ渡す) */
  answers: QuestionAnswer[];
};

/** マイメニューの食材1つ(成分表か自分の食品の、100gあたりの値つき。画面でグラムを変えたとき、その場で計算するため) */
export type MenuItemView = { foodCode: string; label: string; grams: number; per100: Nutrients; unit?: { name: string; grams: number } };

/** マイメニュー(よく食べる食事の定番セット。食材と量を並べた平らなもの) */
export type MenuView = { id: string; name: string; mealType: MealType | ""; useCount: number; items: MenuItemView[] };

/** 自分で足した食品(成分表に無いソース・調味料など) */
export type CustomFoodView = { foodCode: string; name: string; note: string; per100: Nutrients };

export type MealsModel = {
  today: string;
  day: string;
  /** 最近行った店(新しい順)。名前と、最後に貼った地図リンク(無ければ空)。店を選ぶときの候補 */
  recentPlaces: RecentPlace[];
  /** マイメニュー(使った回数の多い順) */
  menus: MenuView[];
  /** 自分で足した食品 */
  customFoods: CustomFoodView[];
  /** その日に効いている目標(まだ設定していなければ null。画面は仮の値を使う) */
  target: TargetRow | null;
  /** その日の体重の記録と、直近の体重(あれば) */
  body: { today: BodyLog | null; latest: BodyLog | null; previous: BodyLog | null };
  /** その日の食事(時刻順) */
  meals: MealView[];
  /** 解析待ち・解析中・確認待ち・失敗の食事(新しい順、日をまたいで) */
  inbox: MealView[];
};

export type BodyLog = { day: string; weightKg: number; bodyFatPct: number | null };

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

/** per100(JSON)に、後から足した栄養素のキーが全部あるか */
function hasExtraKeys(raw: unknown): boolean {
  const value = parseJson(raw);
  return Boolean(value && typeof value === "object" && EXTRA_NUTRIENT_KEYS.every((key) => key in (value as Record<string, unknown>)));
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
    hasExtra: hasExtraKeys(item.per100),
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
    updatedAt: String(row.updated_at ?? ""),
    photoIds,
    items,
    totals: itemTotals(items),
    notes: normalizeNotes(parseJson(row.analysis_notes)) ?? { ...EMPTY_NOTES },
    answers: normalizeAnswers(parseJson(row.analysis_answers)) ?? [],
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

/** 食事の種類で絞った合計(解析前の食事は数えない) */
export function totalsByType(meals: Pick<MealView, "status" | "totals" | "mealType">[], mealType: MealType | "all"): Nutrients {
  return sumNutrients(meals.filter((meal) => countsInTotals(meal) && (mealType === "all" || meal.mealType === mealType)).map((meal) => meal.totals));
}

/** 後から足した栄養素の値がそろっている品目の数(数えた食事の品目だけ)。そろっていない項目は、画面に「n品中m品」と出す */
export function extraCoverage(meals: Pick<MealView, "status" | "items" | "mealType">[], mealType: MealType | "all" = "all"): { known: number; total: number } {
  const items = meals.filter((meal) => countsInTotals(meal) && (mealType === "all" || meal.mealType === mealType)).flatMap((meal) => meal.items);
  return { known: items.filter((item) => item.hasExtra).length, total: items.length };
}
