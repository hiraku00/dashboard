import { ensureSchema } from "@/db";
import { MAX_PHOTOS } from "@/app/lib/meal-input";
import { readJpeg } from "@/app/lib/meal-photo";
import { putMealPhoto, removeMealPhoto } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** 記録した食事の写真を直す。解析待ち・解析中の食事は、解析に写真が要るので断る(409)。消した写真は元に戻せない。
 *  POST (multipart: photo, replacePhotoId?): 写真を足す。replacePhotoId があれば、その写真と差し替える。
 *  DELETE ?photoId=: 写真を1枚消す。 */
type Context = { params: Promise<{ id: string }> };

const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);
const failure = {
  notfound: [404, "食事か写真が見つかりません。"],
  busy: [409, "解析待ち・解析中の食事は、写真を直せません。解析が終わってからにしてください。"],
  full: [409, `写真は${MAX_PHOTOS}枚までです。`],
} as const;
const fail = (reason: keyof typeof failure) => Response.json({ error: failure[reason][1] }, { status: failure[reason][0] });

export const POST = route(async (request: Request, { params }: Context) => {
  const { id } = await params;
  if (!isId(id)) return fail("notfound");
  const form = await request.formData().catch(() => null);
  if (!form) return Response.json({ error: "multipart/form-dataで送ってください。" }, { status: 400 });
  const replace = form.get("replacePhotoId");
  if (replace !== null && !(typeof replace === "string" && isId(replace))) return Response.json({ error: "replacePhotoIdが正しくありません。" }, { status: 400 });
  const jpeg = await readJpeg(form.get("photo"));
  if (!jpeg.ok) return Response.json({ error: jpeg.error }, { status: jpeg.status });
  await ensureSchema({ seed: false });
  const result = await putMealPhoto(id, jpeg.bytes, replace as string | null);
  return typeof result === "string" ? fail(result) : Response.json({ ok: true, id, photoId: result.photoId }, { status: 201 });
});

export const DELETE = route(async (request: Request, { params }: Context) => {
  const { id } = await params;
  const photoId = new URL(request.url).searchParams.get("photoId") ?? "";
  if (!isId(id) || !isId(photoId)) return fail("notfound");
  await ensureSchema({ seed: false });
  const result = await removeMealPhoto(id, photoId);
  return result === "ok" ? Response.json({ ok: true, id }) : fail(result);
});
