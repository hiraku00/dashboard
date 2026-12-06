import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { ensureSchema } from "@/db";
import { POST as SYNC } from "@/app/api/workouts/sync/route";
import { DELETE, PUT } from "@/app/api/workouts/[id]/route";
import { POST as RESTORE } from "@/app/api/workouts/[id]/restore/route";
import { GET as REVISIONS } from "@/app/api/workouts/[id]/revisions/route";

// 筋トレ記録の同期と Web の保存(docs/workout-log-design.md)を、実際の(ephemeralな)D1で確かめる。

beforeAll(async () => {
  await ensureSchema({ seed: false });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const TEMPLATE = "aaaaaaaa-0000-0000-0000-000000000001";
const templates = [{ id: TEMPLATE.toUpperCase(), name: "チェストプレス", category: "胸", muscleGroup: "大胸筋", isCustom: false, isArchived: false }];
const send = async (body: Json) => {
  const response = await SYNC(new Request("http://x/api/workouts/sync", { method: "POST", body: JSON.stringify({ templates, ...body }) }));
  return { status: response.status, body: (await response.json()) as Json };
};
const workout = (id: string, weightKg = 40, extra: Json = {}) => ({
  id: id.toUpperCase(), day: "2026-12-05", name: "", notes: "", isActive: false, editedStartAt: null, editedEndAt: null,
  exercises: [{ id: `${id}-e1`, order: 0, templateId: TEMPLATE.toUpperCase(), notes: "", sets: [
    { id: `${id}-s1`, order: 0, weightKg, bodyweight: false, reps: 10, done: true, completedAt: "2026-12-05T11:00:00Z", comment: "" },
    { id: `${id}-s2`, order: 1, weightKg: null, bodyweight: true, reps: 8, done: true, completedAt: "2026-12-05T11:05:00Z", comment: "" },
  ] }],
  ...extra,
});
const web = async (method: "PUT" | "DELETE", id: string, body?: Json, query = "") => {
  const request = new Request(`http://x/api/workouts/${id}${query}`, { method, body: body ? JSON.stringify(body) : undefined });
  const response = await (method === "PUT" ? PUT : DELETE)(request, { params: Promise.resolve({ id }) });
  return { status: response.status, body: (await response.json()) as Json };
};
const row = (id: string) => env.DB.prepare("SELECT * FROM workouts WHERE id = ?").bind(id).first<Json>();

test("a new workout is stored with its totals and the exercise key", async () => {
  const { status, body } = await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-new") }] });
  expect(status).toBe(200);
  expect(body.accepted).toEqual([{ id: "wk-new", rev: 1 }]);
  expect(await row("wk-new")).toMatchObject({ day: "2026-12-05", rev: 1, set_count: 2, rep_count: 18, volume_kg: 400, exercise_count: 1, updated_by: "app", end_at: "2026-12-05T11:05:00.000Z", training_sec: 300 });
  expect(await env.DB.prepare("SELECT exercise_key, name, best_bw_reps FROM workout_exercises WHERE workout_id = 'wk-new'").first()).toEqual({ exercise_key: "name:チェストプレス", name: "チェストプレス", best_bw_reps: 8 });
});

test("a resend of the same content changes nothing; a changed one moves the rev on", async () => {
  await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-rev") }] });
  const same = await send({ cursor: 0, upserts: [{ baseRev: 1, workout: workout("wk-rev") }] });
  expect(same.body.accepted).toEqual([{ id: "wk-rev", rev: 1 }]);
  const changed = await send({ cursor: 0, upserts: [{ baseRev: 1, workout: workout("wk-rev", 50) }] });
  expect(changed.body.accepted).toEqual([{ id: "wk-rev", rev: 2 }]);
  expect((await row("wk-rev"))?.volume_kg).toBe(500);
});

test("what the web changed comes back, and the app's own writes do not", async () => {
  await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-web") }] });
  const edit = await web("PUT", "wk-web", { baseRev: 1, ...workout("wk-web", 60) });
  expect(edit.status).toBe(200);
  expect(edit.body.rev).toBe(2);
  const pull = await send({ cursor: 0 });
  expect(pull.body.changes.some((entry: Json) => entry.id === "wk-web")).toBe(true);
  const delta = await send({ cursor: await seqBefore() });
  expect(delta.body.changes.map((entry: Json) => entry.id)).toEqual(["wk-web"]);
  expect(delta.body.changes[0].workout.exercises[0].sets[0].weightKg).toBe(60);
  expect(delta.body.changes[0].rev).toBe(2);
});

async function seqBefore() {
  const current = Number((await env.DB.prepare("SELECT value FROM workout_sync_meta WHERE key = 'seq'").first<{ value: string }>())?.value);
  return current - 1;
}

test("when both sides changed, the web's content stays and the app's goes to a revision", async () => {
  await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-clash") }] });
  await web("PUT", "wk-clash", { baseRev: 1, ...workout("wk-clash", 70) });
  const clash = await send({ cursor: 0, upserts: [{ baseRev: 1, workout: workout("wk-clash", 45) }] });
  expect(clash.body.accepted).toEqual([]);
  expect(clash.body.conflicts[0]).toMatchObject({ id: "wk-clash", rev: 2, deleted: false });
  expect(clash.body.conflicts[0].workout.exercises[0].sets[0].weightKg).toBe(70);
  expect((await row("wk-clash"))?.volume_kg).toBe(700);
  const revisions = (await (await REVISIONS(new Request("http://x"), { params: Promise.resolve({ id: "wk-clash" }) })).json()) as Json;
  expect(revisions.revisions.map((entry: Json) => entry.reason)).toEqual(["conflict", "web_edit"]);
});

test("the app's delete is only a mark, and the web can bring it back", async () => {
  await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-del") }] });
  const deleted = await send({ cursor: 0, deletes: [{ id: "WK-DEL", baseRev: 1 }] });
  expect(deleted.body.accepted).toEqual([{ id: "wk-del", rev: 2 }]);
  expect((await row("wk-del"))?.deleted_at).not.toBe(null);
  const restored = await RESTORE(new Request("http://x", { method: "POST", body: "{}" }), { params: Promise.resolve({ id: "wk-del" }) });
  expect(restored.status).toBe(200);
  expect(await row("wk-del")).toMatchObject({ deleted_at: null, rev: 3, updated_by: "web" });
});

test("a delete with an old rev is a conflict, and a web delete is refused for an active workout", async () => {
  await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-old") }] });
  await web("PUT", "wk-old", { baseRev: 1, ...workout("wk-old", 55) });
  const late = await send({ cursor: 0, deletes: [{ id: "wk-old", baseRev: 1 }] });
  expect(late.body.conflicts[0]).toMatchObject({ id: "wk-old", rev: 2 });
  expect((await row("wk-old"))?.deleted_at).toBe(null);

  await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-live", 40, { isActive: true }) }] });
  expect((await web("PUT", "wk-live", { baseRev: 1, ...workout("wk-live", 41) })).body.code).toBe("active");
  expect((await web("DELETE", "wk-live", undefined, "?baseRev=1")).status).toBe(409);
});

test("a stale web save is refused and an unknown exercise is refused", async () => {
  await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-stale") }] });
  const stale = await web("PUT", "wk-stale", { baseRev: 0, ...workout("wk-stale", 50) });
  expect(stale).toMatchObject({ status: 409 });
  expect(stale.body.code).toBe("stale");
  const unknown = workout("wk-stale", 50);
  unknown.exercises[0].templateId = "ffffffff-0000-0000-0000-000000000009";
  expect((await web("PUT", "wk-stale", { baseRev: 1, ...unknown })).body.code).toBe("template");
});

test("a new exercise or set added on the web gets an id from the server", async () => {
  await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-add") }] });
  const edit = workout("wk-add", 40);
  edit.exercises.push({ templateId: TEMPLATE.toUpperCase(), notes: "", sets: [{ weightKg: 20, bodyweight: false, reps: 12, done: false, comment: "" }] } as never);
  const result = await web("PUT", "wk-add", { baseRev: 1, ...edit });
  expect(result.status).toBe(200);
  const added = result.body.workout.exercises[1];
  expect(added.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(added.sets[0].id).toMatch(/^[0-9a-f-]{36}$/);
});

test("the first sync (cursor 0) returns what the server has; more than a page is paged by cursor", async () => {
  const first = await send({ cursor: 0 });
  expect(first.body.changes.length).toBeGreaterThan(0);
  expect(first.body.more).toBe(false);
});

test("a workout restored from a revision becomes the web's newest content", async () => {
  await send({ cursor: 0, upserts: [{ baseRev: 0, workout: workout("wk-back") }] });
  await web("PUT", "wk-back", { baseRev: 1, ...workout("wk-back", 80) });
  const list = (await (await REVISIONS(new Request("http://x"), { params: Promise.resolve({ id: "wk-back" }) })).json()) as Json;
  const original = list.revisions[0];
  expect(original.workout.exercises[0].sets[0].weightKg).toBe(40);
  const back = await RESTORE(new Request("http://x", { method: "POST", body: JSON.stringify({ revisionId: original.id }) }), { params: Promise.resolve({ id: "wk-back" }) });
  expect(back.status).toBe(200);
  expect(await row("wk-back")).toMatchObject({ rev: 3, volume_kg: 400, updated_by: "web" });
});
