import { ensureSchema } from "@/db";
import { normalizeMenu } from "@/app/lib/meal-input";
import { missingDishError, missingFoodsError, saveMenu } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** POST { name, mealType?: "breakfast"|"lunch"|"dinner"|"snack"|"", items: [部品] }: マイメニュー(よく食べる食事の定番セット)を作る。
 *  部品は、食材 { foodCode, label, grams }(食品番号は、成分表か自分の食品にあるものだけ)か、
 *  料理(作り方の違いをまとめたもの)の参照 { kind: "dish", dishId, variantId }(variantId は既定の作り方。空なら先頭)。
 *  栄養は保存せず、記録のたびに成分表の値から計算する。 */
export const POST = route(async (request: Request) => {
  const normalized = normalizeMenu(await request.json().catch(() => null));
  if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const codes = normalized.menu.items.flatMap((part) => (part.kind === "dish" ? [] : [part.foodCode]));
  const problem = (await missingFoodsError(codes)) ?? (await missingDishError(normalized.menu.items));
  if (problem) return Response.json({ error: problem }, { status: 400 });
  return Response.json({ id: await saveMenu(null, normalized.menu) }, { status: 201 });
});
