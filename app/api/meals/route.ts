import { ensureSchema } from "@/db";
import { MAX_PHOTOS, MAX_PHOTO_BYTES, isMealDay, normalizeMealFields, normalizeMenuItems, normalizePickedItems } from "@/app/lib/meal-input";
import { createMeal, mealByClientRequest, menuMealItems, pickedMealItems, type SentMeal } from "@/app/lib/meal-store";
import { mealsModel } from "@/app/lib/queries/meal";
import { route } from "@/app/lib/route";
import { mealToday } from "@/app/lib/meal-time";

/** GET /api/meals?date=YYYY-MM-DD: その日の食事と、確認が要る食事(画面の /meals と同じ読み取り)。 */
export const GET = route(async (request: Request) => {
  const today = mealToday();
  const date = new URL(request.url).searchParams.get("date") ?? today;
  if (!isMealDay(date)) return Response.json({ error: "dateはYYYY-MM-DDの実在する日で指定してください。" }, { status: 400 });
  return Response.json(await mealsModel(date, today));
});

/** POST /api/meals(multipart/form-data): 食事を1件記録する。写真(photo、最大4枚)はブラウザで縮小した JPEG。
 *  フィールド: eatenAt(タイムゾーン付きISO)・mealType・placeKind・placeName・note・placeLat・placeLng、写真ごとの takenAt(photoTakenAt、photo と同じ順)。
 *  解析は Mac が後から進める(解析待ちで保存して、すぐ返す)。
 *  clientRequestId(UUID、任意): 同じ値の食事が既にあれば保存せず、200 { id, day, status, duplicate: true } を返す(再送用)。
 *  履歴・検索から記録するとき(pickedItems: [{ kind: "food", foodCode, label, grams } | { kind: "past", itemId, grams }] の JSON): 解析は通さず、
 *  成分表か過去の品目の値(サーバーが読み直す)から栄養を計算して、確定で保存する。
 *  マイメニューから記録するとき(menuItems: [{ foodCode, label, grams }] の JSON、menuId 任意): 写真は0〜4枚(任意)。解析は通さず、
 *  成分表(自分の食品を含む)の値から栄養を計算して、確定で保存する(メニューの使用回数も数える)。 */
const duplicated = (meal: SentMeal) => Response.json({ ...meal, duplicate: true });

export const POST = route(async (request: Request) => {
  const form = await request.formData().catch(() => null);
  if (!form) return Response.json({ error: "multipart/form-dataで送ってください。" }, { status: 400 });
  const fields = normalizeMealFields({
    eatenAt: form.get("eatenAt"), mealType: form.get("mealType"), placeKind: form.get("placeKind"), placeName: form.get("placeName"),
    placeUrl: form.get("placeUrl"), note: form.get("note"), placeLat: form.get("placeLat"), placeLng: form.get("placeLng"),
  });
  if (!fields.ok) return Response.json({ error: fields.error }, { status: 400 });
  const sentId = form.get("clientRequestId");
  if (sentId !== null && !(typeof sentId === "string" && /^[0-9a-fA-F-]{36}$/.test(sentId))) return Response.json({ error: "clientRequestIdはUUIDで指定してください。" }, { status: 400 });
  const clientRequestId = typeof sentId === "string" ? sentId.toLowerCase() : null;
  const files = form.getAll("photo").filter((entry): entry is File => typeof entry !== "string");
  const menuRaw = form.get("menuItems");
  let menuItems: ReturnType<typeof normalizeMenuItems> | null = null;
  if (typeof menuRaw === "string" && menuRaw) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(menuRaw);
    } catch {
      return Response.json({ error: "menuItemsがJSONではありません。" }, { status: 400 });
    }
    menuItems = normalizeMenuItems(parsed);
    if (!menuItems.ok) return Response.json({ error: menuItems.error }, { status: 400 });
  }
  const pickedRaw = form.get("pickedItems");
  let pickedItems: ReturnType<typeof normalizePickedItems> | null = null;
  if (typeof pickedRaw === "string" && pickedRaw) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(pickedRaw);
    } catch {
      return Response.json({ error: "pickedItemsがJSONではありません。" }, { status: 400 });
    }
    pickedItems = normalizePickedItems(parsed);
    if (!pickedItems.ok) return Response.json({ error: pickedItems.error }, { status: 400 });
  }
  if (!files.length && !menuItems && !pickedItems) return Response.json({ error: "写真を1枚以上付けてください。" }, { status: 400 });
  if (files.length > MAX_PHOTOS) return Response.json({ error: `写真は${MAX_PHOTOS}枚までです。` }, { status: 400 });
  const takenAt = form.getAll("photoTakenAt").map((entry) => (typeof entry === "string" && entry ? entry : null));
  const photos: { bytes: ArrayBuffer; takenAt: string | null }[] = [];
  for (const [index, file] of files.entries()) {
    if (file.size > MAX_PHOTO_BYTES) return Response.json({ error: `写真は1枚${MAX_PHOTO_BYTES / 1024 / 1024}MBまでです(縮小してから送ってください)。` }, { status: 413 });
    const bytes = await file.arrayBuffer();
    // JPEG の先頭(FF D8 FF)。ブラウザで JPEG にして送る約束なので、それ以外は断る
    const head = new Uint8Array(bytes, 0, Math.min(3, bytes.byteLength));
    if (head.length < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return Response.json({ error: "写真はJPEGで送ってください。" }, { status: 415 });
    photos.push({ bytes, takenAt: takenAt[index]?.slice(0, 40) ?? null });
  }
  await ensureSchema({ seed: false });
  // 写真を R2 に置く前に確かめる(再送のたびに、使われない写真を残さない)
  const sent = clientRequestId ? await mealByClientRequest(clientRequestId) : null;
  if (sent) return duplicated(sent);
  if (menuItems?.ok) {
    const built = await menuMealItems(menuItems.items);
    if (!built.ok) return Response.json({ error: built.error }, { status: 400 });
    const menuId = form.get("menuId");
    const { id, duplicate } = await createMeal(fields.fields, photos, { items: built.items, menuId: typeof menuId === "string" && /^[0-9a-f-]{36}$/.test(menuId) ? menuId : null }, clientRequestId);
    if (duplicate) return duplicated(duplicate);
    return Response.json({ id, day: fields.fields.day, status: "confirmed" }, { status: 201 });
  }
  if (pickedItems?.ok) {
    const built = await pickedMealItems(pickedItems.items);
    if (!built.ok) return Response.json({ error: built.error }, { status: 400 });
    const { id, duplicate } = await createMeal(fields.fields, photos, { items: built.items, menuId: null }, clientRequestId);
    if (duplicate) return duplicated(duplicate);
    return Response.json({ id, day: fields.fields.day, status: "confirmed" }, { status: 201 });
  }
  const { id, duplicate } = await createMeal(fields.fields, photos, undefined, clientRequestId);
  if (duplicate) return duplicated(duplicate);
  return Response.json({ id, day: fields.fields.day, status: "pending" }, { status: 201 });
});
