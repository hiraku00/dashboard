import { ensureSchema } from "@/db";
import { readId } from "@/app/lib/workout-input";
import { restoreWebWorkout } from "@/app/lib/workout-store";
import { webFailure } from "../route";
import { route } from "@/app/lib/route";

/** POST { revisionId? }: revisionId が無ければ削除を取り消す。あれば、その控えの内容に戻す(いまの内容も控えに残る) */
export const POST = route(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  const id = readId((await context.params).id);
  const body = (await request.json().catch(() => ({}))) as { revisionId?: unknown } | null;
  const revisionId = body?.revisionId === undefined || body.revisionId === null ? undefined : Number(body.revisionId);
  if (!id || (revisionId !== undefined && !Number.isInteger(revisionId))) return Response.json({ error: "id か revisionId が正しくありません。" }, { status: 400 });
  await ensureSchema({ seed: false });
  const result = await restoreWebWorkout(id, revisionId);
  return result.ok ? Response.json({ ok: true, id, rev: result.value.rev }) : webFailure(result);
});
