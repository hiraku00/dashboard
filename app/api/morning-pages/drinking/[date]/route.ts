import { ensureSchema } from "@/db";
import { isPageDate, normalizeManualDrinking } from "@/app/lib/morning-page-input";
import { deleteManualDrinking, saveManualDrinking } from "@/app/lib/morning-page-store";
import { route } from "@/app/lib/route";

/** 画面(飲酒の編集画面)から、その日の飲酒を手で直す。自動の判定(auto-daily-report が送った値)とは別に保存し、画面では手で直した値を優先する。
 *  認可は、この画面の他の更新 API と同じ(Worker 全体の Cloudflare Access の検証と、別サイトからの書き込みの拒否。worker/index.ts)。
 *  Service Token 専用の POST /api/morning-pages とは別。
 *  PUT { status: "yes"|"no", note }(note は400字まで)で保存、DELETE で消して自動の判定に戻す。 */
type Context = { params: Promise<{ date: string }> };

export const PUT = route(async (request: Request, { params }: Context) => {
  const { date } = await params;
  if (!isPageDate(date)) return Response.json({ error: "日付はYYYY-MM-DDの実在する日で指定してください。" }, { status: 400 });
  const body = await request.json().catch(() => null);
  const normalized = normalizeManualDrinking(body);
  if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
  await ensureSchema({ seed: false });
  await saveManualDrinking(date, normalized.drinking);
  return Response.json({ ok: true, date, status: normalized.drinking.status, note: normalized.drinking.note });
});

export const DELETE = route(async (_request: Request, { params }: Context) => {
  const { date } = await params;
  if (!isPageDate(date)) return Response.json({ error: "日付はYYYY-MM-DDの実在する日で指定してください。" }, { status: 400 });
  await ensureSchema({ seed: false });
  const deleted = await deleteManualDrinking(date);
  return Response.json({ ok: true, date, deleted });
});
