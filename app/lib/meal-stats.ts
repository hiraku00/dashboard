/** 食事の推移・履歴の集計。I/O の無い純関数だけ。docs/meal-next-design.md §6・§7。 */

import type { MenuItemView } from "./meal-model.ts";
import { MEAL_TYPES, type MealType } from "./meal-input.ts";
import { emptyNutrients, readNutrients, sumNutrients, type Nutrients } from "./meal-nutrients.ts";
import { shiftDay } from "./day.ts";

export const STATS_MAX_DAYS = 92;

export type StatsRow = { day: string; mealType: string; placeKind: string; status: string; totals: unknown };

export type DayStat = {
  day: string;
  totals: Nutrients;
  /** 食事の種類ごとのエネルギー(kcal) */
  mealTypeKcal: Record<MealType, number>;
  /** 数えた食事の数と、うち外食 */
  mealCount: number;
  outCount: number;
  /** 解析前(数に入らない)の食事の数 */
  pending: number;
};

/** 食事の行(meals の day・meal_type・place_kind・status・totals)から、日ごとの集計を作る。食事のある日だけ返す(日付順) */
export function buildDayStats(rows: StatsRow[]): DayStat[] {
  const byDay = new Map<string, DayStat & { list: Nutrients[] }>();
  for (const row of rows) {
    const stat = byDay.get(row.day) ?? { day: row.day, totals: emptyNutrients(), mealTypeKcal: { breakfast: 0, lunch: 0, dinner: 0, snack: 0 }, mealCount: 0, outCount: 0, pending: 0, list: [] };
    byDay.set(row.day, stat);
    if (row.status !== "ready" && row.status !== "confirmed") { stat.pending += 1; continue; }
    const totals = readNutrients(row.totals);
    if (!totals) continue;
    stat.list.push(totals);
    stat.mealCount += 1;
    if (row.placeKind === "out") stat.outCount += 1;
    if ((MEAL_TYPES as readonly string[]).includes(row.mealType)) stat.mealTypeKcal[row.mealType as MealType] += totals.kcal;
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)).map(({ list, ...stat }) => ({ ...stat, totals: sumNutrients(list) }));
}

/** 期間の日付の並び(from〜to、両端を含む) */
export function dayRange(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to && days.length <= STATS_MAX_DAYS; day = shiftDay(day, 1)) days.push(day);
  return days;
}

/** 数に入る食事がある日だけの平均(記録の無い日は平均に入れない)。key の栄養素 */
export function averageOver(days: DayStat[], key: keyof Nutrients): { average: number; recordedDays: number } {
  const recorded = days.filter((day) => day.mealCount > 0);
  if (!recorded.length) return { average: 0, recordedDays: 0 };
  return { average: recorded.reduce((sum, day) => sum + day.totals[key], 0) / recorded.length, recordedDays: recorded.length };
}

/** 週ごと(月曜はじまり)の平均にまとめる。3か月のように日ごとでは細すぎるとき用。weekStart は週の月曜 */
export function weeklyAverages(days: DayStat[], key: keyof Nutrients): { weekStart: string; average: number; recordedDays: number }[] {
  const weeks = new Map<string, DayStat[]>();
  for (const day of days) {
    const weekday = new Date(`${day.day}T00:00:00Z`).getUTCDay();   // 0=日
    const start = shiftDay(day.day, -((weekday + 6) % 7));
    weeks.set(start, [...(weeks.get(start) ?? []), day]);
  }
  return [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([weekStart, list]) => ({ weekStart, ...averageOver(list, key) }));
}

/** エネルギーの内訳(朝・昼・夜・間食の%)。合計が 0 なら全部 0 */
export function mealTypeShares(days: DayStat[]): Record<MealType, number> {
  const sum: Record<MealType, number> = { breakfast: 0, lunch: 0, dinner: 0, snack: 0 };
  for (const day of days) for (const type of MEAL_TYPES) sum[type] += day.mealTypeKcal[type];
  const total = MEAL_TYPES.reduce((acc, type) => acc + sum[type], 0);
  return Object.fromEntries(MEAL_TYPES.map((type) => [type, total > 0 ? Math.round((sum[type] / total) * 100) : 0])) as Record<MealType, number>;
}

export function outShare(days: DayStat[]): { out: number; total: number; percent: number } {
  const total = days.reduce((acc, day) => acc + day.mealCount, 0);
  const out = days.reduce((acc, day) => acc + day.outCount, 0);
  return { out, total, percent: total > 0 ? Math.round((out / total) * 100) : 0 };
}

/* ───────── 履歴 ───────── */

export type HistoryRow = { id: string; name: string; grams: number; per100: Nutrients; eatenAt: string; placeKind: string; placeName: string; placeUrl: string };
/** 過去の品目(同じ名前でまとめたもの)。量・栄養(100gあたり)・場所は、最後に記録したもの。itemId は、その最後の品目 */
export type HistoryItem = { itemId: string; name: string; grams: number; per100: Nutrients; count: number; lastAt: string;
  placeKind: string; placeName: string; placeUrl: string;
  /** 食材に分けたもの(マイメニューに足すとき)。分けられない品目は空。?parts=1 のときだけ付く */
  parts?: MenuItemView[];
  /** 本人が差し替えた代表の画像(/api/meals/item-images/:id) */
  imageId?: string;
  /** 差し替えが無いとき: この品目を最初に写真付きで記録した食事の写真(/api/meals/photos/:id)。1品だけの食事を優先 */
  photoId?: string };
export const HISTORY_LIMIT = 30;

/** 過去の品目(新しい順)を、同じ名前でまとめる。量・カロリー・場所は最後に記録したもの。回数の多い順(同じなら新しい順) */
export function groupHistory(rows: HistoryRow[], limit = HISTORY_LIMIT): HistoryItem[] {
  const map = new Map<string, HistoryItem>();
  for (const row of rows) {
    const found = map.get(row.name);
    if (found) { found.count += 1; continue; }
    map.set(row.name, { itemId: row.id, name: row.name, grams: row.grams, per100: row.per100, count: 1, lastAt: row.eatenAt, placeKind: row.placeKind, placeName: row.placeName, placeUrl: row.placeUrl });
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt)).slice(0, limit);
}
