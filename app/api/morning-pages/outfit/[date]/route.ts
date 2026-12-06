import { ensureSchema } from "@/db";
import { MAX_OUTFIT_CHARS, isPageDate, normalizeManualOutfit } from "@/app/lib/morning-page-input";
import { deleteManualOutfit, saveManualOutfit } from "@/app/lib/morning-page-store";
import { route } from "@/app/lib/route";

/** 画面(服装の編集画面)から、その日の服装の品名・ブランドを手で直す。認可は飲酒の編集(../../drinking)と同じ。
 *  PUT { top: {item, brand}, middle, bottom } で保存、DELETE で消して送られた値に戻す。 */
type Context = { params: Promise<{ date: string }> };

const badDate = () => Response.json({ error: "日付はYYYY-MM-DDの実在する日で指定してください。" }, { status: 400 });

export const PUT = route(async (request: Request, { params }: Context) => {
  const { date } = await params;
  if (!isPageDate(date)) return badDate();
  const outfit = normalizeManualOutfit(await request.json().catch(() => null));
  if (!outfit) return Response.json({ error: `上・中・下の品名とブランドを、それぞれ${MAX_OUTFIT_CHARS}文字までで指定してください。` }, { status: 400 });
  await ensureSchema({ seed: false });
  if (!(await saveManualOutfit(date, outfit))) return Response.json({ error: "この日のモーニングページはありません。" }, { status: 404 });
  return Response.json({ ok: true, date });
});

export const DELETE = route(async (_request: Request, { params }: Context) => {
  const { date } = await params;
  if (!isPageDate(date)) return badDate();
  await ensureSchema({ seed: false });
  const deleted = await deleteManualOutfit(date);
  return Response.json({ ok: true, date, deleted });
});
