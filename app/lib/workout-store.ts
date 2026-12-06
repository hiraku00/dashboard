/** 筋トレ記録の書き込み(D1)。同期(アプリ ⇄ dashboard)と、Web の保存・削除・戻す。docs/workout-log-design.md §5・§7。
 *  版(rev)は記録ごと、通し番号(seq)は全体。ぶつかったときは Web の内容を残し、アプリの内容は workout_revisions に控える。 */
import { env } from "cloudflare:workers";
import {
  MAX_SYNC_UPSERTS, type ServerWorkout, type SyncRequest, type SyncResponse,
  type WorkoutDto, type WorkoutExerciseDto, type WorkoutSetDto,
} from "./workout-model";
import { contentHash, exerciseKey, exerciseStats, workoutStats } from "./workout-stats";

type Row = Record<string, unknown>;
type Template = { id: string; name: string; category: string; isCustom: boolean };

const KEEP_REVISIONS = 20;
const PAGE = 50;
const IN_CHUNK = 50;

/* ───────── 読み取り(同期と画面で共通) ───────── */

export function rowsToWorkouts(workoutRows: Row[], exerciseRows: Row[]): Map<string, ServerWorkout & { deletedAt: string | null; updatedBy: string }> {
  const byWorkout = new Map<string, WorkoutExerciseDto[]>();
  for (const row of exerciseRows) {
    const list = byWorkout.get(String(row.workout_id)) ?? [];
    let sets: WorkoutSetDto[] = [];
    try { sets = JSON.parse(String(row.sets)) as WorkoutSetDto[]; } catch { sets = []; }
    list.push({ id: String(row.id), order: Number(row.position), templateId: row.template_id === null ? null : String(row.template_id), notes: String(row.notes ?? ""), sets });
    byWorkout.set(String(row.workout_id), list);
  }
  const result = new Map<string, ServerWorkout & { deletedAt: string | null; updatedBy: string }>();
  for (const row of workoutRows) {
    const id = String(row.id);
    result.set(id, {
      id,
      rev: Number(row.rev),
      deletedAt: row.deleted_at === null ? null : String(row.deleted_at),
      updatedBy: String(row.updated_by),
      workout: {
        id, day: String(row.day), name: String(row.name ?? ""), notes: String(row.notes ?? ""), isActive: Number(row.is_active) === 1,
        editedStartAt: row.edited_start_at === null ? null : String(row.edited_start_at),
        editedEndAt: row.edited_end_at === null ? null : String(row.edited_end_at),
        exercises: (byWorkout.get(id) ?? []).sort((a, b) => a.order - b.order),
      },
    });
  }
  return result;
}

async function loadWorkouts(ids: string[]) {
  const all = new Map<string, ServerWorkout & { deletedAt: string | null; updatedBy: string }>();
  for (let start = 0; start < ids.length; start += IN_CHUNK) {
    const chunk = ids.slice(start, start + IN_CHUNK);
    const marks = chunk.map(() => "?").join(",");
    const [workouts, exercises] = await env.DB.batch([
      env.DB.prepare(`SELECT * FROM workouts WHERE id IN (${marks})`).bind(...chunk),
      env.DB.prepare(`SELECT * FROM workout_exercises WHERE workout_id IN (${marks}) ORDER BY workout_id, position`).bind(...chunk),
    ]);
    for (const [id, value] of rowsToWorkouts((workouts.results ?? []) as Row[], (exercises.results ?? []) as Row[])) all.set(id, value);
  }
  return all;
}

async function loadTemplates(): Promise<Map<string, Template>> {
  const rows = (await env.DB.prepare("SELECT id, name, category, is_custom FROM workout_templates").all()).results as Row[];
  return new Map(rows.map((row) => [String(row.id), { id: String(row.id), name: String(row.name), category: String(row.category), isCustom: Number(row.is_custom) === 1 }]));
}

/* ───────── 書き込みの部品 ───────── */

/** 1件を書く文(workouts の upsert・種目の入れ替え・seq を進める)。rev は呼び出し側が決める */
function writeStatements(dto: WorkoutDto, templates: Map<string, Template>, hash: string, rev: number, updatedBy: "app" | "web", now: string): D1PreparedStatement[] {
  const stats = workoutStats(dto);
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(`INSERT OR IGNORE INTO workout_sync_meta (key, value) VALUES ('seq', '0')`),
    env.DB.prepare(`INSERT INTO workouts (id,day,name,notes,is_active,edited_start_at,edited_end_at,start_at,end_at,training_sec,exercise_count,set_count,rep_count,volume_kg,content_hash,rev,seq,updated_by,created_at,updated_at,deleted_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,NULL)
      ON CONFLICT(id) DO UPDATE SET day=excluded.day, name=excluded.name, notes=excluded.notes, is_active=excluded.is_active, edited_start_at=excluded.edited_start_at,
        edited_end_at=excluded.edited_end_at, start_at=excluded.start_at, end_at=excluded.end_at, training_sec=excluded.training_sec, exercise_count=excluded.exercise_count,
        set_count=excluded.set_count, rep_count=excluded.rep_count, volume_kg=excluded.volume_kg, content_hash=excluded.content_hash, rev=excluded.rev,
        updated_by=excluded.updated_by, updated_at=excluded.updated_at, deleted_at=NULL`)
      .bind(dto.id, dto.day, dto.name, dto.notes, dto.isActive ? 1 : 0, dto.editedStartAt, dto.editedEndAt, stats.startAt, stats.endAt, stats.trainingSec,
        stats.exerciseCount, stats.setCount, stats.repCount, stats.volumeKg, hash, rev, updatedBy, now, now),
    env.DB.prepare("DELETE FROM workout_exercises WHERE workout_id = ?").bind(dto.id),
  ];
  for (const exercise of dto.exercises) {
    const template = exercise.templateId ? templates.get(exercise.templateId) : undefined;
    const exStats = exerciseStats(exercise.sets);
    statements.push(env.DB.prepare(`INSERT OR REPLACE INTO workout_exercises (id,workout_id,position,template_id,exercise_key,name,category,notes,sets,day,set_count,volume_kg,max_weight_kg,best_e1rm_epley,best_e1rm_oconner,best_bw_reps)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(exercise.id, dto.id, exercise.order, exercise.templateId, template ? exerciseKey(template) : "", template?.name ?? "", template?.category ?? "", exercise.notes,
        JSON.stringify(exercise.sets), dto.day, exStats.setCount, exStats.volumeKg, exStats.maxWeightKg, exStats.bestEpley, exStats.bestOconner, exStats.bestBwReps));
  }
  statements.push(...bumpSeq(dto.id));
  return statements;
}

function bumpSeq(id: string): D1PreparedStatement[] {
  return [
    env.DB.prepare(`INSERT OR IGNORE INTO workout_sync_meta (key, value) VALUES ('seq', '0')`),
    env.DB.prepare(`UPDATE workout_sync_meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'seq'`),
    env.DB.prepare(`UPDATE workouts SET seq = (SELECT CAST(value AS INTEGER) FROM workout_sync_meta WHERE key = 'seq') WHERE id = ?`).bind(id),
  ];
}

function revisionStatements(workoutId: string, rev: number, reason: string, source: "app" | "web", snapshot: WorkoutDto, now: string): D1PreparedStatement[] {
  return [
    env.DB.prepare("INSERT INTO workout_revisions (workout_id,rev,reason,source,snapshot,created_at) VALUES (?,?,?,?,?,?)").bind(workoutId, rev, reason, source, JSON.stringify(snapshot), now),
    env.DB.prepare(`DELETE FROM workout_revisions WHERE workout_id = ? AND id NOT IN (SELECT id FROM workout_revisions WHERE workout_id = ? ORDER BY id DESC LIMIT ${KEEP_REVISIONS})`).bind(workoutId, workoutId),
  ];
}

async function currentSeq(): Promise<number> {
  const row = await env.DB.prepare("SELECT value FROM workout_sync_meta WHERE key = 'seq'").first<{ value: string }>();
  return row ? Number(row.value) : 0;
}

/* ───────── 同期 ───────── */

export async function syncWorkouts(request: SyncRequest): Promise<SyncResponse> {
  const now = new Date().toISOString();
  if (request.templates.length) {
    await env.DB.batch(request.templates.map((template) =>
      env.DB.prepare(`INSERT INTO workout_templates (id,name,category,muscle_group,is_custom,is_archived,exercise_key,updated_at) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, category=excluded.category, muscle_group=excluded.muscle_group, is_custom=excluded.is_custom,
          is_archived=excluded.is_archived, exercise_key=excluded.exercise_key, updated_at=excluded.updated_at`)
        .bind(template.id, template.name, template.category, template.muscleGroup, template.isCustom ? 1 : 0, template.isArchived ? 1 : 0, exerciseKey(template), now)));
  }
  const templates = await loadTemplates();
  const touched = [...new Set([...request.upserts.map((entry) => entry.workout.id), ...request.deletes.map((entry) => entry.id)])];
  const existing = touched.length ? await loadWorkouts(touched) : new Map();

  const statements: D1PreparedStatement[] = [];
  const accepted: SyncResponse["accepted"] = [];
  const conflicts: SyncResponse["conflicts"] = [];

  for (const { baseRev, workout } of request.upserts.slice(0, MAX_SYNC_UPSERTS)) {
    const server = existing.get(workout.id);
    const hash = await contentHash(workout);
    if (!server) {
      statements.push(...writeStatements(workout, templates, hash, 1, "app", now));
      accepted.push({ id: workout.id, rev: 1 });
      continue;
    }
    if (server.deletedAt) {
      statements.push(...revisionStatements(workout.id, server.rev, "conflict", "app", workout, now));
      conflicts.push({ id: workout.id, rev: server.rev, workout: null, deleted: true });
      continue;
    }
    if ((await contentHash(server.workout)) === hash) {
      accepted.push({ id: workout.id, rev: server.rev });
      continue;
    }
    if (baseRev === server.rev) {
      statements.push(...writeStatements(workout, templates, hash, server.rev + 1, "app", now));
      accepted.push({ id: workout.id, rev: server.rev + 1 });
      continue;
    }
    statements.push(...revisionStatements(workout.id, server.rev, "conflict", "app", workout, now));
    conflicts.push({ id: workout.id, rev: server.rev, workout: server.workout, deleted: false });
  }

  for (const entry of request.deletes) {
    const server = existing.get(entry.id);
    if (!server || server.deletedAt) continue;
    if (entry.baseRev !== server.rev) {
      conflicts.push({ id: entry.id, rev: server.rev, workout: server.workout, deleted: false });
      continue;
    }
    statements.push(
      env.DB.prepare("UPDATE workouts SET deleted_at = ?, rev = rev + 1, updated_by = 'app', updated_at = ? WHERE id = ?").bind(now, now, entry.id),
      ...bumpSeq(entry.id),
    );
    accepted.push({ id: entry.id, rev: server.rev + 1 });
  }

  if (request.app) {
    statements.push(
      env.DB.prepare("INSERT INTO workout_sync_meta (key, value) VALUES ('app', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(request.app)),
      env.DB.prepare("INSERT INTO workout_sync_meta (key, value) VALUES ('last_sync_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(now),
    );
  }
  for (let start = 0; start < statements.length; start += 90) await env.DB.batch(statements.slice(start, start + 90));

  // Web で直した・消した分を返す(初回だけは、サーバーにある全件。端末のデータが消えた後の戻しにもなる)
  const skip = new Set(touched);
  const pending = request.cursor === 0
    ? (await env.DB.prepare(`SELECT id, seq FROM workouts WHERE deleted_at IS NULL ORDER BY seq LIMIT ${PAGE + 1 + skip.size}`).all()).results as Row[]
    : (await env.DB.prepare(`SELECT id, seq FROM workouts WHERE seq > ? AND updated_by = 'web' ORDER BY seq LIMIT ${PAGE + 1 + skip.size}`).bind(request.cursor).all()).results as Row[];
  const rows = pending.filter((row) => !skip.has(String(row.id)));
  const more = rows.length > PAGE;
  const page = rows.slice(0, PAGE);
  const loaded = page.length ? await loadWorkouts(page.map((row) => String(row.id))) : new Map();
  const changes: SyncResponse["changes"] = [];
  const deleted: SyncResponse["deleted"] = [];
  for (const row of page) {
    const server = loaded.get(String(row.id));
    if (!server) continue;
    if (server.deletedAt) deleted.push({ id: server.id, rev: server.rev });
    else changes.push({ id: server.id, rev: server.rev, workout: server.workout });
  }
  const cursor = more ? Number(page[page.length - 1].seq) : await currentSeq();
  return { accepted, conflicts, changes, deleted, cursor, more };
}

/* ───────── Web の保存・削除・戻す ───────── */

export type WebResult<T = ServerWorkout> = { ok: true; value: T } | { ok: false; reason: "notfound" | "active" | "stale" | "template" };

export async function saveWebEdit(id: string, edit: WorkoutDto, baseRev: number): Promise<WebResult> {
  const server = (await loadWorkouts([id])).get(id);
  if (!server || server.deletedAt) return { ok: false, reason: "notfound" };
  if (server.workout.isActive) return { ok: false, reason: "active" };
  if (server.rev !== baseRev) return { ok: false, reason: "stale" };
  const templates = await loadTemplates();
  if (edit.exercises.some((exercise) => !exercise.templateId || !templates.has(exercise.templateId))) return { ok: false, reason: "template" };
  const now = new Date().toISOString();
  const next: WorkoutDto = { ...edit, id, isActive: false };
  await env.DB.batch([
    ...revisionStatements(id, server.rev, "web_edit", "web", server.workout, now),
    ...writeStatements(next, templates, await contentHash(next), server.rev + 1, "web", now),
  ]);
  return { ok: true, value: { id, rev: server.rev + 1, workout: next } };
}

export async function deleteWebWorkout(id: string, baseRev: number): Promise<WebResult<{ id: string; rev: number }>> {
  const server = (await loadWorkouts([id])).get(id);
  if (!server || server.deletedAt) return { ok: false, reason: "notfound" };
  if (server.workout.isActive) return { ok: false, reason: "active" };
  if (server.rev !== baseRev) return { ok: false, reason: "stale" };
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE workouts SET deleted_at = ?, rev = rev + 1, updated_by = 'web', updated_at = ? WHERE id = ?").bind(now, now, id),
    ...bumpSeq(id),
  ]);
  return { ok: true, value: { id, rev: server.rev + 1 } };
}

/** revisionId なし: 削除を取り消す。あり: その控えの内容に戻す(いまの内容も控える) */
export async function restoreWebWorkout(id: string, revisionId?: number): Promise<WebResult> {
  const server = (await loadWorkouts([id])).get(id);
  if (!server) return { ok: false, reason: "notfound" };
  const now = new Date().toISOString();
  if (revisionId === undefined) {
    if (!server.deletedAt) return { ok: true, value: { id, rev: server.rev, workout: server.workout } };
    await env.DB.batch([
      env.DB.prepare("UPDATE workouts SET deleted_at = NULL, rev = rev + 1, updated_by = 'web', updated_at = ? WHERE id = ?").bind(now, id),
      ...bumpSeq(id),
    ]);
    return { ok: true, value: { id, rev: server.rev + 1, workout: server.workout } };
  }
  const row = await env.DB.prepare("SELECT snapshot FROM workout_revisions WHERE id = ? AND workout_id = ?").bind(revisionId, id).first<{ snapshot: string }>();
  if (!row) return { ok: false, reason: "notfound" };
  if (server.workout.isActive) return { ok: false, reason: "active" };
  const snapshot = JSON.parse(row.snapshot) as WorkoutDto;
  const templates = await loadTemplates();
  const next: WorkoutDto = { ...snapshot, id, isActive: false };
  await env.DB.batch([
    ...revisionStatements(id, server.rev, "restore", "web", server.workout, now),
    ...writeStatements(next, templates, await contentHash(next), server.rev + 1, "web", now),
  ]);
  return { ok: true, value: { id, rev: server.rev + 1, workout: next } };
}

export async function listRevisions(id: string) {
  const rows = (await env.DB.prepare("SELECT id, rev, reason, source, snapshot, created_at FROM workout_revisions WHERE workout_id = ? ORDER BY id DESC").bind(id).all()).results as Row[];
  return rows.map((row) => {
    const snapshot = JSON.parse(String(row.snapshot)) as WorkoutDto;
    const stats = workoutStats(snapshot);
    return { id: Number(row.id), rev: Number(row.rev), reason: String(row.reason), source: String(row.source), createdAt: String(row.created_at),
      summary: { exercises: stats.exerciseCount, sets: stats.setCount, volumeKg: stats.volumeKg }, workout: snapshot };
  });
}
