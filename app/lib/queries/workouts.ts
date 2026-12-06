/** 筋トレ記録の読み取り(D1)。/workouts の Server Component が呼ぶ。書き込みは app/lib/workout-store.ts。
 *  タブごとに必要な分だけを、1回の env.DB.batch で読む(D1 の読み取り量を抑える)。docs/workout-log-design.md §4.5。 */
import { env } from "cloudflare:workers";
import { ensureSchema } from "@/db";
import { rowsToWorkouts } from "@/app/lib/workout-store";
import type { ServerWorkout, WorkoutAppInfo } from "@/app/lib/workout-model";
import type { OneRMFormula } from "@/app/lib/workout-stats";

type Row = Record<string, unknown>;
const rows = (result: { results?: unknown[] }) => (result.results ?? []) as Row[];

export type WorkoutSummary = {
  id: string; day: string; name: string; isActive: boolean; startAt: string | null; endAt: string | null; trainingSec: number | null;
  exerciseCount: number; setCount: number; repCount: number; volumeKg: number;
};
export type WorkoutDetail = ServerWorkout & {
  summary: WorkoutSummary;
  /** その記録の種目ごとの名前(記録した時の写し) */
  names: Record<string, { name: string; category: string }>;
  conflicts: number;
};
export type TemplateOption = { id: string; name: string; category: string; isArchived: boolean };
export type PersonalBest = { workoutId: string; exerciseKey: string; name: string; metric: "e1rm" | "bwReps"; previous: number; current: number; day: string };

export type Meta = { app: WorkoutAppInfo; lastSyncAt: string | null };
export const DEFAULT_APP: WorkoutAppInfo = { version: "", weightUnit: "kg", oneRMFormula: "epley" };

const summaryOf = (row: Row): WorkoutSummary => ({
  id: String(row.id), day: String(row.day), name: String(row.name ?? ""), isActive: Number(row.is_active) === 1,
  startAt: row.start_at === null ? null : String(row.start_at), endAt: row.end_at === null ? null : String(row.end_at),
  trainingSec: row.training_sec === null ? null : Number(row.training_sec),
  exerciseCount: Number(row.exercise_count), setCount: Number(row.set_count), repCount: Number(row.rep_count), volumeKg: Number(row.volume_kg),
});

function metaOf(metaRows: Row[]): Meta {
  const map = new Map(metaRows.map((row) => [String(row.key), String(row.value)]));
  let app = DEFAULT_APP;
  try { if (map.has("app")) app = { ...DEFAULT_APP, ...(JSON.parse(map.get("app")!) as WorkoutAppInfo) }; } catch { /* 読めなければ既定 */ }
  return { app, lastSyncAt: map.get("last_sync_at") ?? null };
}

/** 自己ベストの更新: ある日の種目の記録が、それより前の日の最大を超えた分(アプリのベスト更新と同じ定義。前の記録が無ければ更新ではない) */
export function personalBests(entries: { workoutId: string; key: string; name: string; day: string; e1rm: number | null; bwReps: number | null }[], from: string, to: string): PersonalBest[] {
  const found: PersonalBest[] = [];
  for (const entry of entries) {
    if (entry.day < from || entry.day > to) continue;
    const before = entries.filter((other) => other.key === entry.key && other.day < entry.day);
    if (entry.e1rm !== null) {
      const previous = Math.max(0, ...before.map((other) => other.e1rm ?? 0));
      if (previous > 0 && entry.e1rm > previous + 0.01) found.push({ workoutId: entry.workoutId, exerciseKey: entry.key, name: entry.name, metric: "e1rm", previous, current: entry.e1rm, day: entry.day });
    } else if (entry.bwReps !== null) {
      const previous = Math.max(0, ...before.map((other) => other.bwReps ?? 0));
      if (previous > 0 && entry.bwReps > previous) found.push({ workoutId: entry.workoutId, exerciseKey: entry.key, name: entry.name, metric: "bwReps", previous, current: entry.bwReps, day: entry.day });
    }
  }
  return found;
}

const e1rmColumn = (formula: OneRMFormula) => (formula === "epley" ? "best_e1rm_epley" : "best_e1rm_oconner");

/* ───────── 履歴タブ ───────── */

export type HistoryModel = {
  month: string; day: string; meta: Meta;
  monthWorkouts: WorkoutSummary[];
  dayWorkouts: WorkoutDetail[];
  bests: PersonalBest[];
  deleted: { id: string; day: string; exerciseCount: number; deletedAt: string; rev: number }[];
  templates: TemplateOption[];
};

export async function historyModel(month: string, day: string): Promise<HistoryModel> {
  await ensureSchema({ seed: false });
  const monthFrom = `${month}-01`;
  const monthTo = `${month}-31`;
  const [monthRows, dayRows, dayExerciseRows, deletedRows, templateRows, metaRows, conflictRows] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM workouts WHERE deleted_at IS NULL AND day >= ? AND day <= ? ORDER BY day, start_at").bind(monthFrom, monthTo),
    env.DB.prepare("SELECT * FROM workouts WHERE deleted_at IS NULL AND day = ? ORDER BY start_at, created_at").bind(day),
    env.DB.prepare("SELECT e.* FROM workout_exercises e JOIN workouts w ON w.id = e.workout_id WHERE w.deleted_at IS NULL AND w.day = ? ORDER BY e.workout_id, e.position").bind(day),
    env.DB.prepare("SELECT id, day, exercise_count, deleted_at, rev FROM workouts WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 10"),
    env.DB.prepare("SELECT id, name, category, is_archived FROM workout_templates ORDER BY name"),
    env.DB.prepare("SELECT key, value FROM workout_sync_meta WHERE key IN ('app', 'last_sync_at')"),
    env.DB.prepare("SELECT r.workout_id, COUNT(*) AS n FROM workout_revisions r JOIN workouts w ON w.id = r.workout_id WHERE w.day = ? AND r.reason = 'conflict' GROUP BY r.workout_id").bind(day),
  ]);
  const detail = rowsToWorkouts(rows(dayRows), rows(dayExerciseRows));
  const exerciseNames = new Map<string, { name: string; category: string }>();
  for (const row of rows(dayExerciseRows)) exerciseNames.set(String(row.id), { name: String(row.name), category: String(row.category) });
  const conflicts = new Map(rows(conflictRows).map((row) => [String(row.workout_id), Number(row.n)]));
  const summaries = new Map(rows(dayRows).map((row) => [String(row.id), summaryOf(row)]));
  const dayWorkouts: WorkoutDetail[] = [...detail.values()].map((entry) => ({
    id: entry.id, rev: entry.rev, workout: entry.workout, summary: summaries.get(entry.id)!,
    names: Object.fromEntries(entry.workout.exercises.map((exercise) => [exercise.id, exerciseNames.get(exercise.id) ?? { name: "", category: "" }])),
    conflicts: conflicts.get(entry.id) ?? 0,
  }));
  const meta = metaOf(rows(metaRows));
  // その日の自己ベスト: 種目ごとの全履歴(その日まで)と比べる
  let bests: PersonalBest[] = [];
  if (dayWorkouts.length) {
    const keys = [...new Set(rows(dayExerciseRows).map((row) => String(row.exercise_key)).filter(Boolean))];
    if (keys.length) {
      const column = e1rmColumn(meta.app.oneRMFormula);
      const marks = keys.map(() => "?").join(",");
      const history = rows(await env.DB.prepare(`SELECT e.workout_id, e.exercise_key, e.name, e.day, e.${column} AS e1rm, e.best_bw_reps FROM workout_exercises e JOIN workouts w ON w.id = e.workout_id
        WHERE w.deleted_at IS NULL AND w.is_active = 0 AND e.day <= ? AND e.exercise_key IN (${marks})`).bind(day, ...keys).all());
      bests = personalBests(history.map((row) => ({ workoutId: String(row.workout_id), key: String(row.exercise_key), name: String(row.name), day: String(row.day), e1rm: row.e1rm === null ? null : Number(row.e1rm), bwReps: row.best_bw_reps === null ? null : Number(row.best_bw_reps) })), day, day);
    }
  }
  return {
    month, day, meta,
    monthWorkouts: rows(monthRows).map(summaryOf),
    dayWorkouts, bests,
    deleted: rows(deletedRows).map((row) => ({ id: String(row.id), day: String(row.day), exerciseCount: Number(row.exercise_count), deletedAt: String(row.deleted_at), rev: Number(row.rev) })),
    templates: rows(templateRows).map((row) => ({ id: String(row.id), name: String(row.name), category: String(row.category), isArchived: Number(row.is_archived) === 1 })),
  };
}

/* ───────── 推移タブ ───────── */

export type StatsModel = {
  from: string; to: string; meta: Meta;
  workouts: WorkoutSummary[];
  previous: WorkoutSummary[];
  categorySets: { category: string; sets: number }[];
  bests: PersonalBest[];
};

export async function statsModel(from: string, to: string, previousFrom: string): Promise<StatsModel> {
  await ensureSchema({ seed: false });
  const [current, previous, categories, metaRows] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM workouts WHERE deleted_at IS NULL AND is_active = 0 AND day >= ? AND day <= ? ORDER BY day, start_at").bind(from, to),
    env.DB.prepare("SELECT * FROM workouts WHERE deleted_at IS NULL AND is_active = 0 AND day >= ? AND day < ?").bind(previousFrom, from),
    env.DB.prepare(`SELECT e.category AS category, SUM(e.set_count) AS sets FROM workout_exercises e JOIN workouts w ON w.id = e.workout_id
      WHERE w.deleted_at IS NULL AND w.is_active = 0 AND e.day >= ? AND e.day <= ? GROUP BY e.category`).bind(from, to),
    env.DB.prepare("SELECT key, value FROM workout_sync_meta WHERE key IN ('app', 'last_sync_at')"),
  ]);
  const meta = metaOf(rows(metaRows));
  const column = e1rmColumn(meta.app.oneRMFormula);
  const all = rows(await env.DB.prepare(`SELECT e.workout_id, e.exercise_key, e.name, e.day, e.${column} AS e1rm, e.best_bw_reps FROM workout_exercises e JOIN workouts w ON w.id = e.workout_id
    WHERE w.deleted_at IS NULL AND w.is_active = 0 AND e.day <= ? AND e.exercise_key != ''`).bind(to).all());
  return {
    from, to, meta,
    workouts: rows(current).map(summaryOf),
    previous: rows(previous).map(summaryOf),
    categorySets: rows(categories).filter((row) => Number(row.sets) > 0).map((row) => ({ category: String(row.category), sets: Number(row.sets) })),
    bests: personalBests(all.map((row) => ({ workoutId: String(row.workout_id), key: String(row.exercise_key), name: String(row.name), day: String(row.day), e1rm: row.e1rm === null ? null : Number(row.e1rm), bwReps: row.best_bw_reps === null ? null : Number(row.best_bw_reps) })), from, to),
  };
}

/* ───────── 種目タブ ───────── */

export type ExerciseRow = { key: string; name: string; category: string; isArchived: boolean; sessions: number; lastDay: string; best: number | null; bestBwReps: number | null };
export type ExerciseHistoryRow = { day: string; workoutId: string; sets: { weightKg: number | null; bodyweight: boolean; reps: number }[]; volumeKg: number; e1rm: number | null; bwReps: number | null };
export type ExercisesModel = { meta: Meta; exercises: ExerciseRow[]; selected: { key: string; name: string; history: ExerciseHistoryRow[] } | null };

export async function exercisesModel(selectedKey: string | null): Promise<ExercisesModel> {
  await ensureSchema({ seed: false });
  const metaRows = rows(await env.DB.prepare("SELECT key, value FROM workout_sync_meta WHERE key IN ('app', 'last_sync_at')").all());
  const meta = metaOf(metaRows);
  const column = e1rmColumn(meta.app.oneRMFormula);
  const [summary, templates] = await env.DB.batch([
    env.DB.prepare(`SELECT e.exercise_key AS key, MAX(e.name) AS name, MAX(e.category) AS category, COUNT(DISTINCT e.workout_id) AS sessions, MAX(e.day) AS last_day,
        MAX(e.${column}) AS best, MAX(e.best_bw_reps) AS best_bw FROM workout_exercises e JOIN workouts w ON w.id = e.workout_id
      WHERE w.deleted_at IS NULL AND w.is_active = 0 AND e.exercise_key != '' AND e.set_count > 0 GROUP BY e.exercise_key ORDER BY last_day DESC`),
    env.DB.prepare("SELECT exercise_key, is_archived FROM workout_templates"),
  ]);
  const archived = new Map(rows(templates).map((row) => [String(row.exercise_key), Number(row.is_archived) === 1]));
  const exercises: ExerciseRow[] = rows(summary).map((row) => ({
    key: String(row.key), name: String(row.name), category: String(row.category), isArchived: archived.get(String(row.key)) ?? false,
    sessions: Number(row.sessions), lastDay: String(row.last_day),
    best: row.best === null ? null : Number(row.best), bestBwReps: row.best_bw === null ? null : Number(row.best_bw),
  }));
  let selected: ExercisesModel["selected"] = null;
  const target = exercises.find((exercise) => exercise.key === selectedKey);
  if (target) {
    const history = rows(await env.DB.prepare(`SELECT e.workout_id, e.day, e.sets, e.volume_kg, e.${column} AS e1rm, e.best_bw_reps FROM workout_exercises e JOIN workouts w ON w.id = e.workout_id
      WHERE w.deleted_at IS NULL AND w.is_active = 0 AND e.exercise_key = ? AND e.set_count > 0 ORDER BY e.day DESC LIMIT 200`).bind(target.key).all());
    selected = {
      key: target.key, name: target.name,
      history: history.map((row) => {
        let sets: { weightKg: number | null; bodyweight: boolean; reps: number; done?: boolean }[] = [];
        try { sets = JSON.parse(String(row.sets)); } catch { sets = []; }
        return { day: String(row.day), workoutId: String(row.workout_id), sets: sets.filter((set) => set.done).map(({ weightKg, bodyweight, reps }) => ({ weightKg, bodyweight, reps })), volumeKg: Number(row.volume_kg), e1rm: row.e1rm === null ? null : Number(row.e1rm), bwReps: row.best_bw_reps === null ? null : Number(row.best_bw_reps) };
      }),
    };
  }
  return { meta, exercises, selected };
}
