import { ensureSchema } from "@/db";
import { normalizeAnswers, normalizeItems, normalizeMealFields } from "@/app/lib/meal-input";
import { copyMeal, currentMealFields, deleteMeal, keepOnlyPhoto, requeueMeal, saveEdits } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** 画面で食事を直す。
 *  PUT { items: [{ name, nameTh?, grams, source, per100, ingredients?, portionNote?, confidence? }], confirm?: boolean, eatenAt?, mealType?, placeKind?, placeName?, placeUrl?, note?, baseUpdatedAt? }:
 *    品目をまるごと入れ替える(栄養の値と合計は、サーバーが per100 × grams で計算し直す)。confirm: true なら確定。解析中の食事には書けない(409)。
 *  POST { action: "keep_photo", photoId }: 写真を1枚だけ残す(ほかの写真は、記録と R2 から消す。元には戻せない。解析待ち・解析中は不可)。
 *  POST { action: "copy", eatenAt, mealType }: 確定済みの食事を、別の時刻・食事の種類で複製する(品目・場所を写す。写真・メモは写さない)。確定前は409。
 *  POST { action: "reanalyze", note?: string, answers?: [{ question, answer }] }: もう一度解析する(解析待ちに戻す)。note があれば、メモを書き換えてから(メモを反映して)解析し直す。
 *    answers があれば、「確かめたいこと」への答えを前の答えに足してから(同じ質問は置き換えて)解析し直す。答えはメモとは別に持つ。
 *  DELETE: 食事を消す(写真は残る)。 */
type Context = { params: Promise<{ id: string }> };

const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);
const notFound = () => Response.json({ error: "食事が見つかりません。" }, { status: 404 });

export const PUT = route(async (request: Request, { params }: Context) => {
  const { id } = await params;
  if (!isId(id)) return notFound();
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return Response.json({ error: "本文がJSONではありません。" }, { status: 400 });
  const items = normalizeItems(body.items);
  if (!items.ok) return Response.json({ error: items.error }, { status: 400 });
  const confirm = body.confirm === true;
  if (confirm && !items.items.length) return Response.json({ error: "品目が無い食事は確定できません。" }, { status: 400 });
  await ensureSchema({ seed: false });
  const current = await currentMealFields(id);
  if (!current) return notFound();
  // 送られなかった項目は、いまの値のまま
  const fields = normalizeMealFields({
    eatenAt: body.eatenAt ?? current.eatenAt,
    mealType: body.mealType ?? current.mealType,
    placeKind: body.placeKind ?? current.placeKind,
    placeName: body.placeName ?? current.placeName,
    placeUrl: body.placeUrl ?? current.placeUrl,
    note: body.note ?? current.note,
  });
  if (!fields.ok) return Response.json({ error: fields.error }, { status: 400 });
  // 任意。開いたときの updatedAt。違えば、ほかの画面で直されたものを上書きしないよう 409(code: "stale")
  const baseUpdatedAt = typeof body.baseUpdatedAt === "string" && body.baseUpdatedAt ? body.baseUpdatedAt : undefined;
  const result = await saveEdits(id, { items: items.items, confirm, fields: fields.fields }, baseUpdatedAt);
  if (result === "not_found") return notFound();
  if (result === "conflict") return Response.json({ error: "解析中の食事は直せません。解析が終わってから直してください。" }, { status: 409 });
  if (result === "stale") return Response.json({ error: "ほかの画面で直されていました。取り直してから直してください。", code: "stale" }, { status: 409 });
  return Response.json({ ok: true, id, status: confirm ? "confirmed" : "ready" });
});

export const POST = route(async (request: Request, { params }: Context) => {
  const { id } = await params;
  if (!isId(id)) return notFound();
  const body = await request.json().catch(() => null) as { action?: unknown; note?: unknown; answers?: unknown; photoId?: unknown } | null;
  if (body?.action === "keep_photo") {
    if (typeof body.photoId !== "string" || !isId(body.photoId)) return Response.json({ error: "photoIdが正しくありません。" }, { status: 400 });
    await ensureSchema({ seed: false });
    const result = await keepOnlyPhoto(id, body.photoId);
    if (result === "notfound") return notFound();
    if (result === "busy") return Response.json({ error: "解析待ち・解析中の食事は、写真を整理できません。解析が終わってからにしてください。" }, { status: 409 });
    return Response.json({ ok: true, id, photoId: body.photoId });
  }
  if (body?.action === "copy") {
    const raw = body as { eatenAt?: unknown; mealType?: unknown };
    await ensureSchema({ seed: false });
    const current = await currentMealFields(id);
    if (!current) return notFound();
    const fields = normalizeMealFields({ eatenAt: raw.eatenAt, mealType: raw.mealType, placeKind: current.placeKind, placeName: current.placeName, placeUrl: current.placeUrl, note: "" });
    if (!fields.ok) return Response.json({ error: fields.error }, { status: 400 });
    const copied = await copyMeal(id, fields.fields);
    if (!copied.ok) return copied.reason === "notfound" ? notFound() : Response.json({ error: "確定していない食事は複製できません。先に確定してください。" }, { status: 409 });
    return Response.json({ ok: true, id: copied.id, day: fields.fields.day, status: "confirmed" }, { status: 201 });
  }
  if (body?.action !== "reanalyze") return Response.json({ error: "actionは reanalyze・keep_photo・copy のどれかです。" }, { status: 400 });
  if (body.note !== undefined && typeof body.note !== "string") return Response.json({ error: "noteは文字列にしてください。" }, { status: 400 });
  await ensureSchema({ seed: false });
  // メモを渡されたら、空白をまとめて300字までにして、書き換えてから解析し直す(メモを反映させたいとき)
  const note = typeof body.note === "string" ? body.note.replace(/\s+/g, " ").trim().slice(0, 300) : undefined;
  const answers = normalizeAnswers(body.answers);
  if (!answers) return Response.json({ error: "answersは { question, answer } の配列にしてください。" }, { status: 400 });
  if (!(await requeueMeal(id, note, answers))) return Response.json({ error: "この食事は、いまは解析し直せません。" }, { status: 409 });
  return Response.json({ ok: true, id, status: "pending" });
});

export const DELETE = route(async (_request: Request, { params }: Context) => {
  const { id } = await params;
  if (!isId(id)) return notFound();
  await ensureSchema({ seed: false });
  return Response.json({ ok: true, id, deleted: await deleteMeal(id) });
});
