import { ensureSchema } from "@/db";
import { normalizeDish } from "@/app/lib/meal-input";
import { deleteDish, missingFoodsError, saveDish } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** PUT: 料理をまるごと入れ替える(本文は POST /api/meals/dishes と同じ。作り方の id を送れば、メニューの既定の作り方の指定が保たれる)。
 *  DELETE: 消す(メニューの中の、その料理の部品は、画面に出なくなる。これまでの食事の記録は残る)。 */
type Context = { params: Promise<{ id: string }> };

const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);
const notFound = () => Response.json({ error: "料理が見つかりません。" }, { status: 404 });

export const PUT = route(async (request: Request, { params }: Context) => {
  const { id } = await params;
  if (!isId(id)) return notFound();
  const normalized = normalizeDish(await request.json().catch(() => null));
  if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const problem = await missingFoodsError(normalized.dish.variants.flatMap((variant) => variant.items.map((item) => item.foodCode)));
  if (problem) return Response.json({ error: problem }, { status: 400 });
  return (await saveDish(id, normalized.dish)) ? Response.json({ ok: true, id, variants: normalized.dish.variants.map(({ id: variantId, name }) => ({ id: variantId, name })) }) : notFound();
});

export const DELETE = route(async (_request: Request, { params }: Context) => {
  const { id } = await params;
  if (!isId(id)) return notFound();
  await ensureSchema({ seed: false });
  return Response.json({ ok: true, id, deleted: await deleteDish(id) });
});
