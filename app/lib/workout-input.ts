/** 筋トレ記録の入力(同期 POST /api/workouts/sync と Web の保存 PUT /api/workouts/:id)を読み、保存できる形にする。
 *  D1 も cloudflare:workers も使わない。ID は小文字にそろえる(アプリは大文字の UUID を送るため)。 */
import { isHealthDay } from "./health-input";
import {
  MAX_EXERCISES, MAX_SETS, MAX_SYNC_DELETES, MAX_SYNC_UPSERTS, MAX_TEXT,
  type SyncRequest, type WorkoutAppInfo, type WorkoutDto, type WorkoutExerciseDto, type WorkoutSetDto, type WorkoutTemplateDto,
} from "./workout-model";

type Result<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };
const fail = (error: string, status = 400): { ok: false; error: string; status: number } => ({ ok: false, error, status });

const ID = /^[0-9a-z][0-9a-z-]{5,63}$/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function readId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim().toLowerCase();
  return ID.test(id) ? id : null;
}

function readText(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  return typeof value === "string" && value.length <= MAX_TEXT ? value : null;
}

function readTime(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

function readSet(raw: unknown, index: number): Result<WorkoutSetDto> {
  if (!isRecord(raw)) return fail("セットの形が正しくありません。");
  const id = readId(raw.id);
  if (!id) return fail("セットの id が正しくありません。");
  const bodyweight = raw.bodyweight === true;
  let weightKg: number | null = null;
  if (!bodyweight) {
    const weight = raw.weightKg === null || raw.weightKg === undefined ? 0 : Number(raw.weightKg);
    if (!Number.isFinite(weight) || weight < 0 || weight > 999.9) return fail("重量は 0〜999.9 kg で入れてください。");
    weightKg = Math.round(weight * 1000) / 1000;
  }
  const reps = Number(raw.reps ?? 0);
  if (!Number.isInteger(reps) || reps < 0 || reps > 999) return fail("回数は 0〜999 で入れてください。");
  const completedAt = readTime(raw.completedAt);
  if (completedAt === undefined) return fail("完了の時刻が読めません。");
  const comment = readText(raw.comment);
  if (comment === null) return fail("セットのメモが長すぎます。");
  const done = raw.done === true;
  return { ok: true, value: { id, order: Number.isInteger(raw.order) ? (raw.order as number) : index, weightKg, bodyweight, reps, done, completedAt: done ? completedAt : null, comment } };
}

function readExercise(raw: unknown, index: number): Result<WorkoutExerciseDto> {
  if (!isRecord(raw)) return fail("種目の形が正しくありません。");
  const id = readId(raw.id);
  if (!id) return fail("種目の id が正しくありません。");
  const templateId = raw.templateId === null || raw.templateId === undefined ? null : readId(raw.templateId);
  if (raw.templateId !== null && raw.templateId !== undefined && !templateId) return fail("種目の templateId が正しくありません。");
  const notes = readText(raw.notes);
  if (notes === null) return fail("種目のメモが長すぎます。");
  if (!Array.isArray(raw.sets) || raw.sets.length > MAX_SETS) return fail(`セットは ${MAX_SETS} 件までです。`);
  const sets: WorkoutSetDto[] = [];
  for (const [at, entry] of raw.sets.entries()) {
    const set = readSet(entry, at);
    if (!set.ok) return set;
    sets.push(set.value);
  }
  return { ok: true, value: { id, order: Number.isInteger(raw.order) ? (raw.order as number) : index, templateId, notes, sets } };
}

/** 同期・保存で受けるワークアウト1件。`fixedId` を渡すと(PUT)、本文の id より URL の id を使う */
export function readWorkout(raw: unknown, fixedId?: string): Result<WorkoutDto> {
  if (!isRecord(raw)) return fail("ワークアウトの形が正しくありません。");
  const id = fixedId ?? readId(raw.id);
  if (!id) return fail("ワークアウトの id が正しくありません。");
  if (!isHealthDay(raw.day)) return fail("日付は YYYY-MM-DD で入れてください。");
  const name = readText(raw.name);
  const notes = readText(raw.notes);
  if (name === null || notes === null) return fail("名前かメモが長すぎます。");
  const editedStartAt = readTime(raw.editedStartAt);
  const editedEndAt = readTime(raw.editedEndAt);
  if (editedStartAt === undefined || editedEndAt === undefined) return fail("開始・終了の時刻が読めません。");
  if (!Array.isArray(raw.exercises) || raw.exercises.length > MAX_EXERCISES) return fail(`種目は ${MAX_EXERCISES} 件までです。`);
  const exercises: WorkoutExerciseDto[] = [];
  for (const [at, entry] of raw.exercises.entries()) {
    const exercise = readExercise(entry, at);
    if (!exercise.ok) return exercise;
    exercises.push(exercise.value);
  }
  const ids = new Set<string>();
  for (const exercise of exercises) {
    for (const key of [exercise.id, ...exercise.sets.map((set) => set.id)]) {
      if (ids.has(key)) return fail("同じ id が重なっています。");
      ids.add(key);
    }
  }
  return { ok: true, value: { id, day: raw.day, name, notes, isActive: raw.isActive === true, editedStartAt, editedEndAt, exercises } };
}

function readTemplate(raw: unknown): Result<WorkoutTemplateDto> {
  if (!isRecord(raw)) return fail("種目の定義の形が正しくありません。");
  const id = readId(raw.id);
  if (!id) return fail("種目の定義の id が正しくありません。");
  if (typeof raw.name !== "string" || !raw.name.trim() || raw.name.length > 100) return fail("種目名が正しくありません。");
  const text = (value: unknown) => (typeof value === "string" && value.length <= 100 ? value : "");
  return { ok: true, value: { id, name: raw.name, category: text(raw.category), muscleGroup: text(raw.muscleGroup), isCustom: raw.isCustom === true, isArchived: raw.isArchived === true } };
}

function readApp(raw: unknown): WorkoutAppInfo | null {
  if (!isRecord(raw)) return null;
  return {
    version: typeof raw.version === "string" ? raw.version.slice(0, 20) : "",
    weightUnit: raw.weightUnit === "lbs" ? "lbs" : "kg",
    oneRMFormula: raw.oneRMFormula === "oConner" ? "oConner" : "epley",
  };
}

const readRev = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 ? (value as number) : null);

export function parseSyncRequest(body: unknown): Result<SyncRequest> {
  if (!isRecord(body)) return fail("本文が正しくありません。");
  const cursor = body.cursor === undefined ? 0 : readRev(body.cursor);
  if (cursor === null) return fail("cursor が正しくありません。");
  const upsertsRaw = body.upserts ?? [];
  const deletesRaw = body.deletes ?? [];
  const templatesRaw = body.templates ?? [];
  if (!Array.isArray(upsertsRaw) || !Array.isArray(deletesRaw) || !Array.isArray(templatesRaw)) return fail("upserts・deletes・templates は配列で送ってください。");
  if (upsertsRaw.length > MAX_SYNC_UPSERTS) return fail(`1回に送れる記録は ${MAX_SYNC_UPSERTS} 件までです。`, 413);
  if (deletesRaw.length > MAX_SYNC_DELETES || templatesRaw.length > 200) return fail("一度に送る数が多すぎます。", 413);
  const templates: WorkoutTemplateDto[] = [];
  for (const entry of templatesRaw) {
    const template = readTemplate(entry);
    if (!template.ok) return template;
    templates.push(template.value);
  }
  const upserts: SyncRequest["upserts"] = [];
  for (const entry of upsertsRaw) {
    if (!isRecord(entry)) return fail("upserts の形が正しくありません。");
    const baseRev = readRev(entry.baseRev ?? 0);
    if (baseRev === null) return fail("baseRev が正しくありません。");
    const workout = readWorkout(entry.workout);
    if (!workout.ok) return workout;
    upserts.push({ baseRev, workout: workout.value });
  }
  const deletes: SyncRequest["deletes"] = [];
  for (const entry of deletesRaw) {
    if (!isRecord(entry)) return fail("deletes の形が正しくありません。");
    const id = readId(entry.id);
    const baseRev = readRev(entry.baseRev ?? 0);
    if (!id || baseRev === null) return fail("deletes の id か baseRev が正しくありません。");
    deletes.push({ id, baseRev });
  }
  return { ok: true, value: { cursor, app: readApp(body.app), templates, upserts, deletes } };
}
