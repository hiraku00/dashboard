import { env } from "cloudflare:test";
import { beforeAll, describe, expect, test } from "vitest";
import { ensureSchema } from "@/db";
import { initTodo } from "@/app/lib/todo-lib";
import { POST as tasksPost } from "@/app/api/todos/tasks/route";
import { DELETE as taskDelete, GET as taskGet, PATCH as taskPatch } from "@/app/api/todos/tasks/[id]/route";
import { POST as taskMove } from "@/app/api/todos/tasks/[id]/move/route";

// To Do の1件の更新・移動・削除。画面からの操作がそのまま通る道で、版番号(version)による取り合いの検出は
// UPDATE の WHERE 句だけが担っている(どちらの route.ts にも理由がある)。

type Shape = { id: string; columnId: string; title: string; description: string; priority: number | null; dueTime: string | null; occurrenceDate: string | null; completedAt: string | null; position: number; version: number };
type Reply = { status: number; task: Shape; error?: string };

beforeAll(async () => {
  await ensureSchema({ seed: false });
  await initTodo();
});

const jsonRequest = (method: string, body?: unknown) => new Request("http://x/api/todos/tasks/x", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const reply = async (response: Response) => ({ status: response.status, ...(await response.json() as object) }) as Reply;
const patch = async (id: string, body: unknown) => reply(await taskPatch(jsonRequest("PATCH", body), params(id)));
const move = async (id: string, body: unknown) => reply(await taskMove(jsonRequest("POST", body), params(id)));
const get = async (id: string) => reply(await taskGet(jsonRequest("GET"), params(id)));
const remove = async (id: string) => reply(await taskDelete(jsonRequest("DELETE"), params(id)));

/** 日付ごとに並び順が独立しているので、テストごとに別の日を使う。 */
async function create(date: string, title: string, columnId = "todo-today") {
  const response = await tasksPost(jsonRequest("POST", { title, columnId, occurrenceDate: date }));
  expect(response.status).toBe(201);
  return ((await response.json()) as { task: { id: string } }).task.id;
}
const order = async (date: string, columnId: string) => ((await env.DB.prepare("SELECT title FROM todo_tasks WHERE occurrence_date=? AND column_id=? AND deleted_at IS NULL ORDER BY position").bind(date, columnId).all<{ title: string }>()).results ?? []).map((row) => row.title);

describe("更新(PATCH)", () => {
  test("中身を書き換え、版番号を1つ進める", async () => {
    const id = await create("2026-03-01", "前");
    const updated = await patch(id, { title: "後", description: "メモ", priority: 2, dueTime: "09:30", occurrenceDate: "2026-03-02", columnId: "todo-doing", version: 1 });
    expect(updated.status).toBe(200);
    expect(updated.task).toMatchObject({ title: "後", description: "メモ", priority: 2, dueTime: "09:30", occurrenceDate: "2026-03-02", columnId: "todo-doing", completedAt: null, version: 2 });
    expect((await get(id)).task).toEqual(updated.task);
  });

  test("古い版番号では書き換えず、409 を返す", async () => {
    const id = await create("2026-03-03", "元");
    expect((await patch(id, { title: "先に保存した側", occurrenceDate: "2026-03-03", version: 1 })).status).toBe(200);
    for (const version of [1, undefined]) {
      const stale = await patch(id, { title: "あとから来た古い側", occurrenceDate: "2026-03-03", version });
      expect(stale.status).toBe(409);
      expect(stale.error).toContain("再読み込み");
    }
    expect((await get(id)).task).toMatchObject({ title: "先に保存した側", version: 2 });
  });

  test("同時に来た2つの更新は、片方だけが通る", async () => {
    const id = await create("2026-03-04", "元");
    const results = await Promise.all(["A", "B"].map((title) => patch(id, { title, occurrenceDate: "2026-03-04", version: 1 })));
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect((await get(id)).task).toMatchObject({ title: results.find((result) => result.status === 200)!.task.title, version: 2 });
  });

  test("完了へ移すと完了時刻が付き、完了のまま直しても変わらず、戻すと消える", async () => {
    const id = await create("2026-03-05", "片付け");
    const base = { title: "片付け", occurrenceDate: "2026-03-05" };
    const done = await patch(id, { ...base, columnId: "todo-done", version: 1 });
    expect(done.task.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect((await patch(id, { ...base, description: "追記", version: 2 })).task.completedAt).toBe(done.task.completedAt);
    expect((await patch(id, { ...base, columnId: "todo-today", version: 3 })).task.completedAt).toBeNull();
  });

  test("空の題名・無いリストは 400、無いタスクは 404 で、どれも何も変えない", async () => {
    const id = await create("2026-03-06", "そのまま");
    expect((await patch(id, { title: "  ", version: 1 })).status).toBe(400);
    expect((await patch(id, { title: "x", columnId: "no-such-column", version: 1 })).status).toBe(400);
    expect((await patch("no-such-task", { title: "x", version: 1 })).status).toBe(404);
    expect((await get(id)).task).toMatchObject({ title: "そのまま", columnId: "todo-today", version: 1 });
  });
});

describe("移動(POST …/move)", () => {
  test("末尾への移動と、指定したタスクの前への移動で、順番を詰め直す", async () => {
    const date = "2026-03-10";
    const a = await create(date, "A"); await create(date, "B"); const c = await create(date, "C");
    const x = await create(date, "X", "todo-doing");
    expect((await move(c, { columnId: "todo-today", beforeId: a, version: 1 })).task).toMatchObject({ position: 1, version: 2 });
    expect(await order(date, "todo-today")).toEqual(["C", "A", "B"]);
    expect((await move(x, { columnId: "todo-today", version: 1 })).task).toMatchObject({ columnId: "todo-today", position: 4 });
    expect(await order(date, "todo-today")).toEqual(["C", "A", "B", "X"]);
    expect(await order(date, "todo-doing")).toEqual([]);
  });

  test("別の日のタスクの順番には触らない", async () => {
    await create("2026-03-11", "別の日1"); await create("2026-03-11", "別の日2");
    const id = await create("2026-03-12", "動かす", "todo-inbox");
    expect((await move(id, { columnId: "todo-today", version: 1 })).task.position).toBe(1);
    expect(await order("2026-03-11", "todo-today")).toEqual(["別の日1", "別の日2"]);
  });

  test("完了へ動かすと完了時刻が付き、移動の記録が1件残る", async () => {
    const id = await create("2026-03-13", "終わらせる");
    expect((await move(id, { columnId: "todo-done", version: 1 })).task.completedAt).toBeTruthy();
    const events = (await env.DB.prepare("SELECT event_type, from_column_id, to_column_id FROM todo_task_events WHERE task_id=?").bind(id).all()).results;
    expect(events).toEqual([{ event_type: "moved", from_column_id: "todo-today", to_column_id: "todo-done" }]);
  });

  test("古い版番号の移動は 409 で、並びも記録も変えない", async () => {
    const date = "2026-03-14";
    const a = await create(date, "A"); const b = await create(date, "B");
    expect((await move(b, { columnId: "todo-today", beforeId: a, version: 9 })).status).toBe(409);
    expect(await order(date, "todo-today")).toEqual(["A", "B"]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM todo_task_events WHERE task_id=?").bind(b).first("n")).toBe(0);
  });

  test("無い移動先・無い挿入位置は 400、無いタスクは 404", async () => {
    const id = await create("2026-03-15", "A");
    expect((await move(id, { columnId: "no-such-column", version: 1 })).status).toBe(400);
    expect((await move(id, { columnId: "todo-today", beforeId: "no-such-task", version: 1 })).status).toBe(400);
    expect((await move("no-such-task", { columnId: "todo-today", version: 1 })).status).toBe(404);
  });
});

test("削除(DELETE)は印を付けるだけで行は残し、そのあとの取得・更新・移動・削除は 404 になる", async () => {
  const id = await create("2026-03-20", "消す");
  const keep = await create("2026-03-20", "残す");
  expect((await remove(id)).status).toBe(200);
  expect((await get(id)).status).toBe(404);
  expect((await patch(id, { title: "x", version: 1 })).status).toBe(404);
  expect((await move(id, { columnId: "todo-done", version: 1 })).status).toBe(404);
  expect((await remove(id)).status).toBe(404);
  expect((await get(keep)).status).toBe(200);
  expect(await env.DB.prepare("SELECT title FROM todo_tasks WHERE id=? AND deleted_at IS NOT NULL").bind(id).first("title")).toBe("消す");
});
