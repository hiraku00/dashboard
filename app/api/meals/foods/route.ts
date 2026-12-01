import { env } from "cloudflare:workers";
import { ensureSchema } from "@/db";
import { requireServiceToken } from "@/app/lib/access";
import { MAX_FOODS_PER_REQUEST, normalizeFood, type FoodInput } from "@/app/lib/meal-input";
import { importFoods } from "@/app/lib/meal-store";
import { searchFoods } from "@/app/lib/queries/meal";
import { route } from "@/app/lib/route";

/** GET /api/meals/foods?q=: 成分表の食品を名前で探す(画面で品目を足すときの候補。最大20件)。 */
export const GET = route(async (request: Request) => {
  const term = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 40);
  if (!term) return Response.json({ foods: [] });
  return Response.json({ foods: await searchFoods(term) });
});

/** POST { foods: [{ foodCode, name, values: { kcal, protein, ... } }] }: 成分表(日本食品標準成分表(八訂)増補2023)の取り込み。
 *  Mac の collector/meals/import_foods.py が、1リクエスト40件ずつ送る。同じ foodCode は上書き。Service Token からだけ受け付ける。 */
export const POST = route(async (request: Request) => {
  const denied = await requireServiceToken(request, env as unknown as Record<string, unknown>);
  if (denied) return denied;
  const body = await request.json().catch(() => null) as { foods?: unknown } | null;
  const list = Array.isArray(body?.foods) ? body.foods : null;
  if (!list?.length) return Response.json({ error: "foodsが必要です。" }, { status: 400 });
  if (list.length > MAX_FOODS_PER_REQUEST) return Response.json({ error: `foodsは1リクエストあたり${MAX_FOODS_PER_REQUEST}件までです。` }, { status: 400 });
  const foods: FoodInput[] = [];
  for (const [index, raw] of list.entries()) {
    const food = normalizeFood(raw);
    if (!food) return Response.json({ error: `foods[${index}]が正しくありません(foodCode・name・values)。` }, { status: 400 });
    foods.push(food);
  }
  await ensureSchema({ seed: false });
  return Response.json({ imported: await importFoods(foods) });
});
