import { ensureSchema } from "@/db";
import { readId } from "@/app/lib/workout-input";
import { listRevisions } from "@/app/lib/workout-store";
import { route } from "@/app/lib/route";

/** GET: 直す前・ぶつかったときの控えの一覧(新しい順、20件まで) */
export const GET = route(async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  const id = readId((await context.params).id);
  if (!id) return Response.json({ error: "id が正しくありません。" }, { status: 400 });
  await ensureSchema({ seed: false });
  return Response.json({ revisions: await listRevisions(id) });
});
