import { ensureSchema } from "@/db";
import { normalizeMenu } from "@/app/lib/meal-input";
import { deleteMenu, missingDishError, missingFoodsError, saveMenu } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** PUT: マイメニューをまるごと入れ替える(本文は POST /api/meals/menus と同じ)。DELETE: 消す(これまでの食事の記録は残る)。 */
type Context = { params: Promise<{ id: string }> };

const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);
const notFound = () => Response.json({ error: "メニューが見つかりません。" }, { status: 404 });

export const PUT = route(async (request: Request, { params }: Context) => {
  const { id } = await params;
  if (!isId(id)) return notFound();
  const normalized = normalizeMenu(await request.json().catch(() => null));
  if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const codes = normalized.menu.items.flatMap((part) => (part.kind === "dish" ? [] : [part.foodCode]));
  const problem = (await missingFoodsError(codes)) ?? (await missingDishError(normalized.menu.items));
  if (problem) return Response.json({ error: problem }, { status: 400 });
  return (await saveMenu(id, normalized.menu)) ? Response.json({ ok: true, id }) : notFound();
});

export const DELETE = route(async (_request: Request, { params }: Context) => {
  const { id } = await params;
  if (!isId(id)) return notFound();
  await ensureSchema({ seed: false });
  return Response.json({ ok: true, id, deleted: await deleteMenu(id) });
});
