import { ensureSchema } from "@/db";
import { photoObject } from "@/app/lib/meal-store";
import { getPortalObject } from "@/app/lib/r2-storage";
import { route } from "@/app/lib/route";

/** 食事の写真を返す(画面の <img> と、Mac の解析が使う)。R2 は公開せず、Access の内側のこの経路でだけ配る。 */
type Context = { params: Promise<{ id: string }> };

export const GET = route(async (_request: Request, { params }: Context) => {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return Response.json({ error: "写真が見つかりません。" }, { status: 404 });
  await ensureSchema({ seed: false });
  const photo = await photoObject(id);
  const object = photo ? await getPortalObject(photo.key) : null;
  if (!photo || !object) return Response.json({ error: "写真が見つかりません。" }, { status: 404 });
  return new Response(object.body, {
    headers: { "Content-Type": photo.contentType, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
});
