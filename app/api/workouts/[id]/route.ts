import { ensureSchema } from "@/db";
import { readId, readWorkout } from "@/app/lib/workout-input";
import { deleteWebWorkout, saveWebEdit, type WebResult } from "@/app/lib/workout-store";
import { route } from "@/app/lib/route";

type Context = { params: Promise<{ id: string }> };

/** Web の失敗の返し方(アプリの Service Token はここを呼べない) */
export function webFailure(result: Extract<WebResult<unknown>, { ok: false }>) {
  if (result.reason === "notfound") return Response.json({ error: "この記録は見つかりません。" }, { status: 404 });
  if (result.reason === "active") return Response.json({ error: "トレーニング中の記録は、Web では直せません。", code: "active" }, { status: 409 });
  if (result.reason === "template") return Response.json({ error: "知らない種目が入っています。", code: "template" }, { status: 400 });
  return Response.json({ error: "アプリから新しい内容が届いていました。読み直してから直してください。", code: "stale" }, { status: 409 });
}

/** PUT { baseRev, day, name, notes, editedStartAt, editedEndAt, exercises: [{ id?, templateId, notes, sets: [{ id?, weightKg, bodyweight, reps, done, completedAt?, comment }] }] }:
 *  記録をまるごと入れ替える(集計はサーバーが計算し直す)。baseRev が違えば409(stale)、トレーニング中は409(active)。直す前の内容は控えに残る。
 *  DELETE ?baseRev=: 印だけ付けて消す(POST /api/workouts/:id/restore で戻せる)。 */
export const PUT = route(async (request: Request, context: Context) => {
  const id = readId((await context.params).id);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!id || !body) return Response.json({ error: "本文が正しくありません。" }, { status: 400 });
  const baseRev = Number(body.baseRev);
  if (!Number.isInteger(baseRev) || baseRev < 0) return Response.json({ error: "baseRev が正しくありません。" }, { status: 400 });
  // 新しく足した種目・セットの id はサーバーが振る
  const fill = (list: unknown, child?: string) => Array.isArray(list)
    ? list.map((entry) => {
        if (typeof entry !== "object" || entry === null) return entry;
        const record = { ...(entry as Record<string, unknown>) };
        if (!record.id) record.id = crypto.randomUUID();
        if (child && Array.isArray(record[child])) record[child] = fill(record[child]);
        return record;
      })
    : list;
  const parsed = readWorkout({ ...body, id, exercises: fill(body.exercises, "sets") }, id);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const result = await saveWebEdit(id, parsed.value, baseRev);
  return result.ok ? Response.json({ ok: true, id, rev: result.value.rev, workout: result.value.workout }) : webFailure(result);
});

export const DELETE = route(async (request: Request, context: Context) => {
  const id = readId((await context.params).id);
  const baseRev = Number(new URL(request.url).searchParams.get("baseRev"));
  if (!id || !Number.isInteger(baseRev) || baseRev < 0) return Response.json({ error: "id か baseRev が正しくありません。" }, { status: 400 });
  await ensureSchema({ seed: false });
  const result = await deleteWebWorkout(id, baseRev);
  return result.ok ? Response.json({ ok: true, id, rev: result.value.rev }) : webFailure(result);
});
