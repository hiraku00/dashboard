import { allFoods, foodsVersion } from "@/app/lib/queries/meal";
import { route } from "@/app/lib/route";

/** GET /api/meals/foods/export?version=: 成分表の全件を { version, foods } で返す。手元の版と同じなら 304(版の1行だけを読む)。
 *  全件は約2,500行を読むので、呼ぶのは1日1回までにする。 */
export const GET = route(async (request: Request) => {
  // 版を先に読む。読んでいる間に書き換わっても、次の確認で取り直せる
  const version = await foodsVersion();
  if (new URL(request.url).searchParams.get("version") === version) return new Response(null, { status: 304 });
  return Response.json({ version, foods: await allFoods() });
});
