import { ensureSchema } from "@/db";
import { mealStatuses } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

const MAX_IDS = 20;

/** GET /api/meals/status?ids=<uuid>,<uuid>(最大20件): 食事の状態だけを返す。主キーで引くので、読む行は件数分だけ。 */
export const GET = route(async (request: Request) => {
  const ids = [...new Set((new URL(request.url).searchParams.get("ids") ?? "").split(",").filter(Boolean))];
  if (!ids.length || ids.length > MAX_IDS || !ids.every((id) => /^[0-9a-f-]{36}$/.test(id))) {
    return Response.json({ error: `idsは食事のIDを1〜${MAX_IDS}件、カンマ区切りで指定してください。` }, { status: 400 });
  }
  await ensureSchema({ seed: false });
  return Response.json({ meals: await mealStatuses(ids) });
});
