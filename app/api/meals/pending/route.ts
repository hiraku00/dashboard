import { env } from "cloudflare:workers";
import { ensureSchema } from "@/db";
import { requireServiceToken } from "@/app/lib/access";
import { claimPendingMeals } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** Mac の解析(collector/meals/analyze.py)が、解析待ちの食事を取りに来る。取った食事は「解析中」になり、
 *  30分たっても結果が戻らなければ解析待ちに戻る。Service Token からだけ受け付ける。 */
const MAX_LIMIT = 5;

export const GET = route(async (request: Request) => {
  const denied = await requireServiceToken(request, env as unknown as Record<string, unknown>);
  if (denied) return denied;
  const requested = Number(new URL(request.url).searchParams.get("limit") ?? 3);
  const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, MAX_LIMIT) : 3;
  await ensureSchema({ seed: false });
  return Response.json({ meals: await claimPendingMeals(limit) });
});
