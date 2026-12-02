/** 日本人の食事摂取基準(2025年版)を参考にした、性別・年齢区分ごとの1日の値。I/O の無い定数だけ。
 *  年齢区分は 18〜29・30〜49・50〜64・65以上(AGE_BANDS)。値は参考のための概算なので、本人の事情(医師の指示など)があれば、
 *  設定画面で直す(overrides)。公式の表と差があれば、ここを直す(1か所)。
 *  向き: min=これ以上とりたい(推奨量・目安量・目標量の下限) / max=これ以下にしたい。 */

import type { NutrientKey } from "./meal-nutrients.ts";

export type Sex = "male" | "female";
export const AGE_BANDS = [18, 30, 50, 65] as const;

/** 年齢から区分の番号(0〜3)。18歳未満は 0 にそろえる */
export function ageBand(age: number): number {
  let band = 0;
  AGE_BANDS.forEach((from, index) => { if (age >= from) band = index; });
  return band;
}

/** 基礎代謝基準値(kcal/kg/日) */
export const BMR_PER_KG: Record<Sex, [number, number, number, number]> = {
  male: [23.7, 22.5, 21.8, 21.6],
  female: [22.1, 21.9, 20.7, 20.7],
};

export const ACTIVITY_LEVELS = { low: 1.5, normal: 1.75, high: 2.0 } as const;
export type Activity = keyof typeof ACTIVITY_LEVELS;
export const ACTIVITY_LABEL: Record<Activity, string> = { low: "低い", normal: "ふつう", high: "高い" };

type Row = Record<Sex, [number, number, number, number]>;
const same = (value: number): Row => ({ male: [value, value, value, value], female: [value, value, value, value] });

/** PFC 以外の栄養素の、1日の値と向き(エネルギー・P・F・C・糖質は meal-targets.ts で計算する) */
export const DRI: Partial<Record<NutrientKey, { direction: "min" | "max"; values: Row }>> = {
  fiber: { direction: "min", values: { male: [22, 22, 22, 20], female: [18, 18, 18, 17] } },
  salt: { direction: "max", values: { male: [7.5, 7.5, 7.5, 7.5], female: [6.5, 6.5, 6.5, 6.5] } },
  vit_a: { direction: "min", values: { male: [850, 900, 900, 850], female: [650, 700, 700, 700] } },
  vit_b1: { direction: "min", values: { male: [1.4, 1.4, 1.3, 1.3], female: [1.1, 1.1, 1.1, 1.1] } },
  vit_b2: { direction: "min", values: { male: [1.6, 1.6, 1.5, 1.5], female: [1.2, 1.2, 1.2, 1.2] } },
  vit_b6: { direction: "min", values: { male: [1.4, 1.4, 1.4, 1.4], female: [1.1, 1.1, 1.1, 1.1] } },
  vit_b12: { direction: "min", values: same(2.4) },
  vit_c: { direction: "min", values: same(100) },
  vit_d: { direction: "min", values: same(8.5) },
  vit_e: { direction: "min", values: { male: [6.5, 6.5, 6.5, 6.5], female: [5.5, 5.5, 5.5, 5.5] } },
  folate: { direction: "min", values: same(240) },
  potassium: { direction: "min", values: { male: [3000, 3000, 3000, 3000], female: [2600, 2600, 2600, 2600] } },
  calcium: { direction: "min", values: { male: [800, 750, 750, 750], female: [650, 650, 650, 600] } },
  magnesium: { direction: "min", values: { male: [340, 380, 370, 350], female: [270, 290, 290, 280] } },
  iron: { direction: "min", values: { male: [7.5, 7.5, 7.5, 7.5], female: [10.5, 10.5, 6.5, 6.0] } },
  phosphorus: { direction: "min", values: { male: [1000, 1000, 1000, 1000], female: [800, 800, 800, 800] } },
  zinc: { direction: "min", values: { male: [11, 11, 11, 11], female: [8, 8, 8, 8] } },
  // コレステロールは、食事摂取基準に目標量が無い。200mg 未満を「望ましい」として扱う(参考値)
  cholesterol: { direction: "max", values: same(200) },
};
