import { ChartPanel, type Point } from "./health-view";
import type { StatsModel } from "./lib/queries/workouts";
import { durationLabel, fromKg, md, shiftDay, volumeLabel, weekStart } from "./lib/workout-format";
import { CATEGORY_ORDER } from "./lib/workout-model";

/** 推移タブ(サーバーで描く)。数字の札は「主数値＋前の期間」の2行だけ。期間は ?range=week|month|quarter|year */

export const WORKOUT_RANGES = [
  { value: "week", label: "1週間", days: 7 },
  { value: "month", label: "1か月", days: 30 },
  { value: "quarter", label: "3か月", days: 91 },
  { value: "year", label: "1年", days: 365 },
] as const;
export type WorkoutRange = (typeof WORKOUT_RANGES)[number]["value"];

const avg = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

function Stat({ label, value, previous }: { label: string; value: string; previous: string }) {
  return <div className="ms-stat"><span>{label}</span><strong>{value}</strong><small>前の期間 {previous}</small></div>;
}

export function StatsView({ model, range }: { model: StatsModel; range: WorkoutRange }) {
  const unit = model.meta.app.weightUnit;
  const { workouts, previous } = model;
  const volume = (list: typeof workouts) => list.reduce((sum, workout) => sum + workout.volumeKg, 0);
  const averageTraining = (list: typeof workouts) => avg(list.map((workout) => workout.trainingSec).filter((sec): sec is number => sec !== null));
  const nowAvg = averageTraining(workouts);
  const beforeAvg = averageTraining(previous);

  const perWorkout: Point[] = workouts.map((workout) => ({ day: workout.day, value: fromKg(workout.volumeKg, unit) }));
  const weekCount = new Map<string, number>();
  for (const workout of workouts) weekCount.set(weekStart(workout.day), (weekCount.get(weekStart(workout.day)) ?? 0) + 1);
  const weeks: Point[] = [];
  for (let week = weekStart(model.from); week <= model.to; week = shiftDay(week, 7)) weeks.push({ day: week, value: weekCount.get(week) ?? 0 });
  const sets = new Map(model.categorySets.map((entry) => [entry.category, entry.sets]));
  const categories = [...CATEGORY_ORDER, ...model.categorySets.map((entry) => entry.category).filter((category) => !CATEGORY_ORDER.includes(category))];
  const top = Math.max(1, ...categories.map((category) => sets.get(category) ?? 0));

  return (
    <div className="dr-stack">
      <div className="page-toolbar dr-toolbar">
        <nav className="mb-segment hl-range" aria-label="期間">
          {WORKOUT_RANGES.map((entry) => (
            <a key={entry.value} href={entry.value === "quarter" ? "/workouts?tab=stats" : `/workouts?tab=stats&range=${entry.value}`} className={entry.value === range ? "is-current" : undefined} aria-current={entry.value === range ? "page" : undefined}>{entry.label}</a>
          ))}
        </nav>
        <p className="hl-received">{md(model.from)}〜{md(model.to)}</p>
      </div>
      {workouts.length === 0 ? (
        <section className="asset-panel dr-panel"><p className="dr-empty">この期間の記録がありません。</p></section>
      ) : (
        <>
          <section className="ms-summary" aria-label="期間の数字">
            <Stat label="回数" value={`${workouts.length}回`} previous={`${previous.length}回`} />
            <Stat label="総ボリューム" value={volumeLabel(volume(workouts), unit)} previous={volumeLabel(volume(previous), unit)} />
            <Stat label="トレーニング時間（平均）" value={durationLabel(nowAvg)} previous={durationLabel(beforeAvg)} />
            <div className="ms-stat"><span>自己ベスト更新</span><strong>{new Set(model.bests.map((best) => best.exerciseKey)).size}種目</strong><small>{model.bests.length}回</small></div>
          </section>
          <div className="hl-grid">
            <ChartPanel title="総ボリューム" note={`1回ごと（${unit}）`} points={perWorkout} digits={0} unit={` ${unit}`} kind="bar" />
            {range === "week" ? null : <ChartPanel title="週ごとの回数" note="月曜はじまり" points={weeks} digits={0} unit="回" kind="bar" />}
          </div>
          <section className="asset-panel dr-panel">
            <div className="panel-heading"><div><h2>カテゴリごとのセット数</h2><span>完了したセット</span></div></div>
            <ul className="wk-bars">
              {categories.map((category) => (
                <li key={category}>
                  <span>{category}</span>
                  <i style={{ width: `${((sets.get(category) ?? 0) / top) * 100}%` }} />
                  <b>{sets.get(category) ?? 0}</b>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
