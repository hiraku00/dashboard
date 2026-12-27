/** 食事記録の D1・R2 への書き込み。入力の検証は meal-input.ts の純関数に任せ、ここは保存だけを受け持つ。
 *  読み取りは app/lib/queries/meal.ts。 */

import { env } from "cloudflare:workers";
import { putPortalObject } from "./r2-storage.ts";
import { EMPTY_DETAIL, MAX_PHOTOS, mergeAnswers, normalizeAnswers, type AnalysisNotes, type QuestionAnswer, type CustomFoodInput, type FoodInput, type MealFields, type MealItemInput, type MenuInput, type MenuItemInput, type PickedInput } from "./meal-input.ts";
import { EXTRA_NUTRIENT_KEYS, NUTRIENT_KEYS, readNutrients, scaleNutrients, sumNutrients, type Nutrients } from "./meal-nutrients.ts";
import { mealPromptTime } from "./meal-time.ts";

/** 解析中のまま、これより長く戻ってこない食事は、Mac が落ちたとみなして解析待ちに戻す */
const STALE_CLAIM_MS = 30 * 60_000;

type PhotoUpload = { bytes: ArrayBuffer; takenAt: string | null };

/** マイメニューからの記録: 食材ごとの品目(成分表の値から計算済み)。解析を通さず、確定で保存する */
export type MenuMeal = { items: MealItemInput[]; menuId: string | null };

export type SentMeal = { id: string; day: string; status: string };

/** 同じ clientRequestId で保存した食事(消したものも含む。消した後の再送で、また作らないため) */
export async function mealByClientRequest(clientRequestId: string): Promise<SentMeal | null> {
  return env.DB.prepare("SELECT id, day, status FROM meals WHERE client_request_id = ?").bind(clientRequestId).first<SentMeal>();
}

export async function createMeal(fields: MealFields, photos: PhotoUpload[], menuMeal?: MenuMeal, clientRequestId: string | null = null): Promise<{ id: string; duplicate?: SentMeal }> {
  const id = crypto.randomUUID();
  const year = fields.eatenAt.slice(0, 4);
  const now = new Date().toISOString();
  const stored: { id: string; key: string; bytes: number; takenAt: string | null }[] = [];
  let used: number | undefined;
  for (const photo of photos) {
    const photoId = crypto.randomUUID();
    const key = `meals/${year}/${id}/${photoId}.jpg`;
    const result = await putPortalObject({ key, body: photo.bytes, category: "meal-photo", contentType: "image/jpeg", knownUsedBytes: used });
    used = result.usedBytes;
    stored.push({ id: photoId, key, bytes: photo.bytes.byteLength, takenAt: photo.takenAt });
  }
  const built = menuMeal ? itemStatements(id, menuMeal.items) : null;
  const statements = [
    env.DB.prepare(`INSERT INTO meals (id,eaten_at,day,meal_type,place_kind,place_name,place_url,place_lat,place_lng,status,error,note,totals,created_at,updated_at,client_request_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,'',?,?,?,?,?)`)
      .bind(id, fields.eatenAt, fields.day, fields.mealType, fields.placeKind, fields.placeName, fields.placeUrl, fields.placeLat, fields.placeLng,
        built ? "confirmed" : "pending", fields.note, JSON.stringify(built ? built.totals : {}), now, now, clientRequestId),
    ...(built ? built.statements : []),
    ...(menuMeal?.menuId ? [env.DB.prepare("UPDATE my_menus SET use_count = use_count + 1, last_used_at = ? WHERE id = ? AND deleted_at IS NULL").bind(now, menuMeal.menuId)] : []),
    ...stored.map((photo, position) => env.DB.prepare("INSERT INTO meal_photos (id,meal_id,position,r2_key,content_type,bytes,taken_at) VALUES (?,?,?,?,'image/jpeg',?,?)")
      .bind(photo.id, id, position, photo.key, photo.bytes, photo.takenAt)),
  ];
  try {
    await env.DB.batch(statements);
  } catch (error) {
    // 同じ clientRequestId が同時に2つ届くと、一意制約で後の方が失敗する。置いた写真を消して、先の食事を返す
    const duplicate = clientRequestId ? await mealByClientRequest(clientRequestId) : null;
    if (!duplicate) throw error;
    await discardObjects(stored.map((photo) => photo.key));
    return { id: duplicate.id, duplicate };
  }
  return { id };
}

/** R2 のオブジェクトと、その容量の記録を消す */
async function discardObjects(keys: string[]) {
  if (!keys.length) return;
  const now = new Date().toISOString();
  await env.DB.batch(keys.map((key) => env.DB.prepare("UPDATE storage_objects SET deleted_at = ? WHERE object_key = ? AND deleted_at IS NULL").bind(now, key)));
  if (env.FILES) await env.FILES.delete(keys);
}

/** 状態だけを読む(解析が終わったかを、アプリが軽く確かめる)。消した食事は返さない */
export async function mealStatuses(ids: string[]): Promise<{ id: string; status: string; updatedAt: string }[]> {
  const rows = (await env.DB.prepare(`SELECT id, status, updated_at FROM meals WHERE id IN (${ids.map(() => "?").join(",")}) AND deleted_at IS NULL`)
    .bind(...ids).all<{ id: string; status: string; updated_at: string }>()).results ?? [];
  return rows.map((row) => ({ id: row.id, status: row.status, updatedAt: row.updated_at }));
}

const BUMP_FOOD_REVISION = "INSERT INTO meal_food_revision (id, revision) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET revision = revision + 1";

export type PendingMeal = {
  id: string;
  eatenAt: string;
  /** プロンプトに書く、滞在先の時刻(時間帯の名前つき) */
  eatenAtLocal: string;
  mealType: string;
  placeKind: string;
  placeName: string;
  note: string;
  /** 「確かめたいこと」への本人の答え(メモと同じく、写真より優先する事実) */
  answers: QuestionAnswer[];
  photos: { id: string }[];
  /** 同じ店で、前に確定した品目(解析の手がかり。新しい順) */
  pastItems: { name: string; grams: number }[];
};

/** Mac が解析する食事を最大 limit 件取り、解析中にして返す(同じ食事を二重に取らない) */
export async function claimPendingMeals(limit: number): Promise<PendingMeal[]> {
  const now = new Date();
  const stale = new Date(now.getTime() - STALE_CLAIM_MS).toISOString();
  const rows = (await env.DB.prepare(`SELECT id, eaten_at, meal_type, place_kind, place_name, note, analysis_answers FROM meals
    WHERE deleted_at IS NULL AND (status = 'pending' OR (status = 'analyzing' AND claimed_at < ?))
    ORDER BY eaten_at LIMIT ?`).bind(stale, limit).all<Record<string, unknown>>()).results ?? [];
  const claimed: PendingMeal[] = [];
  for (const row of rows) {
    const result = await env.DB.prepare(`UPDATE meals SET status = 'analyzing', claimed_at = ?, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL AND (status = 'pending' OR (status = 'analyzing' AND claimed_at < ?))`)
      .bind(now.toISOString(), now.toISOString(), row.id, stale).run();
    if (!result.meta.changes) continue;
    const photos = (await env.DB.prepare("SELECT id FROM meal_photos WHERE meal_id = ? ORDER BY position").bind(row.id).all<{ id: string }>()).results ?? [];
    const placeName = String(row.place_name ?? "");
    const past = placeName && row.place_kind === "out"
      ? (await env.DB.prepare(`SELECT i.name, i.grams FROM meal_items i JOIN meals m ON m.id = i.meal_id
          WHERE m.place_name = ? AND m.status = 'confirmed' AND m.deleted_at IS NULL AND m.id <> ?
          ORDER BY m.eaten_at DESC, i.position LIMIT 8`).bind(placeName, row.id).all<{ name: string; grams: number }>()).results ?? []
      : [];
    claimed.push({
      id: String(row.id), eatenAt: String(row.eaten_at), eatenAtLocal: mealPromptTime(String(row.eaten_at)), mealType: String(row.meal_type), placeKind: String(row.place_kind),
      placeName, note: String(row.note ?? ""), answers: normalizeAnswers(parseAnswers(row.analysis_answers)) ?? [], photos: photos.map((photo) => ({ id: photo.id })),
      pastItems: past.map((item) => ({ name: item.name, grams: Number(item.grams) })),
    });
  }
  return claimed;
}

/** 保存する per100 の JSON。「不明」の栄養素(extraUnknown)は、キーごと書かない */
function per100Json(item: MealItemInput): string {
  if (!item.extraUnknown) return JSON.stringify(item.per100);
  const copy: Record<string, number> = { ...item.per100 };
  for (const key of EXTRA_NUTRIENT_KEYS) delete copy[key];
  return JSON.stringify(copy);
}

const itemInsert = (mealId: string, position: number, item: MealItemInput, nutrients: Nutrients) =>
  env.DB.prepare(`INSERT INTO meal_items (id,meal_id,position,name,name_th,grams,source,confidence,portion_note,per100,nutrients,ingredients,detail)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(crypto.randomUUID(), mealId, position, item.name, item.nameTh, item.grams, item.source, item.confidence, item.portionNote,
      per100Json(item), JSON.stringify(nutrients), JSON.stringify(item.ingredients), JSON.stringify(item.detail));

function itemStatements(mealId: string, items: MealItemInput[]) {
  const nutrients = items.map((item) => scaleNutrients(item.per100, item.grams));
  return { statements: items.map((item, position) => itemInsert(mealId, position, item, nutrients[position])), totals: sumNutrients(nutrients) };
}

async function existingStatus(id: string): Promise<{ status: string; updatedAt: string } | null> {
  const row = await env.DB.prepare("SELECT status, updated_at FROM meals WHERE id = ? AND deleted_at IS NULL").bind(id).first<{ status: string; updated_at: string }>();
  return row ? { status: row.status, updatedAt: row.updated_at } : null;
}

/** stale: 開いた後に、ほかの画面(Web・アプリ)や解析で変わっていた(baseUpdatedAt を渡したときだけ見る) */
export type SaveResult = "saved" | "not_found" | "conflict" | "stale";

type AnalysisSave =
  | { status: "ready"; items: MealItemInput[]; notes: AnalysisNotes; promptVersion: string; model: string; seconds: number | null; raw: string }
  | { status: "failed"; error: string; promptVersion: string; model: string; seconds: number | null; raw: string };

/** Mac の解析結果を保存する。解析中(か解析待ち)の食事にだけ書く(確定済み・画面で直したものは上書きしない) */
export async function saveAnalysis(id: string, analysis: AnalysisSave): Promise<SaveResult> {
  const status = (await existingStatus(id))?.status;
  if (!status) return "not_found";
  if (status !== "analyzing" && status !== "pending") return "conflict";
  const now = new Date().toISOString();
  const log = env.DB.prepare("INSERT INTO meal_analyses (id,meal_id,status,model,seconds,error,raw,prompt_version,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), id, analysis.status, analysis.model, analysis.seconds, analysis.status === "failed" ? analysis.error : "", analysis.raw, analysis.promptVersion, now);
  if (analysis.status === "failed") {
    await env.DB.batch([
      env.DB.prepare("UPDATE meals SET status = 'failed', error = ?, claimed_at = NULL, updated_at = ? WHERE id = ?").bind(analysis.error, now, id),
      log,
    ]);
    return "saved";
  }
  const { statements, totals } = itemStatements(id, analysis.items);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM meal_items WHERE meal_id = ?").bind(id),
    ...statements,
    env.DB.prepare("UPDATE meals SET status = 'ready', error = '', totals = ?, analysis_notes = ?, claimed_at = NULL, updated_at = ? WHERE id = ?")
      .bind(JSON.stringify(totals), JSON.stringify(analysis.notes), now, id),
    log,
  ]);
  return "saved";
}

type Edit = { items: MealItemInput[]; confirm: boolean; fields: Pick<MealFields, "eatenAt" | "day" | "mealType" | "placeKind" | "placeName" | "placeUrl" | "note"> };

/** 画面で直した品目を保存する(confirm なら確定)。品目の栄養と食事の合計は、ここで掛け算し直す(クライアントの値は信用しない) */
export async function saveEdits(id: string, edit: Edit, baseUpdatedAt?: string): Promise<SaveResult> {
  const current = await existingStatus(id);
  if (!current) return "not_found";
  if (current.status === "pending" || current.status === "analyzing") return "conflict";
  // 読んでから書くまでの間に変わる隙はあるが、使うのは1人なので、品目をまるごと上書きする事故を防げれば足りる
  if (baseUpdatedAt && baseUpdatedAt !== current.updatedAt) return "stale";
  const now = new Date().toISOString();
  const { statements, totals } = itemStatements(id, edit.items);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM meal_items WHERE meal_id = ?").bind(id),
    ...statements,
    env.DB.prepare(`UPDATE meals SET status = ?, error = '', totals = ?, eaten_at = ?, day = ?, meal_type = ?, place_kind = ?, place_name = ?, place_url = ?, note = ?, updated_at = ?
      WHERE id = ?`)
      .bind(edit.confirm ? "confirmed" : "ready", JSON.stringify(totals), edit.fields.eatenAt, edit.fields.day, edit.fields.mealType, edit.fields.placeKind,
        edit.fields.placeName, edit.fields.placeUrl, edit.fields.note, now, id),
  ]);
  return "saved";
}

/** もう一度解析する(解析待ちに戻す。品目は、解析が終わるまで残す)。note を渡すと、メモを書き換えてから解析し直す(メモを反映させたいとき)。
 *  answers を渡すと、「確かめたいこと」への答えを前の答えに足してから解析し直す(同じ質問は新しい答えで置き換える) */
export async function requeueMeal(id: string, note?: string, answers?: QuestionAnswer[]): Promise<boolean> {
  let merged: string | null = null;
  if (answers?.length) {
    const row = await env.DB.prepare("SELECT analysis_answers FROM meals WHERE id = ? AND deleted_at IS NULL").bind(id).first<{ analysis_answers: string }>();
    if (!row) return false;
    merged = JSON.stringify(mergeAnswers(normalizeAnswers(parseAnswers(row.analysis_answers)) ?? [], answers));
  }
  const result = await env.DB.prepare(`UPDATE meals SET status = 'pending', error = '', claimed_at = NULL, note = COALESCE(?, note), analysis_answers = COALESCE(?, analysis_answers), updated_at = ?
    WHERE id = ? AND deleted_at IS NULL AND status IN ('failed','ready','confirmed')`).bind(note ?? null, merged, new Date().toISOString(), id).run();
  return Boolean(result.meta.changes);
}

function parseAnswers(value: unknown): unknown {
  try { return JSON.parse(String(value ?? "[]")); } catch { return null; }
}

export async function deleteMeal(id: string): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await env.DB.prepare("UPDATE meals SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL").bind(now, now, id).run();
  return Boolean(result.meta.changes);
}

/** 写真1枚の R2 のキーと種類(その食事が消されていれば null) */
export async function photoObject(id: string): Promise<{ key: string; contentType: string } | null> {
  const row = await env.DB.prepare(`SELECT p.r2_key, p.content_type FROM meal_photos p JOIN meals m ON m.id = p.meal_id
    WHERE p.id = ? AND m.deleted_at IS NULL`).bind(id).first<{ r2_key: string; content_type: string }>();
  return row ? { key: row.r2_key, contentType: row.content_type } : null;
}

/** 写真を1枚だけ残す(判定用に複数撮ったあと、記録用には1枚で足りるとき)。ほかの写真は、記録と R2 から消す(元には戻せない)。
 *  解析待ち・解析中の食事は、解析に写真が要るので断る。 */
export async function keepOnlyPhoto(mealId: string, photoId: string): Promise<"ok" | "notfound" | "busy"> {
  const meal = await env.DB.prepare("SELECT status FROM meals WHERE id = ? AND deleted_at IS NULL").bind(mealId).first<{ status: string }>();
  if (!meal) return "notfound";
  if (meal.status === "pending" || meal.status === "analyzing") return "busy";
  const photos = (await env.DB.prepare("SELECT id, r2_key FROM meal_photos WHERE meal_id = ? ORDER BY position").bind(mealId).all<{ id: string; r2_key: string }>()).results ?? [];
  if (!photos.some((photo) => photo.id === photoId)) return "notfound";
  const others = photos.filter((photo) => photo.id !== photoId);
  if (!others.length) return "ok";
  const now = new Date().toISOString();
  await env.DB.batch([
    ...others.map((photo) => env.DB.prepare("DELETE FROM meal_photos WHERE id = ? AND meal_id = ?").bind(photo.id, mealId)),
    env.DB.prepare("UPDATE meal_photos SET position = 0 WHERE id = ? AND meal_id = ?").bind(photoId, mealId),
    ...others.map((photo) => env.DB.prepare("UPDATE storage_objects SET deleted_at = ? WHERE object_key = ? AND deleted_at IS NULL").bind(now, photo.r2_key)),
  ]);
  if (env.FILES) await env.FILES.delete(others.map((photo) => photo.r2_key));
  return "ok";
}

/** 写真を足すか、差し替える。新しい写真を置いてから、行を入れ替え、古い写真を消す */
export async function putMealPhoto(mealId: string, bytes: ArrayBuffer, replaceId: string | null): Promise<{ photoId: string } | "notfound" | "busy" | "full"> {
  const meal = await env.DB.prepare("SELECT status, eaten_at FROM meals WHERE id = ? AND deleted_at IS NULL").bind(mealId).first<{ status: string; eaten_at: string }>();
  if (!meal) return "notfound";
  if (meal.status === "pending" || meal.status === "analyzing") return "busy";
  const photos = (await env.DB.prepare("SELECT id, position, r2_key FROM meal_photos WHERE meal_id = ? ORDER BY position").bind(mealId).all<{ id: string; position: number; r2_key: string }>()).results ?? [];
  const old = replaceId ? photos.find((photo) => photo.id === replaceId) : undefined;
  if (replaceId && !old) return "notfound";
  if (!old && photos.length >= MAX_PHOTOS) return "full";
  const photoId = crypto.randomUUID();
  const key = `meals/${String(meal.eaten_at).slice(0, 4)}/${mealId}/${photoId}.jpg`;
  await putPortalObject({ key, body: bytes, category: "meal-photo", contentType: "image/jpeg" });
  const position = old ? old.position : (photos.at(-1)?.position ?? -1) + 1;
  await env.DB.batch([
    ...(old ? [env.DB.prepare("DELETE FROM meal_photos WHERE id = ? AND meal_id = ?").bind(old.id, mealId)] : []),
    env.DB.prepare("INSERT INTO meal_photos (id,meal_id,position,r2_key,content_type,bytes,taken_at) VALUES (?,?,?,?,'image/jpeg',?,NULL)").bind(photoId, mealId, position, key, bytes.byteLength),
    env.DB.prepare("UPDATE meals SET updated_at = ? WHERE id = ?").bind(new Date().toISOString(), mealId),
  ]);
  if (old) await discardObjects([old.r2_key]);
  return { photoId };
}

export async function removeMealPhoto(mealId: string, photoId: string): Promise<"ok" | "notfound" | "busy"> {
  const meal = await env.DB.prepare("SELECT status FROM meals WHERE id = ? AND deleted_at IS NULL").bind(mealId).first<{ status: string }>();
  if (!meal) return "notfound";
  if (meal.status === "pending" || meal.status === "analyzing") return "busy";
  const photo = await env.DB.prepare("SELECT r2_key FROM meal_photos WHERE id = ? AND meal_id = ?").bind(photoId, mealId).first<{ r2_key: string }>();
  if (!photo) return "notfound";
  await env.DB.batch([
    env.DB.prepare("DELETE FROM meal_photos WHERE id = ? AND meal_id = ?").bind(photoId, mealId),
    env.DB.prepare("UPDATE meals SET updated_at = ? WHERE id = ?").bind(new Date().toISOString(), mealId),
  ]);
  await discardObjects([photo.r2_key]);
  return "ok";
}

/** 品目の代表の画像を差し替える(前の画像は消す) */
export async function putItemImage(name: string, bytes: ArrayBuffer): Promise<string> {
  const id = crypto.randomUUID();
  const key = `meals/item-images/${id}.jpg`;
  await putPortalObject({ key, body: bytes, category: "meal-photo", contentType: "image/jpeg" });
  const old = await env.DB.prepare("SELECT r2_key FROM meal_item_images WHERE name = ?").bind(name).first<{ r2_key: string }>();
  await env.DB.prepare(`INSERT INTO meal_item_images (name,id,r2_key,bytes,updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(name) DO UPDATE SET id=excluded.id, r2_key=excluded.r2_key, bytes=excluded.bytes, updated_at=excluded.updated_at`)
    .bind(name, id, key, bytes.byteLength, new Date().toISOString()).run();
  if (old) await discardObjects([old.r2_key]);
  return id;
}

export async function itemImageKey(id: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT r2_key FROM meal_item_images WHERE id = ?").bind(id).first<{ r2_key: string }>();
  return row?.r2_key ?? null;
}

/** 編集の前に、いまの食事の値(時刻・食事の種類・場所・メモ)を読む。部分的な更新を、いまの値に重ねるため */
export async function currentMealFields(id: string): Promise<{ eatenAt: string; mealType: string; placeKind: string; placeName: string; placeUrl: string; note: string } | null> {
  const row = await env.DB.prepare("SELECT eaten_at, meal_type, place_kind, place_name, place_url, note FROM meals WHERE id = ? AND deleted_at IS NULL")
    .bind(id).first<Record<string, unknown>>();
  return row
    ? { eatenAt: String(row.eaten_at), mealType: String(row.meal_type), placeKind: String(row.place_kind), placeName: String(row.place_name ?? ""), placeUrl: String(row.place_url ?? ""), note: String(row.note ?? "") }
    : null;
}

const FOOD_COLUMNS = NUTRIENT_KEYS;

/** 成分表の取り込み(何度送り直してもよい。同じ食品番号は上書き) */
export async function importFoods(foods: FoodInput[]): Promise<number> {
  const columns = ["food_code", "name", ...FOOD_COLUMNS];
  const sql = `INSERT OR REPLACE INTO food_composition (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
  await env.DB.batch([
    ...foods.map((food) => env.DB.prepare(sql).bind(food.foodCode, food.name, ...FOOD_COLUMNS.map((key) => food.values[key]))),
    env.DB.prepare(BUMP_FOOD_REVISION),
  ]);
  return foods.length;
}

/* ───────── マイメニュー・自分の食品 ───────── */

/** 食品番号から、成分表(自分の食品を含む)の名前と100gあたりの値を引く */
export async function foodsByCodes(codes: string[]): Promise<Map<string, Nutrients>> {
  const result = new Map<string, Nutrients>();
  const unique = [...new Set(codes)];
  for (let start = 0; start < unique.length; start += 80) {
    const chunk = unique.slice(start, start + 80);
    const rows = (await env.DB.prepare(`SELECT * FROM food_composition WHERE food_code IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all<Record<string, unknown>>()).results ?? [];
    for (const row of rows) {
      const per100 = readNutrients(row);
      if (per100) result.set(String(row.food_code), per100);
    }
  }
  return result;
}

/** メニューの食材(食品番号とグラム)から、記録する品目を作る(栄養は成分表の値。無い食品番号があれば、その番号を返す) */
export async function menuMealItems(items: MenuItemInput[]): Promise<{ ok: true; items: MealItemInput[] } | { ok: false; error: string }> {
  const foods = await foodsByCodes(items.map((item) => item.foodCode));
  const missing = [...new Set(items.filter((item) => !foods.has(item.foodCode)).map((item) => item.foodCode))];
  if (missing.length) return { ok: false, error: `成分表に無い食品です: ${missing.join("、")}` };
  return {
    ok: true,
    items: items.map((item) => ({
      name: item.label,
      nameTh: "",
      grams: item.grams,
      source: "my_food" as const,
      confidence: null,
      portionNote: "",
      per100: foods.get(item.foodCode)!,
      ingredients: [{ label: item.label, grams: item.grams, foodCode: item.foodCode }],
      detail: EMPTY_DETAIL,
    })),
  };
}

export async function saveMenu(id: string | null, menu: MenuInput): Promise<string | null> {
  const now = new Date().toISOString();
  if (!id) {
    const newId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO my_menus (id,name,meal_type,items,created_at,updated_at) VALUES (?,?,?,?,?,?)")
      .bind(newId, menu.name, menu.mealType, JSON.stringify(menu.items), now, now).run();
    return newId;
  }
  const result = await env.DB.prepare("UPDATE my_menus SET name = ?, meal_type = ?, items = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL")
    .bind(menu.name, menu.mealType, JSON.stringify(menu.items), now, id).run();
  return result.meta.changes ? id : null;
}

export async function deleteMenu(id: string): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await env.DB.prepare("UPDATE my_menus SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL").bind(now, now, id).run();
  return Boolean(result.meta.changes);
}

const FOOD_KEYS = NUTRIENT_KEYS;

/** 自分の食品を足す(成分表の食品番号と区別するため、番号は C で始める)。番号を返す */
export async function createCustomFood(food: CustomFoodInput): Promise<string> {
  const code = `C${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
  const columns = ["food_code", "name", ...FOOD_KEYS, "source", "note"];
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO food_composition (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
      .bind(code, food.name, ...FOOD_KEYS.map((key) => food.per100[key]), "custom", food.note),
    env.DB.prepare(BUMP_FOOD_REVISION),
  ]);
  return code;
}

/** 自分の食品を直す(成分表の食品は直せない)。直したら true */
export async function updateCustomFood(code: string, food: CustomFoodInput): Promise<boolean> {
  const sets = ["name = ?", ...FOOD_KEYS.map((key) => `${key} = ?`), "note = ?"];
  const result = await env.DB.prepare(`UPDATE food_composition SET ${sets.join(", ")} WHERE food_code = ? AND source = 'custom'`)
    .bind(food.name, ...FOOD_KEYS.map((key) => food.per100[key]), food.note, code).run();
  if (result.meta.changes) await env.DB.prepare(BUMP_FOOD_REVISION).run();
  return Boolean(result.meta.changes);
}

/** メニューの食材の食品番号が、成分表(自分の食品を含む)にあるか確かめる。無ければエラーの文を返す */
export async function missingFoodsError(codes: string[]): Promise<string | null> {
  const found = await foodsByCodes(codes);
  const missing = [...new Set(codes.filter((code) => !found.has(code)))];
  return missing.length ? `成分表に無い食品です: ${missing.join("、")}` : null;
}

/* ───────── 履歴・検索から記録、複製 ───────── */

function parseIngredientList(raw: unknown): MealItemInput["ingredients"] {
  try {
    const parsed = JSON.parse(String(raw ?? "[]"));
    return Array.isArray(parsed) ? parsed.map((entry) => ({ label: String(entry.label ?? ""), grams: Number(entry.grams) || 0, foodCode: typeof entry.foodCode === "string" ? entry.foodCode : null })) : [];
  } catch {
    return [];
  }
}

/** 履歴・検索から選んだ品目から、記録する品目を作る。栄養値は、成分表か過去の品目から読み直す(画面の値は受け取らない) */
export async function pickedMealItems(picked: PickedInput[]): Promise<{ ok: true; items: MealItemInput[] } | { ok: false; error: string }> {
  const foods = picked.filter((entry): entry is Extract<PickedInput, { kind: "food" }> => entry.kind === "food");
  const pastIds = [...new Set(picked.flatMap((entry) => (entry.kind === "past" ? [entry.itemId] : [])))];
  const foodValues = await foodsByCodes(foods.map((entry) => entry.foodCode));
  const missing = [...new Set(foods.filter((entry) => !foodValues.has(entry.foodCode)).map((entry) => entry.foodCode))];
  if (missing.length) return { ok: false, error: `成分表に無い食品です: ${missing.join("、")}` };
  const past = new Map<string, Record<string, unknown>>();
  if (pastIds.length) {
    const rows = (await env.DB.prepare(`SELECT i.id, i.name, i.name_th, i.source, i.per100, i.ingredients FROM meal_items i JOIN meals m ON m.id = i.meal_id
      WHERE i.id IN (${pastIds.map(() => "?").join(",")}) AND m.deleted_at IS NULL`).bind(...pastIds).all<Record<string, unknown>>()).results ?? [];
    for (const row of rows) past.set(String(row.id), row);
  }
  const items: MealItemInput[] = [];
  for (const entry of picked) {
    if (entry.kind === "food") {
      items.push({
        name: entry.label, nameTh: "", grams: entry.grams, source: "my_food", confidence: null, portionNote: "",
        per100: foodValues.get(entry.foodCode)!, ingredients: [{ label: entry.label, grams: entry.grams, foodCode: entry.foodCode }], detail: EMPTY_DETAIL,
      });
      continue;
    }
    const row = past.get(entry.itemId);
    const per100 = row ? readNutrients(row.per100) : null;
    if (!row || !per100) return { ok: false, error: "選んだ過去の品目が見つかりません(消された可能性があります)。" };
    const ratio = entry.grams;
    const source = String(row.source);
    items.push({
      name: String(row.name), nameTh: String(row.name_th ?? ""), grams: ratio, source: (["label", "official", "my_food", "estimate", "manual"].includes(source) ? source : "my_food") as MealItemInput["source"],
      confidence: null, portionNote: "", per100, ingredients: parseIngredientList(row.ingredients), detail: EMPTY_DETAIL,
    });
  }
  return { ok: true, items };
}

/** 確定済みの食事を、別の時刻・食事の種類で複製する(品目・場所は写す。写真・メモ・解析の記録は写さない)。複製の id。元が無い・確定前なら理由 */
export async function copyMeal(id: string, fields: Pick<MealFields, "eatenAt" | "day" | "mealType">): Promise<{ ok: true; id: string } | { ok: false; reason: "notfound" | "unconfirmed" }> {
  const meal = await env.DB.prepare("SELECT status, place_kind, place_name, place_url, place_lat, place_lng, totals FROM meals WHERE id = ? AND deleted_at IS NULL")
    .bind(id).first<Record<string, unknown>>();
  if (!meal) return { ok: false, reason: "notfound" };
  if (meal.status !== "confirmed") return { ok: false, reason: "unconfirmed" };
  const items = (await env.DB.prepare("SELECT name,name_th,grams,source,confidence,portion_note,per100,nutrients,ingredients,detail FROM meal_items WHERE meal_id = ? ORDER BY position")
    .bind(id).all<Record<string, unknown>>()).results ?? [];
  const newId = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO meals (id,eaten_at,day,meal_type,place_kind,place_name,place_url,place_lat,place_lng,status,error,note,totals,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,'confirmed','','',?,?,?)`)
      .bind(newId, fields.eatenAt, fields.day, fields.mealType, meal.place_kind, meal.place_name, meal.place_url, meal.place_lat, meal.place_lng, meal.totals, now, now),
    ...items.map((item, position) => env.DB.prepare(`INSERT INTO meal_items (id,meal_id,position,name,name_th,grams,source,confidence,portion_note,per100,nutrients,ingredients,detail)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(crypto.randomUUID(), newId, position, item.name, item.name_th, item.grams, item.source, item.confidence, item.portion_note, item.per100, item.nutrients, item.ingredients, item.detail)),
  ]);
  return { ok: true, id: newId };
}

/* ───────── 目標・体重 ───────── */

export async function saveTarget(row: { effectiveFrom: string; mode: string; profile: unknown; kcal: number; pfc: unknown; overrides: unknown }): Promise<void> {
  await env.DB.prepare(`INSERT INTO meal_targets (id,effective_from,mode,profile,kcal,pfc,overrides,created_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(effective_from) DO UPDATE SET mode = excluded.mode, profile = excluded.profile, kcal = excluded.kcal, pfc = excluded.pfc, overrides = excluded.overrides`)
    .bind(crypto.randomUUID(), row.effectiveFrom, row.mode, JSON.stringify(row.profile), row.kcal, JSON.stringify(row.pfc), JSON.stringify(row.overrides), new Date().toISOString()).run();
}

export async function saveBodyLog(day: string, weightKg: number, bodyFatPct: number | null): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO body_logs (day,weight_kg,body_fat_pct,created_at,updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(day) DO UPDATE SET weight_kg = excluded.weight_kg, body_fat_pct = excluded.body_fat_pct, updated_at = excluded.updated_at`)
    .bind(day, weightKg, bodyFatPct, now, now).run();
}

export async function deleteBodyLog(day: string): Promise<boolean> {
  return Boolean((await env.DB.prepare("DELETE FROM body_logs WHERE day = ?").bind(day).run()).meta.changes);
}
