import { ensureSchema } from "@/db";
import { readJpeg } from "@/app/lib/meal-photo";
import { putItemImage } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** PUT (multipart: name, photo): 品目の代表の画像(履歴の一覧に出す)を差し替える。過去の食事の写真は変えない。 */
export const PUT = route(async (request: Request) => {
  const form = await request.formData().catch(() => null);
  if (!form) return Response.json({ error: "multipart/form-dataで送ってください。" }, { status: 400 });
  const name = form.get("name");
  if (typeof name !== "string" || !name.trim() || name.length > 100) return Response.json({ error: "nameは100字までの品目の名前にしてください。" }, { status: 400 });
  const jpeg = await readJpeg(form.get("photo"));
  if (!jpeg.ok) return Response.json({ error: jpeg.error }, { status: jpeg.status });
  await ensureSchema({ seed: false });
  return Response.json({ ok: true, imageId: await putItemImage(name, jpeg.bytes) });
});
