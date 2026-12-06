import { ChartPanel, type Point } from "./health-view";
import type { StatsModel } from "./lib/queries/workouts";
import { durationLabel, fromKg, md, shiftDay, volumeLabel, weekStart } from "./lib/workout-format";
import { CATEGORY_ORDER } from "./lib/workout-model";

/** 推移タブ(サーバーで描く)。数字の札は「主数値＋前の期間」の2行だけ。期間は ?range=month|quarter|year、1回ごと/週ごとは ?by=week */

export const WORKOUT_RANGES = [
  { value: "month", label: "1か月", days: 30 },
  { value: "quarter", label: "3か月", days: 91 },
  { value: "year", label: "1年", days: 365 },
] as const;
export type WorkoutRange = (typeof WORKOUT_RANGES)[number]["value"];

const avg = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

function Stat({ label, value, previous }: { label: string; value: string; previous: string }) {
  return <div className="ms-stat"><span>{label}</span><strong>{value}</strong><small>前の期間 {previous}</small></div>;
}

export function StatsView({ model, range, weekly }: { model: StatsModel; range: WorkoutRange; weekly: boolean }) {
  const unit = model.meta.app.weightUnit;
  const { workouts, previous } = model;
  const volume = (list: typeof workouts) => list.reduce((sum, workout) => sum + workout.volumeKg, 0);
  const averageTraining = (list: typeof workouts) => avg(list.map((workout) => workout.trainingSec).filter((sec): sec is number => sec !== null));
  const nowAvg = averageTraining(workouts);
  const beforeAvg = averageTraining(previous);

  const perWorkout: Point[] = workouts.map((workout) => ({ day: workout.day, value: fromKg(workout.volumeKg, unit) }));
  const weekCount = new Map<string, number>();
  const weekVolume = new Map<string, number>();
  for (const workout of workouts) {
    const week = weekStart(workout.day);
    weekCount.set(week, (weekCount.get(week) ?? 0) + 1);
    weekVolume.set(week, (weekVolume.get(week) ?? 0) + workout.volumeKg);
  }
  const weeks: Point[] = [];
  const volumeWeeks: Point[] = [];
  for (let week = weekStart(model.from); week <= model.to; week = shiftDay(week, 7)) {
    weeks.push({ day: week, value: weekCount.get(week) ?? 0 });
    volumeWeeks.push({ day: week, value: fromKg(weekVolume.get(week) ?? 0, unit) });
  }
  const href = (next: { range?: WorkoutRange; weekly?: boolean }) => {
    const query = new URLSearchParams({ tab: "stats" });
    const nextRange = next.range ?? range;
    if (nextRange !== "quarter") query.set("range", nextRange);
    if (next.weekly ?? weekly) query.set("by", "week");
    return `/workouts?${query}`;
  };
  const sets = new Map(model.categorySets.map((entry) => [entry.category, entry.sets]));
  const categories = [...CATEGORY_ORDER, ...model.categorySets.map((entry) => entry.category).filter((category) => !CATEGORY_ORDER.includes(category))];
  const top = Math.max(1, ...categories.map((category) => sets.get(category) ?? 0));

  return (
    <div className="dr-stack">
      <div className="page-toolbar dr-toolbar">
        <nav className="mb-segment hl-range" aria-label="期間">
          {WORKOUT_RANGES.map((entry) => (
            <a key={entry.value} href={href({ range: entry.value })} className={entry.value === range ? "is-current" : undefined} aria-current={entry.value === range ? "page" : undefined}>{entry.label}</a>
          ))}
        </nav>
        <nav className="mb-segment hl-range" aria-label="まとめ方">
          <a href={href({ weekly: false })} className={weekly ? undefined : "is-current"} aria-current={weekly ? undefined : "page"}>1回ごと</a>
          <a href={href({ weekly: true })} className={weekly ? "is-current" : undefined} aria-current={weekly ? "page" : undefined}>週ごと</a>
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
            <ChartPanel title="総ボリューム" note={`${weekly ? "週ごとの合計（月曜はじまり）" : "1回ごと"}（${unit}）`} points={weekly ? volumeWeeks : perWorkout} digits={0} unit={` ${unit}`} kind="bar" />
            <ChartPanel title="週ごとの回数" note="月曜はじまり" points={weeks} digits={0} unit="回" kind="bar" />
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
