import type { HistoryModel } from "./lib/queries/workouts";
import { daysInMonth, dayTitle, firstWeekdayMonday, md, monthOf, shiftMonth, volumeLabel } from "./lib/workout-format";
import { RestoreButton, WorkoutCard } from "./workouts-card";
import { WorkoutDayStepper } from "./workouts-day-stepper";

/** 履歴タブ(サーバーで描く)。上に日送り、左にカレンダー、右に選んだ日の記録。日送りと直す操作だけクライアント(workouts-day-stepper.tsx・workouts-card.tsx) */

const href = (month: string, day?: string) => `/workouts?month=${month}${day ? `&date=${day}` : ""}`;

function Calendar({ model, today }: { model: HistoryModel; today: string }) {
  const { month, day } = model;
  const days = new Map<string, number>();
  for (const workout of model.monthWorkouts) days.set(workout.day, (days.get(workout.day) ?? 0) + 1);
  const cells: (string | null)[] = [...Array(firstWeekdayMonday(month)).fill(null), ...Array.from({ length: daysInMonth(month) }, (_, at) => `${month}-${String(at + 1).padStart(2, "0")}`)];
  const total = model.monthWorkouts.filter((workout) => !workout.isActive);
  const unit = model.meta.app.weightUnit;
  const [year, mon] = month.split("-").map(Number);
  return (
    <section className="asset-panel dr-panel wk-calendar" aria-label="カレンダー">
      <div className="wk-month">
        <a href={href(shiftMonth(month, -1))} aria-label="前の月">‹</a>
        <strong>{year}年{mon}月</strong>
        <a href={href(shiftMonth(month, 1))} aria-label="次の月">›</a>
        <a className="wk-today-link" href={`/workouts?date=${today}`}>今日へ</a>
      </div>
      <div className="wk-weekdays" aria-hidden="true">{["月", "火", "水", "木", "金", "土", "日"].map((label) => <span key={label}>{label}</span>)}</div>
      <div className="wk-days">
        {cells.map((cell, at) => cell === null ? <span key={`blank-${at}`} /> : (
          <a key={cell} href={href(monthOf(cell), cell)} className={["wk-day", cell === day ? "is-selected" : "", cell === today ? "is-today" : "", days.has(cell) ? "has-workout" : ""].filter(Boolean).join(" ")} aria-current={cell === day ? "date" : undefined} aria-label={`${md(cell)}${days.has(cell) ? `、${days.get(cell)}回のトレーニング` : ""}`}>
            {Number(cell.slice(8, 10))}
          </a>
        ))}
      </div>
      <p className="wk-month-total">{total.length}回・総 {volumeLabel(total.reduce((sum, workout) => sum + workout.volumeKg, 0), unit)}</p>
    </section>
  );
}

export function HistoryView({ model, today }: { model: HistoryModel; today: string }) {
  const { app } = model.meta;
  const bestsOf = (workoutId: string) => model.bests.filter((best) => best.workoutId === workoutId);
  return (
    <div className="dr-stack">
      <div className="page-toolbar dr-toolbar">
        <WorkoutDayStepper day={model.day} today={today} />
        <p className="hl-received">{model.meta.lastSyncAt ? `アプリと最後に同期 ${new Date(model.meta.lastSyncAt).toLocaleString("ja-JP", { timeZone: "Asia/Bangkok", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : "アプリとの同期はまだありません"} ・ 単位 {app.weightUnit}</p>
      </div>
      <div className="wk-layout">
        <Calendar model={model} today={today} />
        <div className="wk-day-panel">
          <h2 className="wk-day-title">{dayTitle(model.day)}</h2>
          {model.dayWorkouts.length === 0 ? (
            <section className="asset-panel dr-panel"><p className="dr-empty">この日の記録はありません。記録はアプリ（Workout Log）でつけます。</p></section>
          ) : model.dayWorkouts.map((detail) => (
            <WorkoutCard key={detail.id} detail={detail} templates={model.templates} unit={app.weightUnit} formula={app.oneRMFormula}
              bests={bestsOf(detail.id).map(({ name, metric, previous, current }) => ({ name, metric, previous, current }))} />
          ))}
        </div>
      </div>
      {model.deleted.length ? (
        <details className="asset-panel dr-panel wk-deleted">
          <summary>削除した記録（{model.deleted.length}）</summary>
          <ul>
            {model.deleted.map((entry) => (
              <li key={entry.id}>
                <span>{md(entry.day)}・{entry.exerciseCount}種目・{new Date(entry.deletedAt).toLocaleString("ja-JP", { timeZone: "Asia/Bangkok", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}に削除</span>
                <RestoreButton id={entry.id} label="戻す" />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
