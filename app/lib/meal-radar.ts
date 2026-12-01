/** 栄養の五角形グラフ(レーダーチャート)の計算。I/O の無い純関数だけ。
 *  軸は、たんぱく質・脂質・炭水化物・食物繊維・塩分の5つ。各軸は「1日の目安に対する割合」。
 *  目安は、日本人の食事摂取基準を参考にした仮置き(成人男性・身体活動レベル「ふつう」)。本人の目標に合わせて直す(DAILY_TARGETS)。 */

import type { Nutrients } from "./meal-nutrients.ts";

export type RadarKey = "protein" | "fat" | "carbs" | "fiber" | "salt";

/** 1日の目安。kcal は中央の表示用、他の5つは各軸の100%の位置 */
export const DAILY_TARGETS: Record<"kcal" | RadarKey, number> = { kcal: 2200, protein: 65, fat: 61, carbs: 300, fiber: 21, salt: 7.5 };

export const RADAR_AXES: { key: RadarKey; label: string; unit: string; digits: number }[] = [
  { key: "protein", label: "たんぱく質", unit: "g", digits: 1 },
  { key: "fat", label: "脂質", unit: "g", digits: 1 },
  { key: "carbs", label: "炭水化物", unit: "g", digits: 1 },
  { key: "fiber", label: "食物繊維", unit: "g", digits: 1 },
  { key: "salt", label: "塩分", unit: "g", digits: 1 },
];

/** 図に描く割合の上限(これ以上は外枠に張り付く。150%) */
export const RADAR_MAX_RATIO = 1.5;

export type RadarAxis = { key: RadarKey; label: string; value: number; target: number; ratio: number; percent: number };

/** 合計と目安から、軸ごとの割合を出す(割合は 0〜RADAR_MAX_RATIO。percent は上限なしの実際の%) */
export function radarAxes(totals: Nutrients, targets: Record<RadarKey, number> = DAILY_TARGETS): RadarAxis[] {
  return RADAR_AXES.map(({ key, label }) => {
    const value = Number(totals[key]) || 0;
    const target = targets[key];
    const raw = target > 0 ? Math.max(0, value / target) : 0;
    return { key, label, value, target, ratio: Math.min(RADAR_MAX_RATIO, Math.max(0, raw)), percent: Math.round(raw * 100) };
  });
}

/** 中心(cx, cy)・半径 radius(100%の位置)の図で、軸 index(上から時計回り)の割合 ratio の点 */
export function radarPoint(index: number, count: number, ratio: number, radius: number, cx: number, cy: number): { x: number; y: number } {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
  return { x: round(cx + Math.cos(angle) * radius * ratio), y: round(cy + Math.sin(angle) * radius * ratio) };
}

const round = (value: number) => Math.round(value * 100) / 100;

/** 多角形の points 属性の文字列 */
export function radarPolygon(ratios: number[], radius: number, cx: number, cy: number): string {
  return ratios.map((ratio, index) => { const point = radarPoint(index, ratios.length, ratio, radius, cx, cy); return `${point.x},${point.y}`; }).join(" ");
}

/** 目安に対する割合の見出し(中央の下に出す、1行) */
export function energyPercent(kcal: number, target: number = DAILY_TARGETS.kcal): number {
  return target > 0 ? Math.round((kcal / target) * 100) : 0;
}
