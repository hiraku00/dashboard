"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { MEAL_TYPES, MEAL_TYPE_LABEL } from "./lib/meal-input";
import { shiftDay } from "./lib/day";
import type { BodyLog } from "./lib/meal-model";
import { NUTRIENTS, type NutrientKey } from "./lib/meal-nutrients";
import { averageOver, dayRange, mealTypeShares, outShare, weeklyAverages, type DayStat } from "./lib/meal-stats";
import { dailyTargets, targetRowFrom, targetStatus, type TargetRow } from "./lib/meal-targets";
import { weekdayLabel } from "./lib/daily-report-summary";
import { useArrowKeys } from "./lib/use-arrow-keys";

/** 推移タブ(docs/meal-next-design.md §7)。週・月は日ごとの棒、3か月は週ごとの平均の棒。目安の線は、その日に効いていた目標。
 *  記録の無い日は棒を描かず、平均にも入れない。体重は折れ線。データは、このタブを開いたときに /api/meals/stats から読む。 */

type Range = "week" | "month" | "quarter";
const RANGES: { value: Range; label: string; days: number }[] = [{ value: "week", label: "1週", days: 7 }, { value: "month", label: "1か月", days: 30 }, { value: "quarter", label: "3か月", days: 91 }];
const METRICS: NutrientKey[] = ["kcal", "protein", "fat", "carbs", "sugar", "fiber", "salt"];
type Metric = NutrientKey | "weight";

type Payload = { days: DayStat[]; body: BodyLog[]; targets: Record<string, unknown>[] };

const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const W = 420;
const H = 240;
const PAD = { left: 40, right: 8, top: 12, bottom: 26 };

/** その日に効いていた目標(期間の中で変わっていれば、その日以前で最新のもの) */
function targetOn(rows: TargetRow[], day: string): TargetRow | null {
  const before = rows.filter((row) => row.effectiveFrom <= day);
  return before.length ? before[before.length - 1] : (rows[0] ?? null);
}

export function StatsTab({ today }: { today: string }) {
  const [range, setRange] = useState<Range>("week");
  const [end, setEnd] = useState(today);
  const [metric, setMetric] = useState<Metric>("kcal");
  const [data, setData] = useState<{ key: string; payload: Payload } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const count = RANGES.find((entry) => entry.value === range)!.days;
  const from = shiftDay(end, -(count - 1));
  const key = `${from}|${end}`;

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/meals/stats?from=${from}&to=${end}`)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        return await response.json() as Payload;
      })
      .then((payload) => { if (!cancelled) { setData({ key, payload }); setFailed(null); } })
      .catch(() => { if (!cancelled) setFailed(key); });
    return () => { cancelled = true; };
  }, [from, end, key]);

  const payload = data?.key === key ? data.payload : null;
  const targets = (payload?.targets ?? []).map(targetRowFrom);
  const days = payload?.days ?? [];
  const labelOf = (nutrient: Metric) => (nutrient === "weight" ? "体重" : NUTRIENTS.find((entry) => entry.key === nutrient)!.label);
  const unitOf = (nutrient: Metric) => (nutrient === "weight" ? "kg" : NUTRIENTS.find((entry) => entry.key === nutrient)!.unit);

  const step = (direction: -1 | 1) => { setEnd((current) => { const next = shiftDay(current, direction * count); return next > today ? today : next; }); setSelected(null); };
  const stepRef = useRef<HTMLDivElement>(null);
  useArrowKeys(stepRef, () => step(-1), end < today ? () => step(1) : undefined);

  return (
    <div className="dr-stack">
      <div className="page-toolbar dr-toolbar">
        <div className="mb-segment" role="group" aria-label="期間">
          {RANGES.map((entry) => <button key={entry.value} type="button" className={entry.value === range ? "is-current" : undefined} aria-pressed={entry.value === range} onClick={() => { setRange(entry.value); setSelected(null); }}>{entry.label}</button>)}
        </div>
        <div className="dr-datebox" ref={stepRef}>
          <button type="button" className="dr-step" aria-label="前の期間" onClick={() => step(-1)}>‹</button>
          <span className="mp-period-label">{md(from)}〜{md(end)}</span>
          <button type="button" className="dr-step" aria-label="次の期間" disabled={end >= today} onClick={() => step(1)}>›</button>
        </div>
        {end !== today ? <button type="button" className="dr-current" onClick={() => { setEnd(today); setSelected(null); }}>今日へ</button> : null}
      </div>
      <div className="mb-segment mb-metrics" role="group" aria-label="指標">
        {[...METRICS, "weight" as const].map((entry) => <button key={entry} type="button" className={entry === metric ? "is-current" : undefined} aria-pressed={entry === metric} onClick={() => { setMetric(entry); setSelected(null); }}>{labelOf(entry)}</button>)}
      </div>

      <section className="asset-panel dr-panel">
        <div className="panel-heading"><div><h2>{labelOf(metric)}の推移</h2><span>{range === "quarter" && metric !== "weight" ? "週ごとの平均(1日あたり)" : metric === "weight" ? "体重の記録" : "1日ごとの合計"}</span></div></div>
        <div className="dr-panel-body">
          {failed === key ? <p className="notice ml-notice is-error" role="alert">推移を読み込めませんでした。時間をおいて開き直してください。</p>
            : !payload ? <p className="dr-note">読み込み中…</p>
            : metric === "weight" ? <WeightChart body={payload.body} from={from} end={end} />
            : <BarChart metric={metric} days={days} targets={targets} from={from} end={end} weekly={range === "quarter"} unit={unitOf(metric)} selected={selected} onSelect={setSelected} />}
          {payload && metric !== "weight" && selected ? <SelectedDay day={days.find((entry) => entry.day === selected)} metric={metric} unit={unitOf(metric)} targets={targets} date={selected} /> : null}
        </div>
      </section>

      {payload ? <Summary days={days} metric={metric} targets={targets} from={from} end={end} unit={unitOf(metric)} /> : null}
    </div>
  );
}

function SelectedDay({ day, metric, unit, targets, date }: { day: DayStat | undefined; metric: NutrientKey; unit: string; targets: TargetRow[]; date: string }) {
  const value = day && day.mealCount > 0 ? day.totals[metric] : null;
  const target = dailyTargets(targetOn(targets, date), date)[metric];
  const status = value !== null && target ? targetStatus(value, target) : null;
  return (
    <p className="ml-hint mp-selected">
      {md(date)}({weekdayLabel(date)}): {value === null ? "記録なし" : `${value.toFixed(NUTRIENTS.find((entry) => entry.key === metric)!.digits)}${unit}${status ? `(${status.label})` : ""}`}
      {" "}<Link href={`/meals?date=${date}&tab=day`} prefetch={false}>この日を開く</Link>
    </p>
  );
}

function BarChart({ metric, days, targets, from, end, weekly, unit, selected, onSelect }: { metric: NutrientKey; days: DayStat[]; targets: TargetRow[]; from: string; end: string; weekly: boolean; unit: string; selected: string | null; onSelect: (day: string | null) => void }) {
  const byDay = new Map(days.map((entry) => [entry.day, entry]));
  const slots = weekly
    ? weeklyAverages(days, metric).map((week) => ({ id: week.weekStart, label: md(week.weekStart), value: week.recordedDays ? week.average : null, pending: false, anchor: week.weekStart }))
    : dayRange(from, end).map((day) => { const stat = byDay.get(day); return { id: day, label: md(day), value: stat && stat.mealCount > 0 ? stat.totals[metric] : null, pending: Boolean(stat?.pending), anchor: day }; });
  const targetValues = slots.map((slot) => dailyTargets(targetOn(targets, slot.anchor), slot.anchor)[metric]?.value ?? null);
  const top = Math.max(1, ...slots.map((slot) => slot.value ?? 0), ...targetValues.map((value) => value ?? 0)) * 1.1;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slotW = plotW / Math.max(1, slots.length);
  const barW = Math.max(2, Math.min(24, slotW * 0.7));
  const y = (value: number) => PAD.top + plotH - (value / top) * plotH;
  const digits = NUTRIENTS.find((entry) => entry.key === metric)!.digits;
  const ticks = [0, 0.5, 1].map((share) => top * share);
  const labelEvery = Math.ceil(slots.length / 8);
  const summary = `${NUTRIENTS.find((entry) => entry.key === metric)!.label}の推移。記録のある日 ${slots.filter((slot) => slot.value !== null).length}日`;
  return (
    <div className="ms-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="ms-grid" x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text className="ms-tick" x={PAD.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">{tick >= 100 ? Math.round(tick) : tick.toFixed(tick === 0 ? 0 : 1)}</text>
          </g>
        ))}
        {slots.map((slot, index) => {
          const x = PAD.left + index * slotW + (slotW - barW) / 2;
          const isSelected = selected === slot.id;
          return (
            <g key={slot.id}>
              {slot.value !== null ? <rect className={`ms-bar${slot.pending ? " is-pending" : ""}${isSelected ? " is-selected" : ""}`} x={x} y={y(slot.value)} width={barW} height={Math.max(1, PAD.top + plotH - y(slot.value))} rx={2} /> : null}
              <rect className="ms-hit" x={PAD.left + index * slotW} y={PAD.top} width={slotW} height={plotH} onClick={() => onSelect(isSelected ? null : slot.id)} role="button" tabIndex={0} aria-label={`${slot.label} ${slot.value === null ? "記録なし" : `${slot.value.toFixed(digits)}${unit}`}`} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(isSelected ? null : slot.id); } }} />
              {targetValues[index] !== null ? <line className="ms-target" x1={PAD.left + index * slotW} x2={PAD.left + (index + 1) * slotW} y1={y(targetValues[index]!)} y2={y(targetValues[index]!)} /> : null}
              {index % labelEvery === 0 ? <text className="ms-tick" x={PAD.left + index * slotW + slotW / 2} y={H - 8} textAnchor="middle">{slot.label}</text> : null}
            </g>
          );
        })}
      </svg>
      <p className="ml-hint">棒は{weekly ? "週ごとの平均(1日あたり)" : "1日の合計"}、横線はその日の目安({unit})。薄い棒は、解析前の食事がある日です。記録の無い日は描きません。</p>
    </div>
  );
}

function WeightChart({ body, from, end }: { body: BodyLog[]; from: string; end: string }) {
  if (!body.length) return <p className="dr-note">この期間の体重の記録がありません。日別タブの「体重」から記録できます。</p>;
  const all = dayRange(from, end);
  const index = new Map(all.map((day, at) => [day, at]));
  const values = body.map((entry) => entry.weightKg);
  const lo = Math.floor(Math.min(...values) - 1);
  const hi = Math.ceil(Math.max(...values) + 1);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const x = (day: string) => PAD.left + ((index.get(day) ?? 0) / Math.max(1, all.length - 1)) * plotW;
  const y = (value: number) => PAD.top + plotH - ((value - lo) / Math.max(1, hi - lo)) * plotH;
  const points = body.map((entry) => `${x(entry.day)},${y(entry.weightKg)}`).join(" ");
  return (
    <div className="ms-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`体重の推移。最新 ${body[body.length - 1].weightKg}kg`}>
        {[lo, (lo + hi) / 2, hi].map((tick) => (
          <g key={tick}><line className="ms-grid" x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} /><text className="ms-tick" x={PAD.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">{tick.toFixed(1)}</text></g>
        ))}
        <polyline className="ms-line" points={points} />
        {body.map((entry) => <circle key={entry.day} className="ms-dot" cx={x(entry.day)} cy={y(entry.weightKg)} r={3}><title>{`${md(entry.day)} ${entry.weightKg}kg`}</title></circle>)}
        <text className="ms-tick" x={PAD.left} y={H - 8}>{md(from)}</text>
        <text className="ms-tick" x={W - PAD.right} y={H - 8} textAnchor="end">{md(end)}</text>
      </svg>
      <p className="ml-hint">最新 {body[body.length - 1].weightKg}kg({md(body[body.length - 1].day)})。記録のある日だけを結んでいます。</p>
    </div>
  );
}

function Summary({ days, metric, targets, from, end, unit }: { days: DayStat[]; metric: Metric; targets: TargetRow[]; from: string; end: string; unit: string }) {
  const total = dayRange(from, end).length;
  const key: NutrientKey = metric === "weight" ? "kcal" : metric;
  const { average, recordedDays } = averageOver(days, key);
  const recorded = days.filter((entry) => entry.mealCount > 0);
  let ok = 0;
  let over = 0;
  for (const entry of recorded) {
    const target = dailyTargets(targetOn(targets, entry.day), entry.day)[key];
    if (!target) continue;
    const status = targetStatus(entry.totals[key], target);
    if (status.state === "over") over += 1; else if (status.state === "ok") ok += 1;
  }
  const shares = mealTypeShares(days);
  const out = outShare(days);
  const info = NUTRIENTS.find((entry) => entry.key === key)!;
  const averageTarget = recorded.length ? dailyTargets(targetOn(targets, end), end)[key]?.value : undefined;
  return (
    <section className="asset-panel dr-panel">
      <div className="panel-heading"><div><h2>まとめ</h2><span>記録のある日 {recordedDays}/{total}日</span></div></div>
      <div className="dr-panel-body ms-summary">
        {metric === "weight" ? <p className="dr-note">体重の推移は上のグラフです。食事のまとめは、ほかの指標を選ぶと出ます。</p> : (
          <>
            <div className="ms-stat"><span>平均(1日あたり)</span><strong>{recordedDays ? average.toFixed(info.digits) : "—"}<small>{unit}</small></strong>{averageTarget && recordedDays ? <small>目安の {Math.round((average / averageTarget) * 100)}%</small> : null}</div>
            <div className="ms-stat"><span>目安の範囲に入った日</span><strong>{ok}<small>日</small></strong></div>
            <div className="ms-stat"><span>超えた日</span><strong>{over}<small>日</small></strong></div>
          </>
        )}
        <div className="ms-stat ms-wide"><span>エネルギーの内訳</span><strong>{MEAL_TYPES.map((type) => `${MEAL_TYPE_LABEL[type]} ${shares[type]}%`).join("　")}</strong></div>
        <div className="ms-stat ms-wide"><span>外食の割合</span><strong>{out.total ? `${out.percent}%` : "—"}<small>{out.total ? `(${out.total}食中 ${out.out}食)` : ""}</small></strong></div>
      </div>
    </section>
  );
}
