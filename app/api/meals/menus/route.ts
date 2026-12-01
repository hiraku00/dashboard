import { ensureSchema } from "@/db";
import { normalizeMenu } from "@/app/lib/meal-input";
import { missingFoodsError, saveMenu } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** POST { name, mealType?: "breakfast"|"lunch"|"dinner"|"snack"|"", items: [食材] }: マイメニュー(よく食べる食事の定番セット)を作る。
 *  食材は { foodCode, label, grams, unitName?, unitGrams? }(食品番号は、成分表か自分の食品にあるものだけ)。
 *  栄養は保存せず、記録のたびに成分表の値から計算する。 */
export const POST = route(async (request: Request) => {
  const normalized = normalizeMenu(await request.json().catch(() => null));
  if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const problem = await missingFoodsError(normalized.menu.items.map((item) => item.foodCode));
  if (problem) return Response.json({ error: problem }, { status: 400 });
  return Response.json({ id: await saveMenu(null, normalized.menu) }, { status: 201 });
});
