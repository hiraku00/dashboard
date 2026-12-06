import type { ExercisesModel } from "./lib/queries/workouts";
import { CATEGORY_ORDER } from "./lib/workout-model";
import { e1rmLabel, fromKg, md, shiftDay, volumeLabel, weekStart, weightLabel } from "./lib/workout-format";
import { ChartPanel, type Point } from "./health-view";

/** 種目タブ(サーバーで描く)。左: カテゴリごとの種目と自己ベスト(全期間)。
 *  右: 選んだ種目(?exercise=)の推定1RMの推移と1回ごとの表。期間(?period=)と、1回ごと/週ごと(?by=week)を選べる。
 *  表は新しい順に10件まで。残りは ?all=1 で全部出す。 */

export const EXERCISE_PERIODS = [
  { value: "quarter", label: "3か月", days: 91 },
  { value: "half", label: "6か月", days: 182 },
  { value: "year", label: "1年", days: 365 },
  { value: "all", label: "全て", days: null },
] as const;
export type ExercisePeriod = (typeof EXERCISE_PERIODS)[number]["value"];
export const DEFAULT_EXERCISE_PERIOD: ExercisePeriod = "half";
const HISTORY_LIMIT = 10;

export type ExerciseView = { period: ExercisePeriod; weekly: boolean; showAll: boolean };

function link(key: string, view: Partial<ExerciseView>) {
  const query = new URLSearchParams({ tab: "exercises", exercise: key });
  if (view.period && view.period !== DEFAULT_EXERCISE_PERIOD) query.set("period", view.period);
  if (view.weekly) query.set("by", "week");
  if (view.showAll) query.set("all", "1");
  return `/workouts?${query}`;
}

export function ExercisesView({ model, today, view }: { model: ExercisesModel; today: string; view: ExerciseView }) {
  const unit = model.meta.app.weightUnit;
  const groups = [...CATEGORY_ORDER, ...new Set(model.exercises.map((exercise) => exercise.category).filter((category) => !CATEGORY_ORDER.includes(category)))];
  const selected = model.selected;
  const days = EXERCISE_PERIODS.find((entry) => entry.value === view.period)!.days;
  const from = days === null ? null : shiftDay(today, -(days - 1));
  // selected.history は新しい順。期間で絞り、グラフは古い順に使う
  const inPeriod = selected ? selected.history.filter((row) => from === null || row.day >= from) : [];
  const history = [...inPeriod].reverse();
  const shown = view.showAll ? inPeriod : inPeriod.slice(0, HISTORY_LIMIT);
  const perSession: Point[] = history.filter((row) => row.e1rm !== null).map((row) => ({ day: row.day, value: fromKg(row.e1rm!, unit) }));
  const byWeek = new Map<string, number>();
  for (const point of perSession) {
    const week = weekStart(point.day);
    byWeek.set(week, Math.max(byWeek.get(week) ?? 0, point.value ?? 0));
  }
  const perWeek: Point[] = [...byWeek].map(([day, value]) => ({ day, value }));
  return (
    <div className="dr-stack">
      {model.exercises.length === 0 ? (
        <section className="asset-panel dr-panel"><p className="dr-empty">まだ種目の記録がありません。</p></section>
      ) : (
        <div className="wk-layout wk-layout-exercises">
          <section className="asset-panel dr-panel">
            <div className="table-scroll">
              <table className="asset-table wk-ex-table">
                <colgroup><col /><col className="wk-col-best" /><col className="wk-col-last" /><col className="wk-col-count" /></colgroup>
                <thead><tr><th>種目</th><th className="num">自己ベスト</th><th>最後</th><th className="num">回数</th></tr></thead>
                {groups.map((category) => {
                  const list = model.exercises.filter((exercise) => exercise.category === category);
                  if (!list.length) return null;
                  const active = list.filter((exercise) => !exercise.isArchived);
                  const archived = list.filter((exercise) => exercise.isArchived);
                  const row = (exercise: (typeof list)[number]) => (
                    <tr key={exercise.key} className={selected?.key === exercise.key ? "is-selected" : undefined}>
                      <td><a href={link(exercise.key, { ...view, showAll: false })} aria-current={selected?.key === exercise.key ? "true" : undefined}>{exercise.name}</a></td>
                      <td className="num">{exercise.best !== null ? `${e1rmLabel(exercise.best, unit)} ${unit}` : exercise.bestBwReps !== null ? `${exercise.bestBwReps}回` : "—"}</td>
                      <td>{md(exercise.lastDay)}</td>
                      <td className="num">{exercise.sessions}</td>
                    </tr>
                  );
                  return (
                    <tbody key={category}>
                      <tr className="wk-category"><th colSpan={4}>{category}</th></tr>
                      {active.map(row)}
                      {archived.length ? <tr className="wk-archived"><td colSpan={4}><details><summary>非表示の種目（{archived.length}）</summary><table className="asset-table"><tbody>{archived.map(row)}</tbody></table></details></td></tr> : null}
                    </tbody>
                  );
                })}
              </table>
            </div>
          </section>
          <div className="wk-day-panel">
            {selected ? (
              <>
                <h2 className="wk-day-title">{selected.name}</h2>
                <div className="page-toolbar dr-toolbar wk-ex-toolbar">
                  <nav className="mb-segment hl-range" aria-label="期間">
                    {EXERCISE_PERIODS.map((entry) => (
                      <a key={entry.value} href={link(selected.key, { ...view, period: entry.value, showAll: false })} className={entry.value === view.period ? "is-current" : undefined} aria-current={entry.value === view.period ? "page" : undefined}>{entry.label}</a>
                    ))}
                  </nav>
                  <nav className="mb-segment hl-range" aria-label="まとめ方">
                    <a href={link(selected.key, { ...view, weekly: false })} className={view.weekly ? undefined : "is-current"} aria-current={view.weekly ? undefined : "page"}>1回ごと</a>
                    <a href={link(selected.key, { ...view, weekly: true })} className={view.weekly ? "is-current" : undefined} aria-current={view.weekly ? "page" : undefined}>週ごと</a>
                  </nav>
                </div>
                {inPeriod.length === 0 ? (
                  <section className="asset-panel dr-panel"><p className="dr-empty">この期間の記録がありません。期間を広げてください。</p></section>
                ) : (
                  <>
                    <ChartPanel title="推定1RM" note={`${view.weekly ? "週ごとの最大（月曜はじまり）" : "1回ごとの最大"}（${model.meta.app.oneRMFormula === "epley" ? "Epley式" : "O’Conner式"}）`} points={view.weekly ? perWeek : perSession} digits={1} unit={` ${unit}`} kind="line" />
                    <section className="asset-panel dr-panel">
                      <div className="table-scroll">
                        <table className="asset-table wk-history-table">
                          <colgroup><col className="wk-col-date" /><col /><col className="wk-col-volume" /></colgroup>
                          <thead><tr><th>日付</th><th>セット</th><th className="num">ボリューム</th></tr></thead>
                          <tbody>
                            {shown.map((row) => (
                              <tr key={`${row.workoutId}-${row.day}`}>
                                <td><a href={`/workouts?date=${row.day}`}>{md(row.day)}</a></td>
                                <td className="wk-set-list">{row.sets.map((set, index) => <span key={index}><span>{weightLabel(set.weightKg, set.bodyweight, unit)}×{set.reps}{index < row.sets.length - 1 ? "、" : ""}</span>{" "}</span>)}</td>
                                <td className="num">{row.volumeKg > 0 ? volumeLabel(row.volumeKg, unit) : "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {inPeriod.length > HISTORY_LIMIT ? (
                        <p className="wk-more">
                          {view.showAll
                            ? <a href={link(selected.key, { ...view, showAll: false })}>最近の{HISTORY_LIMIT}件だけにする</a>
                            : <a href={link(selected.key, { ...view, showAll: true })}>この期間の{inPeriod.length}件をすべて表示</a>}
                        </p>
                      ) : null}
                    </section>
                  </>
                )}
              </>
            ) : <section className="asset-panel dr-panel"><p className="dr-empty">左の種目を選ぶと、推移と1回ごとの記録が出ます。</p></section>}
          </div>
        </div>
      )}
    </div>
  );
}
