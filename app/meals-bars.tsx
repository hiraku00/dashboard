"use client";

import { MEAL_TYPES, MEAL_TYPE_LABEL, type MealType } from "./lib/meal-input";
import { NUTRIENTS, NUTRIENT_GROUP_LABEL, isExtraNutrient, type NutrientGroup, type NutrientKey, type Nutrients } from "./lib/meal-nutrients";
import { targetStatus, type DailyTargets, type NutrientTarget } from "./lib/meal-targets";

/** 栄養素ごとの「残り・超過」の棒(docs/meal-next-design.md §4.1)。目安の100%は棒の80%の位置の縦線、その先(〜150%)が超過の区間。
 *  文言(あと○・+○・適量・達成)を必ず出すので、色だけには頼らない。 */

const meta = (key: NutrientKey) => NUTRIENTS.find((nutrient) => nutrient.key === key)!;

/** 割合(1 = 目安)を、棒の幅(%)にする。100%は80%の位置、150%以上は右端 */
export function barWidth(ratio: number): number {
  if (!(ratio > 0)) return 0;
  return ratio <= 1 ? ratio * 80 : 80 + (Math.min(ratio, 1.5) - 1) * 40;
}

const fmt = (key: NutrientKey, value: number) => value.toFixed(meta(key).digits);

/** 古い記録の品目は、後から足した栄養素(リン・亜鉛・葉酸・コレステロール)の値が無い。そろっていない項目は「n品中m品」と出し、超過の判定はしない */
export type Coverage = { known: number; total: number };

export function NutrientBar({ nutrientKey, value, target, coverage }: { nutrientKey: NutrientKey; value: number; target: NutrientTarget | null; coverage?: Coverage }) {
  const info = meta(nutrientKey);
  const partial = Boolean(coverage && isExtraNutrient(nutrientKey) && coverage.known < coverage.total);
  if (!target) {
    return (
      <div className="mb-row">
        <div className="mb-head"><span>{info.label}</span><strong>{fmt(nutrientKey, value)}<small>{info.unit}</small></strong></div>
        {partial ? <p className="mb-partial" title="古い記録の品目には、この栄養素の値がありません">{coverage!.known}/{coverage!.total}品の値のみ</p> : null}
      </div>
    );
  }
  const status = targetStatus(value, target);
  const needsUnit = /^(あと|\+|残り)/.test(status.label);
  const tone = partial ? "soft" : status.tone;
  return (
    <div className={`mb-row is-${tone}`}>
      <div className="mb-head">
        <span>{info.label}</span>
        <strong>{fmt(nutrientKey, value)}<small> / {fmt(nutrientKey, target.value)}{info.unit}</small></strong>
        <em>{partial ? "一部不明" : `${status.label}${needsUnit ? info.unit : ""}`}</em>
      </div>
      <div className="mb-track" role="img" aria-label={`${info.label} 目安の${Math.round(status.ratio * 100)}%`}>
        <span className="mb-fill" style={{ width: `${barWidth(status.ratio)}%` }} />
        <i className="mb-mark" aria-hidden="true" />
      </div>
      {partial ? <p className="mb-partial">{coverage!.total}品中{coverage!.known}品の値です(古い記録の品目には、この栄養素の値がありません)</p> : null}
    </div>
  );
}

const GROUPS: NutrientGroup[] = ["vitamin", "mineral", "other"];
const MAIN_PAIRS: NutrientKey[] = ["protein", "fat", "carbs", "sugar", "fiber", "salt"];

/** 主要項目(エネルギーは1行、たんぱく質〜塩分は2列)と、畳んだビタミン・ミネラル・その他 */
export function NutrientBars({ totals, targets, coverage }: { totals: Nutrients; targets: DailyTargets; coverage?: Coverage }) {
  return (
    <div className="mb-bars">
      <NutrientBar nutrientKey="kcal" value={totals.kcal} target={targets.kcal} />
      <div className="mb-grid">
        {MAIN_PAIRS.map((key) => <NutrientBar key={key} nutrientKey={key} value={totals[key]} target={targets[key]} />)}
      </div>
      {GROUPS.map((group) => (
        <details key={group} className="ml-details">
          <summary>{NUTRIENT_GROUP_LABEL[group]}</summary>
          <div className="mb-grid">
            {NUTRIENTS.filter((nutrient) => nutrient.group === group).map((nutrient) => (
              <NutrientBar key={nutrient.key} nutrientKey={nutrient.key} value={totals[nutrient.key]} target={targets[nutrient.key]} coverage={coverage} />
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}

export type Scope = "all" | MealType;
const SCOPES: { value: Scope; label: string }[] = [{ value: "all", label: "1日全体" }, ...MEAL_TYPES.map((type) => ({ value: type as Scope, label: MEAL_TYPE_LABEL[type] }))];

/** 1日全体・朝・昼・夜・間食 の切り替え */
export function ScopeSegment({ value, onChange }: { value: Scope; onChange: (value: Scope) => void }) {
  return (
    <div className="mb-segment" role="group" aria-label="集計の範囲">
      {SCOPES.map((scope) => (
        <button key={scope.value} type="button" className={scope.value === value ? "is-current" : undefined} aria-pressed={scope.value === value} onClick={() => onChange(scope.value)}>{scope.label}</button>
      ))}
    </div>
  );
}
