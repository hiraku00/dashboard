import { isMealDay } from "@/app/lib/meal-input";
import { STATS_MAX_DAYS, dayRange } from "@/app/lib/meal-stats";
import { statsRange } from "@/app/lib/queries/meal";
import { route } from "@/app/lib/route";

/** GET /api/meals/stats?from=&to=: 期間(最大92日)の日ごとの合計(食事のある日だけ)・体重・期間に効く目標。meals.totals だけを読む。 */
export const GET = route(async (request: Request) => {
  const params = new URL(request.url).searchParams;
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  if (!isMealDay(from) || !isMealDay(to) || from > to) return Response.json({ error: "from・toはYYYY-MM-DDの実在する日で、from <= to にしてください。" }, { status: 400 });
  if (dayRange(from, to).length > STATS_MAX_DAYS) return Response.json({ error: `期間は${STATS_MAX_DAYS}日までです。` }, { status: 400 });
  return Response.json(await statsRange(from, to));
});
