import { ensureSchema } from "@/db";
import { normalizeDish } from "@/app/lib/meal-input";
import { missingFoodsError, saveDish } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** POST { name, variants: [{ id?, name, items: [{ foodCode, label, grams }] }] }: 料理(作り方の違いをまとめたもの)を作る。
 *  例「鶏むねの調理」= 「塩+料理酒」「塩麹のみ」など、同じ料理の作り方ごとの食材とグラム。マイメニューの部品として、
 *  記録のときに作り方を選べる。variants[].id は省略するとサーバーが決める。食品番号は、成分表か自分の食品にあるものだけ。 */
export const POST = route(async (request: Request) => {
  const normalized = normalizeDish(await request.json().catch(() => null));
  if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const problem = await missingFoodsError(normalized.dish.variants.flatMap((variant) => variant.items.map((item) => item.foodCode)));
  if (problem) return Response.json({ error: problem }, { status: 400 });
  return Response.json({ id: await saveDish(null, normalized.dish), variants: normalized.dish.variants.map(({ id, name }) => ({ id, name })) }, { status: 201 });
});
