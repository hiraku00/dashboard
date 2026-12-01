import { ensureSchema } from "@/db";
import { normalizeMenu } from "@/app/lib/meal-input";
import { foodsByCodes, saveMenu } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** POST { name, mealType?: "breakfast"|"lunch"|"dinner"|"snack"|"", items: [{ foodCode, label, grams }] }: マイメニュー(よく食べる食事の定番セット)を作る。
 *  食材の食品番号は、成分表か自分の食品にあるものだけ。栄養は保存せず、記録のたびに成分表の値から計算する。 */
export const POST = route(async (request: Request) => {
  const normalized = normalizeMenu(await request.json().catch(() => null));
  if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const codes = normalized.menu.items.map((item) => item.foodCode);
  const found = await foodsByCodes(codes);
  const missing = [...new Set(codes.filter((code) => !found.has(code)))];
  if (missing.length) return Response.json({ error: `成分表に無い食品です: ${missing.join("、")}` }, { status: 400 });
  return Response.json({ id: await saveMenu(null, normalized.menu) }, { status: 201 });
});
