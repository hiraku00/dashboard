/** 食事の1日の目安(目標)の計算と判定。I/O の無い純関数だけ(クライアントからも、テストからも読める)。docs/meal-next-design.md §3。
 *  保存するのは profile・kcal・pfc・overrides だけ。栄養素ごとの目安は、ここで毎回計算する。 */

import { ACTIVITY_LEVELS, BMR_PER_KG, DRI, ageBand, type Activity, type Sex } from "./meal-dri.ts";
import type { MealType } from "./meal-input.ts";
import { NUTRIENT_KEYS, type NutrientKey, type Nutrients } from "./meal-nutrients.ts";

/** range: 目安(90〜110%が適量) / min: これ以上とりたい / max: これ以下にしたい */
export type TargetDirection = "range" | "min" | "max";
export type NutrientTarget = { value: number; direction: TargetDirection };
export type DailyTargets = Record<NutrientKey, NutrientTarget | null>;

export type TargetProfile = { sex: Sex; birthYear: number; heightCm: number; weightKg: number; activity: Activity; kcalAdjust: number };
export type Pfc = { p: number; f: number; c: number };
export type TargetMode = "calc" | "manual";
export type TargetRow = { effectiveFrom: string; mode: TargetMode; profile: TargetProfile; kcal: number; pfc: Pfc; overrides: Partial<Record<NutrientKey, number>> };

export const DEFAULT_PFC: Pfc = { p: 20, f: 25, c: 55 };
/** 目標を設定する前の、仮の値(成人男性・ふつうの活動量) */
export const DEFAULT_PROFILE: TargetProfile = { sex: "male", birthYear: 1990, heightCm: 170, weightKg: 65, activity: "normal", kcalAdjust: 0 };
export const DEFAULT_TARGET_ROW: TargetRow = { effectiveFrom: "0000-00-00", mode: "manual", profile: DEFAULT_PROFILE, kcal: 2200, pfc: DEFAULT_PFC, overrides: {} };

/** 食事ごとの目安の割合(1日全体に対して)。間食は「あってもよい分」なので、合計は100%を超える */
export const MEAL_SHARE: Record<MealType, number> = { breakfast: 0.25, lunch: 0.35, dinner: 0.35, snack: 0.1 };

const round = (value: number, digits = 0) => { const k = 10 ** digits; return Math.round(value * k) / k; };

/** 推定エネルギー必要量(kcal/日) = 基礎代謝基準値 × 体重 × 身体活動レベル + 調整 */
export function estimatedEnergy(profile: TargetProfile, day: string): number {
  const age = Number(day.slice(0, 4)) - profile.birthYear;
  const bmr = BMR_PER_KG[profile.sex][ageBand(age)] * profile.weightKg;
  return round(bmr * ACTIVITY_LEVELS[profile.activity] + profile.kcalAdjust);
}

/** PFC の比率(%)から g。たんぱく質・炭水化物は 4kcal/g、脂質は 9kcal/g */
export function pfcGrams(kcal: number, pfc: Pfc): { protein: number; fat: number; carbs: number } {
  return { protein: round((kcal * pfc.p) / 100 / 4, 1), fat: round((kcal * pfc.f) / 100 / 9, 1), carbs: round((kcal * pfc.c) / 100 / 4, 1) };
}

export const pfcTotal = (pfc: Pfc): number => pfc.p + pfc.f + pfc.c;

/** その日に効く目標の行から、栄養素ごとの目安を作る。行が無ければ仮の値(DEFAULT_TARGET_ROW) */
export function dailyTargets(row: TargetRow | null, day: string): DailyTargets {
  const target = row ?? DEFAULT_TARGET_ROW;
  const kcal = target.mode === "calc" ? estimatedEnergy(target.profile, day) : target.kcal;
  const grams = pfcGrams(kcal, target.pfc);
  const age = Number(day.slice(0, 4)) - target.profile.birthYear;
  const band = ageBand(age);
  const result = Object.fromEntries(NUTRIENT_KEYS.map((key) => [key, null])) as DailyTargets;
  result.kcal = { value: kcal, direction: "range" };
  result.protein = { value: grams.protein, direction: "min" };
  result.fat = { value: grams.fat, direction: "range" };
  result.carbs = { value: grams.carbs, direction: "range" };
  for (const key of NUTRIENT_KEYS) {
    const dri = DRI[key];
    if (dri) result[key] = { value: dri.values[target.profile.sex][band], direction: dri.direction };
  }
  const override = (key: NutrientKey) => {
    const over = target.overrides[key];
    if (typeof over === "number" && over > 0) result[key] = { value: over, direction: result[key]?.direction ?? "range" };
  };
  for (const key of NUTRIENT_KEYS) if (key !== "sugar") override(key);
  // 糖質の目安は、(手で直したかもしれない)炭水化物と食物繊維から出す。糖質を直接直したときは、それを使う
  result.sugar = { value: round(Math.max(0, result.carbs!.value - result.fiber!.value), 1), direction: "range" };
  override("sugar");
  return result;
}

/** 1食の目安(1日の目安 × 割合)。上限(max)の項目も、割合を掛ける */
export function mealShareTargets(daily: DailyTargets, mealType: MealType): DailyTargets {
  const share = MEAL_SHARE[mealType];
  return Object.fromEntries(NUTRIENT_KEYS.map((key) => {
    const target = daily[key];
    return [key, target ? { ...target, value: round(target.value * share, 2) } : null];
  })) as DailyTargets;
}

export type TargetState = "low" | "ok" | "over";
export type TargetStatus = { state: TargetState; ratio: number; label: string; tone: "soft" | "good" | "warn" | "danger" };

const text = (value: number) => (value >= 100 ? String(Math.round(value)) : String(round(value, 1)));

/** 量と目安から、状態と文言(「あと 17.9」「+9.2」「適量」など。単位は画面で付ける)を出す。色だけに頼らないよう、文言を必ず返す */
export function targetStatus(value: number, target: NutrientTarget): TargetStatus {
  const ratio = target.value > 0 ? value / target.value : 0;
  const rest = Math.max(0, target.value - value);
  const excess = Math.max(0, value - target.value);
  if (target.direction === "range") {
    if (ratio < 0.9) return { state: "low", ratio, label: `あと ${text(rest)}`, tone: "soft" };
    if (ratio <= 1.1) return { state: "ok", ratio, label: "適量", tone: "good" };
    return { state: "over", ratio, label: `+${text(excess)}`, tone: "warn" };
  }
  if (target.direction === "min") {
    if (ratio < 1) return { state: "low", ratio, label: `あと ${text(rest)}`, tone: "soft" };
    return { state: "ok", ratio, label: excess > 0 ? `達成 +${text(excess)}` : "達成", tone: "good" };
  }
  if (ratio <= 1) return { state: "ok", ratio, label: `残り ${text(rest)}`, tone: "good" };
  return { state: "over", ratio, label: `+${text(excess)}`, tone: "danger" };
}

/** 保存の前の検証。問題があればエラーの文、無ければ null */
export function targetInputError(input: { mode: TargetMode; profile: TargetProfile; kcal: number; pfc: Pfc }): string | null {
  const { profile, pfc } = input;
  if (input.mode !== "calc" && input.mode !== "manual") return "modeは calc か manual です。";
  if (profile.sex !== "male" && profile.sex !== "female") return "性別は male か female です。";
  if (!(profile.birthYear >= 1900 && profile.birthYear <= 2100)) return "生年が正しくありません。";
  if (!(profile.heightCm >= 100 && profile.heightCm <= 230)) return "身長は100〜230cmにしてください。";
  if (!(profile.weightKg >= 25 && profile.weightKg <= 250)) return "体重は25〜250kgにしてください。";
  if (!(profile.activity in ACTIVITY_LEVELS)) return "身体活動レベルが正しくありません。";
  if (!(profile.kcalAdjust >= -1500 && profile.kcalAdjust <= 1500)) return "調整は-1500〜1500kcalにしてください。";
  if (![pfc.p, pfc.f, pfc.c].every((value) => Number.isFinite(value) && value >= 0 && value <= 100)) return "PFCの比率は0〜100%にしてください。";
  if (Math.abs(pfcTotal(pfc) - 100) > 0.01) return `PFCの比率の合計は100%にしてください(いま ${pfcTotal(pfc)}%)。`;
  if (!(input.kcal >= 800 && input.kcal <= 5000)) return "エネルギーは800〜5000kcalにしてください。";
  return null;
}

/** 栄養素ごとの合計と目安から、図(五角形)に使う割合 */
export function ratioOf(totals: Nutrients, targets: DailyTargets, key: NutrientKey): number {
  const target = targets[key];
  return target && target.value > 0 ? Math.max(0, (Number(totals[key]) || 0) / target.value) : 0;
}

const parseObject = (raw: unknown): Record<string, unknown> => {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** D1 の meal_targets の行(JSON の列は文字列のまま)から、画面で使う形を作る。壊れた値は既定で埋める */
export function targetRowFrom(row: Record<string, unknown>): TargetRow {
  const profile = parseObject(row.profile);
  const pfc = parseObject(row.pfc);
  const overrides = parseObject(row.overrides);
  const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
  return {
    effectiveFrom: String(row.effective_from ?? DEFAULT_TARGET_ROW.effectiveFrom),
    mode: row.mode === "calc" ? "calc" : "manual",
    profile: {
      sex: profile.sex === "female" ? "female" : "male",
      birthYear: num(profile.birthYear, DEFAULT_PROFILE.birthYear),
      heightCm: num(profile.heightCm, DEFAULT_PROFILE.heightCm),
      weightKg: num(profile.weightKg, DEFAULT_PROFILE.weightKg),
      activity: profile.activity === "low" || profile.activity === "high" ? profile.activity : "normal",
      kcalAdjust: num(profile.kcalAdjust, 0),
    },
    kcal: num(row.kcal, DEFAULT_TARGET_ROW.kcal),
    pfc: { p: num(pfc.p, DEFAULT_PFC.p), f: num(pfc.f, DEFAULT_PFC.f), c: num(pfc.c, DEFAULT_PFC.c) },
    overrides: Object.fromEntries(Object.entries(overrides).filter(([key, value]) => (NUTRIENT_KEYS as string[]).includes(key) && typeof value === "number" && value > 0)),
  };
}
