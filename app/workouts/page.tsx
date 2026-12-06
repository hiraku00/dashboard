import { PortalHeader } from "../portal-nav";
import { HistoryView } from "../workouts-history";
import { StatsView, WORKOUT_RANGES, type WorkoutRange } from "../workouts-stats-view";
import { DEFAULT_EXERCISE_PERIOD, EXERCISE_PERIODS, ExercisesView, type ExercisePeriod, type ExerciseView } from "../workouts-exercises-view";
import { isHealthDay, shiftDay } from "@/app/lib/health-input";
import { exercisesModel, historyModel, statsModel } from "@/app/lib/queries/workouts";
import { monthOf } from "@/app/lib/workout-format";
import { todoDate } from "@/app/lib/todo-date";

type Params = { tab?: string | string[]; date?: string | string[]; month?: string | string[]; range?: string | string[]; exercise?: string | string[]; period?: string | string[]; by?: string | string[]; all?: string | string[] };
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const TABS = [["", "履歴"], ["stats", "推移"], ["exercises", "種目"]] as const;

// Server Component: 開いたタブの分だけ D1 から1回の batch で読む(app/lib/queries/workouts.ts)。
// 記録はアプリ(Workout Log)から同期で届く(docs/workout-log-design.md)。Web でできるのは、見ること・直すこと・消すこと。
export default async function WorkoutsPage({ searchParams }: { searchParams?: Promise<Params> }) {
  const params = (await searchParams) ?? {};
  const today = todoDate();
  const requestedTab = first(params.tab);
  const tab = requestedTab === "stats" || requestedTab === "exercises" ? requestedTab : "";

  type Loaded =
    | { tab: "stats"; model: Awaited<ReturnType<typeof statsModel>>; range: WorkoutRange; weekly: boolean }
    | { tab: "exercises"; model: Awaited<ReturnType<typeof exercisesModel>>; view: ExerciseView }
    | { tab: ""; model: Awaited<ReturnType<typeof historyModel>> };
  let loaded: Loaded | null = null;
  try {
    if (tab === "stats") {
      const requested = first(params.range);
      const range: WorkoutRange = WORKOUT_RANGES.some((entry) => entry.value === requested) ? (requested as WorkoutRange) : "quarter";
      const count = WORKOUT_RANGES.find((entry) => entry.value === range)!.days;
      const from = shiftDay(today, -(count - 1));
      loaded = { tab, model: await statsModel(from, today, shiftDay(from, -count)), range, weekly: first(params.by) === "week" };
    } else if (tab === "exercises") {
      const requestedPeriod = first(params.period);
      const period: ExercisePeriod = EXERCISE_PERIODS.some((entry) => entry.value === requestedPeriod) ? (requestedPeriod as ExercisePeriod) : DEFAULT_EXERCISE_PERIOD;
      loaded = { tab, model: await exercisesModel(first(params.exercise) ?? null), view: { period, weekly: first(params.by) === "week", showAll: first(params.all) === "1" } };
    } else {
      const requestedDay = first(params.date);
      const requestedMonth = first(params.month);
      const day = isHealthDay(requestedDay) ? requestedDay : requestedMonth && /^\d{4}-\d{2}$/.test(requestedMonth) ? `${requestedMonth}-01` : today;
      loaded = { tab, model: await historyModel(monthOf(day), day) };
    }
  } catch {
    loaded = null;
  }
  const content = loaded === null
    ? <section className="asset-panel dr-panel"><p className="dr-empty">筋トレの記録を読み込めませんでした。時間をおいて開き直してください。</p></section>
    : loaded.tab === "stats" ? <StatsView model={loaded.model} range={loaded.range} weekly={loaded.weekly} />
    : loaded.tab === "exercises" ? <ExercisesView model={loaded.model} today={today} view={loaded.view} />
    : <HistoryView model={loaded.model} today={today} />;
  return (
    <main className="portal-shell asset-workspace daily-report-workspace">
      <PortalHeader title="筋トレ" active="/workouts" tabsSticky>
        <nav className="asset-tabs" aria-label="筋トレ メニュー">
          {TABS.map(([id, label]) => (
            <a key={id} className={tab === id ? "active" : ""} aria-current={tab === id ? "page" : undefined} href={id ? `/workouts?tab=${id}` : "/workouts"}>{label}</a>
          ))}
        </nav>
      </PortalHeader>
      {content}
    </main>
  );
}
