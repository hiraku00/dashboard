import { ensureSchema } from "@/db";
import { itemImageKey } from "@/app/lib/meal-store";
import { getPortalObject } from "@/app/lib/r2-storage";
import { route } from "@/app/lib/route";

/** 品目の代表の画像を返す。差し替えると id が変わるので、長くキャッシュできる。 */
type Context = { params: Promise<{ id: string }> };
const notFound = () => Response.json({ error: "画像が見つかりません。" }, { status: 404 });

export const GET = route(async (_request: Request, { params }: Context) => {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return notFound();
  await ensureSchema({ seed: false });
  const key = await itemImageKey(id);
  const object = key ? await getPortalObject(key) : null;
  if (!object) return notFound();
  return new Response(object.body, {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
});
