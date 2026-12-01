/** 食事記録の D1・R2 への書き込み。入力の検証は meal-input.ts の純関数に任せ、ここは保存だけを受け持つ。
 *  読み取りは app/lib/queries/meal.ts。 */

import { env } from "cloudflare:workers";
import { putPortalObject } from "./r2-storage.ts";
import { sumNutrients, scaleNutrients, type Nutrients } from "./meal-nutrients.ts";
import type { AnalysisNotes, FoodInput, MealFields, MealItemInput } from "./meal-input.ts";

/** 解析中のまま、これより長く戻ってこない食事は、Mac が落ちたとみなして解析待ちに戻す */
const STALE_CLAIM_MS = 30 * 60_000;

type PhotoUpload = { bytes: ArrayBuffer; takenAt: string | null };

export async function createMeal(fields: MealFields, photos: PhotoUpload[]): Promise<{ id: string }> {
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
  const statements = [
    env.DB.prepare(`INSERT INTO meals (id,eaten_at,day,meal_type,place_kind,place_name,place_url,place_lat,place_lng,status,error,note,totals,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?, 'pending','',?,'{}',?,?)`)
      .bind(id, fields.eatenAt, fields.day, fields.mealType, fields.placeKind, fields.placeName, fields.placeUrl, fields.placeLat, fields.placeLng, fields.note, now, now),
    ...stored.map((photo, position) => env.DB.prepare("INSERT INTO meal_photos (id,meal_id,position,r2_key,content_type,bytes,taken_at) VALUES (?,?,?,?,'image/jpeg',?,?)")
      .bind(photo.id, id, position, photo.key, photo.bytes, photo.takenAt)),
  ];
  await env.DB.batch(statements);
  return { id };
}

export type PendingMeal = {
  id: string;
  eatenAt: string;
  mealType: string;
  placeKind: string;
  placeName: string;
  note: string;
  photos: { id: string }[];
  /** 同じ店で、前に確定した品目(解析の手がかり。新しい順) */
  pastItems: { name: string; grams: number }[];
};

/** Mac が解析する食事を最大 limit 件取り、解析中にして返す(同じ食事を二重に取らない) */
export async function claimPendingMeals(limit: number): Promise<PendingMeal[]> {
  const now = new Date();
  const stale = new Date(now.getTime() - STALE_CLAIM_MS).toISOString();
  const rows = (await env.DB.prepare(`SELECT id, eaten_at, meal_type, place_kind, place_name, note FROM meals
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
      id: String(row.id), eatenAt: String(row.eaten_at), mealType: String(row.meal_type), placeKind: String(row.place_kind),
      placeName, note: String(row.note ?? ""), photos: photos.map((photo) => ({ id: photo.id })),
      pastItems: past.map((item) => ({ name: item.name, grams: Number(item.grams) })),
    });
  }
  return claimed;
}

const itemInsert = (mealId: string, position: number, item: MealItemInput, nutrients: Nutrients) =>
  env.DB.prepare(`INSERT INTO meal_items (id,meal_id,position,name,name_th,grams,source,confidence,portion_note,per100,nutrients,ingredients,detail)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(crypto.randomUUID(), mealId, position, item.name, item.nameTh, item.grams, item.source, item.confidence, item.portionNote,
      JSON.stringify(item.per100), JSON.stringify(nutrients), JSON.stringify(item.ingredients), JSON.stringify(item.detail));

function itemStatements(mealId: string, items: MealItemInput[]) {
  const nutrients = items.map((item) => scaleNutrients(item.per100, item.grams));
  return { statements: items.map((item, position) => itemInsert(mealId, position, item, nutrients[position])), totals: sumNutrients(nutrients) };
}

async function existingStatus(id: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT status FROM meals WHERE id = ? AND deleted_at IS NULL").bind(id).first<{ status: string }>();
  return row?.status ?? null;
}

export type SaveResult = "saved" | "not_found" | "conflict";

type AnalysisSave =
  | { status: "ready"; items: MealItemInput[]; notes: AnalysisNotes; promptVersion: string; model: string; seconds: number | null; raw: string }
  | { status: "failed"; error: string; promptVersion: string; model: string; seconds: number | null; raw: string };

/** Mac の解析結果を保存する。解析中(か解析待ち)の食事にだけ書く(確定済み・画面で直したものは上書きしない) */
export async function saveAnalysis(id: string, analysis: AnalysisSave): Promise<SaveResult> {
  const status = await existingStatus(id);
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
export async function saveEdits(id: string, edit: Edit): Promise<SaveResult> {
  const status = await existingStatus(id);
  if (!status) return "not_found";
  if (status === "pending" || status === "analyzing") return "conflict";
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

/** もう一度解析する(解析待ちに戻す。品目は、解析が終わるまで残す)。note を渡すと、メモを書き換えてから解析し直す(メモを反映させたいとき) */
export async function requeueMeal(id: string, note?: string): Promise<boolean> {
  const result = await env.DB.prepare(`UPDATE meals SET status = 'pending', error = '', claimed_at = NULL, note = COALESCE(?, note), updated_at = ?
    WHERE id = ? AND deleted_at IS NULL AND status IN ('failed','ready','confirmed')`).bind(note ?? null, new Date().toISOString(), id).run();
  return Boolean(result.meta.changes);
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

/** 編集の前に、いまの食事の値(時刻・食事の種類・場所・メモ)を読む。部分的な更新を、いまの値に重ねるため */
export async function currentMealFields(id: string): Promise<{ eatenAt: string; mealType: string; placeKind: string; placeName: string; placeUrl: string; note: string } | null> {
  const row = await env.DB.prepare("SELECT eaten_at, meal_type, place_kind, place_name, place_url, note FROM meals WHERE id = ? AND deleted_at IS NULL")
    .bind(id).first<Record<string, unknown>>();
  return row
    ? { eatenAt: String(row.eaten_at), mealType: String(row.meal_type), placeKind: String(row.place_kind), placeName: String(row.place_name ?? ""), placeUrl: String(row.place_url ?? ""), note: String(row.note ?? "") }
    : null;
}

const FOOD_COLUMNS = ["kcal", "protein", "fat", "carbs", "sugar", "fiber", "salt", "vit_a", "vit_b1", "vit_b2", "vit_b6", "vit_b12", "vit_c", "vit_d", "vit_e", "potassium", "calcium", "magnesium", "iron"] as const;

/** 成分表の取り込み(何度送り直してもよい。同じ食品番号は上書き) */
export async function importFoods(foods: FoodInput[]): Promise<number> {
  const columns = ["food_code", "name", ...FOOD_COLUMNS];
  const sql = `INSERT OR REPLACE INTO food_composition (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
  await env.DB.batch(foods.map((food) => env.DB.prepare(sql).bind(food.foodCode, food.name, ...FOOD_COLUMNS.map((key) => food.values[key]))));
  return foods.length;
}
