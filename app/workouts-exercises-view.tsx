import type { ExercisesModel } from "./lib/queries/workouts";
import { CATEGORY_ORDER } from "./lib/workout-model";
import { e1rmLabel, md, volumeLabel, weightLabel } from "./lib/workout-format";
import { ChartPanel } from "./health-view";
import { fromKg } from "./lib/workout-format";

/** 種目タブ(サーバーで描く)。左: カテゴリごとの種目と自己ベスト。右: 選んだ種目(?exercise=)の推定1RMの推移と1回ごとの表 */

const link = (key: string) => `/workouts?tab=exercises&exercise=${encodeURIComponent(key)}`;

export function ExercisesView({ model }: { model: ExercisesModel }) {
  const unit = model.meta.app.weightUnit;
  const groups = [...CATEGORY_ORDER, ...new Set(model.exercises.map((exercise) => exercise.category).filter((category) => !CATEGORY_ORDER.includes(category)))];
  const selected = model.selected;
  const history = selected ? [...selected.history].reverse() : [];
  return (
    <div className="dr-stack">
      {model.exercises.length === 0 ? (
        <section className="asset-panel dr-panel"><p className="dr-empty">まだ種目の記録がありません。</p></section>
      ) : (
        <div className="wk-layout wk-layout-exercises">
          <section className="asset-panel dr-panel">
            <div className="table-scroll">
              <table className="asset-table wk-ex-table">
                <thead><tr><th>種目</th><th className="num">自己ベスト</th><th>最後</th><th className="num">回数</th></tr></thead>
                {groups.map((category) => {
                  const list = model.exercises.filter((exercise) => exercise.category === category);
                  if (!list.length) return null;
                  const active = list.filter((exercise) => !exercise.isArchived);
                  const archived = list.filter((exercise) => exercise.isArchived);
                  const row = (exercise: (typeof list)[number]) => (
                    <tr key={exercise.key} className={selected?.key === exercise.key ? "is-selected" : undefined}>
                      <td><a href={link(exercise.key)} aria-current={selected?.key === exercise.key ? "true" : undefined}>{exercise.name}</a></td>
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
                <ChartPanel title="推定1RM" note={`1回ごとの最大（${model.meta.app.oneRMFormula === "epley" ? "Epley式" : "O’Conner式"}）`} points={history.filter((row) => row.e1rm !== null).map((row) => ({ day: row.day, value: fromKg(row.e1rm!, unit) }))} digits={1} unit={` ${unit}`} kind="line" />
                <section className="asset-panel dr-panel">
                  <div className="table-scroll">
                    <table className="asset-table">
                      <thead><tr><th>日付</th><th>セット</th><th className="num">ボリューム</th></tr></thead>
                      <tbody>
                        {selected.history.map((row) => (
                          <tr key={`${row.workoutId}-${row.day}`}>
                            <td><a href={`/workouts?date=${row.day}`}>{md(row.day)}</a></td>
                            <td>{row.sets.map((set) => `${weightLabel(set.weightKg, set.bodyweight, unit)}×${set.reps}`).join("、")}</td>
                            <td className="num">{row.volumeKg > 0 ? volumeLabel(row.volumeKg, unit) : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            ) : <section className="asset-panel dr-panel"><p className="dr-empty">左の種目を選ぶと、推移と1回ごとの記録が出ます。</p></section>}
          </div>
        </div>
      )}
    </div>
  );
}
