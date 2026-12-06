import { ensureSchema } from "@/db";
import { parseSyncRequest } from "@/app/lib/workout-input";
import { syncWorkouts } from "@/app/lib/workout-store";
import { route } from "@/app/lib/route";

/** POST: iPhone アプリ Workout Log との同期(docs/workout-log-design.md §5)。
 *  { cursor, app, templates, upserts: [{ baseRev, workout }], deletes: [{ id, baseRev }] } を受け、
 *  { accepted, conflicts, changes, deleted, cursor, more } を返す。1回の upserts は20件まで(超えたら413)。
 *  アプリ専用の Service Token(ACCESS_WORKOUT_CLIENT_IDS)は、このパスだけを呼べる。 */
export const POST = route(async (request: Request) => {
  const body = await request.json().catch(() => null);
  const parsed = parseSyncRequest(body);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: parsed.status ?? 400 });
  await ensureSchema({ seed: false });
  return Response.json(await syncWorkouts(parsed.value));
});
