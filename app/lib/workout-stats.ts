/** 筋トレ記録の集計(docs/workout-log-design.md §4.4)。アプリ(Workout.swift・WorkoutExercise.swift・WorkoutViewModel.estimateOneRM)と
 *  同じ定義にしてある。同期と Web の保存の両方がここを通る。純粋関数で、D1 は使わない。 */
import type { WorkoutDto, WorkoutExerciseDto, WorkoutSetDto } from "./workout-model";

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/** UTC の時刻(ISO)が、Asia/Bangkok で何日か */
export function bangkokDay(iso: string): string | null {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : new Date(ms + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
}

export type OneRMFormula = "epley" | "oConner";

export function estimateOneRM(weightKg: number, reps: number, formula: OneRMFormula): number {
  if (!(weightKg > 0) || !(reps > 0)) return 0;
  return formula === "epley" ? weightKg * (1 + reps / 30) : weightKg * (1 + reps * 0.025);
}

/** 重量×回数。完了したセットだけ、自重は0 */
export function setVolume(set: WorkoutSetDto): number {
  return set.done && !set.bodyweight && set.weightKg !== null ? set.weightKg * set.reps : 0;
}

export type ExerciseStats = {
  setCount: number;
  volumeKg: number;
  maxWeightKg: number;
  bestEpley: number | null;
  bestOconner: number | null;
  bestBwReps: number | null;
};

export function exerciseStats(sets: WorkoutSetDto[]): ExerciseStats {
  const done = sets.filter((set) => set.done);
  const loaded = done.filter((set) => !set.bodyweight && set.weightKg !== null && set.weightKg > 0 && set.reps > 0);
  const best = (formula: OneRMFormula) => (loaded.length ? Math.max(...loaded.map((set) => estimateOneRM(set.weightKg!, set.reps, formula))) : null);
  const bw = done.filter((set) => set.bodyweight && set.reps > 0).map((set) => set.reps);
  return {
    setCount: done.length,
    volumeKg: done.reduce((sum, set) => sum + setVolume(set), 0),
    maxWeightKg: Math.max(0, ...done.filter((set) => !set.bodyweight && set.weightKg !== null).map((set) => set.weightKg!)),
    bestEpley: best("epley"),
    bestOconner: best("oConner"),
    bestBwReps: bw.length ? Math.max(...bw) : null,
  };
}

export type WorkoutStats = {
  exerciseCount: number;
  setCount: number;
  repCount: number;
  volumeKg: number;
  startAt: string | null;
  endAt: string | null;
  trainingSec: number | null;
};

/** 開始・終了: 手で直した時刻があればそれ。無ければ、その日のうちに完了したセットの記録時刻の最小・最大(後日まとめて入れた分は数えない) */
export function workoutStats(workout: WorkoutDto): WorkoutStats {
  const sets = workout.exercises.flatMap((exercise) => exercise.sets).filter((set) => set.done);
  const sameDay = sets
    .map((set) => set.completedAt)
    .filter((at): at is string => at !== null && bangkokDay(at) === workout.day)
    .map((at) => Date.parse(at))
    .filter((ms) => !Number.isNaN(ms));
  const auto = (pick: (values: number[]) => number) => (sameDay.length ? new Date(pick(sameDay)).toISOString() : null);
  const startAt = workout.editedStartAt ?? auto((values) => Math.min(...values));
  const endAt = workout.editedEndAt ?? auto((values) => Math.max(...values));
  const span = startAt && endAt ? Date.parse(endAt) - Date.parse(startAt) : NaN;
  return {
    exerciseCount: workout.exercises.filter((exercise) => exercise.sets.some((set) => set.done)).length,
    setCount: sets.length,
    repCount: sets.reduce((sum, set) => sum + set.reps, 0),
    volumeKg: sets.reduce((sum, set) => sum + setVolume(set), 0),
    startAt,
    endAt,
    trainingSec: Number.isFinite(span) && span >= 0 ? Math.round(span / 1000) : null,
  };
}

/** 内蔵種目は名前、カスタム種目は ID で「同じ種目」を決める(アプリの representsSameExercise と同じ) */
export function exerciseKey(template: { id: string; name: string; isCustom: boolean }): string {
  return template.isCustom ? `id:${template.id}` : `name:${template.name}`;
}

/** 内容が同じかを比べるための、並びを決めた JSON(キーの順を固定し、並び順で整列する) */
export function canonicalWorkout(workout: WorkoutDto): string {
  const sets = (list: WorkoutSetDto[]) =>
    [...list].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map((set) => [set.id, set.order, set.weightKg, set.bodyweight, set.reps, set.done, set.completedAt, set.comment]);
  const exercises = (list: WorkoutExerciseDto[]) =>
    [...list].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map((exercise) => [exercise.id, exercise.order, exercise.templateId, exercise.notes, sets(exercise.sets)]);
  return JSON.stringify([workout.id, workout.day, workout.name, workout.notes, workout.isActive, workout.editedStartAt, workout.editedEndAt, exercises(workout.exercises)]);
}

export async function contentHash(workout: WorkoutDto): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalWorkout(workout));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
