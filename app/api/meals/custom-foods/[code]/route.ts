import { ensureSchema } from "@/db";
import { normalizeCustomFood } from "@/app/lib/meal-input";
import { updateCustomFood } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** PUT: 自分で足した食品を直す(本文は POST /api/meals/custom-foods と同じ)。成分表の食品(C で始まらない番号)は直せない。
 *  すでに記録した食事の栄養は、そのときの値のまま(マイメニューから新しく記録するときから、直した値になる)。 */
type Context = { params: Promise<{ code: string }> };

export const PUT = route(async (request: Request, { params }: Context) => {
  const { code } = await params;
  if (!/^C[0-9a-f]{8}$/.test(code)) return Response.json({ error: "自分で足した食品ではありません。" }, { status: 404 });
  const normalized = normalizeCustomFood(await request.json().catch(() => null));
  if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
  await ensureSchema({ seed: false });
  return (await updateCustomFood(code, normalized.food))
    ? Response.json({ ok: true, foodCode: code, per100: normalized.food.per100 })
    : Response.json({ error: "食品が見つかりません。" }, { status: 404 });
});
