import { ensureSchema } from "@/db";
import { normalizeCustomFood } from "@/app/lib/meal-input";
import { createCustomFood } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** POST { name, basisGrams, values: { kcal, protein?, fat?, carbs?, sugar?, fiber? }, sodiumMg?, note? }: 成分表に無い食品(ソース・調味料・包装食品など)を、
 *  栄養表示の値から足す。値は「基準量(basisGrams)あたり」(栄養表示の「1食分」「100gあたり」)で、100gあたりに直して保存する。
 *  糖質が無ければ「炭水化物 − 食物繊維」、食塩相当量はナトリウム(mg)から換算する。表示に無い項目は 0。足した食品は、検索とマイメニューで使える。 */
export const POST = route(async (request: Request) => {
  const normalized = normalizeCustomFood(await request.json().catch(() => null));
  if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const foodCode = await createCustomFood(normalized.food);
  return Response.json({ foodCode, name: normalized.food.name, per100: normalized.food.per100 }, { status: 201 });
});
