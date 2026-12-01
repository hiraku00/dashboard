/** 食事記録の D1・R2 への書き込み。入力の検証は meal-input.ts の純関数に任せ、ここは保存だけを受け持つ。
 *  読み取りは app/lib/queries/meal.ts。 */

import { env } from "cloudflare:workers";
import { putPortalObject } from "./r2-storage.ts";
import { EMPTY_DETAIL, type AnalysisNotes, type CustomFoodInput, type DishInput, type FoodInput, type MealFields, type MealItemInput, type MenuInput, type MenuItemInput } from "./meal-input.ts";
import { readNutrients, scaleNutrients, sumNutrients, type Nutrients } from "./meal-nutrients.ts";

/** 解析中のまま、これより長く戻ってこない食事は、Mac が落ちたとみなして解析待ちに戻す */
const STALE_CLAIM_MS = 30 * 60_000;

type PhotoUpload = { bytes: ArrayBuffer; takenAt: string | null };

/** マイメニューからの記録: 食材ごとの品目(成分表の値から計算済み)。解析を通さず、確定で保存する */
export type MenuMeal = { items: MealItemInput[]; menuId: string | null };

export async function createMeal(fields: MealFields, photos: PhotoUpload[], menuMeal?: MenuMeal): Promise<{ id: string }> {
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
    env.DB.prepare(`INSERT INTO meals (id,eaten_at,day,meal_type,place_kind,place_name,place_url,place_lat,place_lng,status,error,note,totals,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,'',?,?,?,?)`)
      .bind(id, fields.eatenAt, fields.day, fields.mealType, fields.placeKind, fields.placeName, fields.placeUrl, fields.placeLat, fields.placeLng,
        built ? "confirmed" : "pending", fields.note, JSON.stringify(built ? built.totals : {}), now, now),
    ...(built ? built.statements : []),
    ...(menuMeal?.menuId ? [env.DB.prepare("UPDATE my_menus SET use_count = use_count + 1, last_used_at = ? WHERE id = ? AND deleted_at IS NULL").bind(now, menuMeal.menuId)] : []),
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
      // 料理(作り方の違いをまとめたもの)から来た食材は、料理名を dishRef、作り方を observations に残す
      detail: { ...EMPTY_DETAIL, dishRef: item.group ?? "", observations: item.variant ?? "" },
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

const FOOD_KEYS = ["kcal", "protein", "fat", "carbs", "sugar", "fiber", "salt", "vit_a", "vit_b1", "vit_b2", "vit_b6", "vit_b12", "vit_c", "vit_d", "vit_e", "potassium", "calcium", "magnesium", "iron"] as const;

/** 自分の食品を足す(成分表の食品番号と区別するため、番号は C で始める)。番号を返す */
export async function createCustomFood(food: CustomFoodInput): Promise<string> {
  const code = `C${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
  const columns = ["food_code", "name", ...FOOD_KEYS, "source", "note"];
  await env.DB.prepare(`INSERT INTO food_composition (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
    .bind(code, food.name, ...FOOD_KEYS.map((key) => food.per100[key]), "custom", food.note).run();
  return code;
}

/** 自分の食品を直す(成分表の食品は直せない)。直したら true */
export async function updateCustomFood(code: string, food: CustomFoodInput): Promise<boolean> {
  const sets = ["name = ?", ...FOOD_KEYS.map((key) => `${key} = ?`), "note = ?"];
  const result = await env.DB.prepare(`UPDATE food_composition SET ${sets.join(", ")} WHERE food_code = ? AND source = 'custom'`)
    .bind(food.name, ...FOOD_KEYS.map((key) => food.per100[key]), food.note, code).run();
  return Boolean(result.meta.changes);
}

/* ───────── 料理(作り方の違いをまとめたもの) ───────── */

export async function saveDish(id: string | null, dish: DishInput): Promise<string | null> {
  const now = new Date().toISOString();
  if (!id) {
    const newId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO my_dishes (id,name,variants,created_at,updated_at) VALUES (?,?,?,?,?)").bind(newId, dish.name, JSON.stringify(dish.variants), now, now).run();
    return newId;
  }
  const result = await env.DB.prepare("UPDATE my_dishes SET name = ?, variants = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL").bind(dish.name, JSON.stringify(dish.variants), now, id).run();
  return result.meta.changes ? id : null;
}

export async function deleteDish(id: string): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await env.DB.prepare("UPDATE my_dishes SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL").bind(now, now, id).run();
  return Boolean(result.meta.changes);
}

/** メニュー・料理の食材の食品番号が、成分表(自分の食品を含む)にあるか確かめる。無ければエラーの文を返す */
export async function missingFoodsError(codes: string[]): Promise<string | null> {
  const found = await foodsByCodes(codes);
  const missing = [...new Set(codes.filter((code) => !found.has(code)))];
  return missing.length ? `成分表に無い食品です: ${missing.join("、")}` : null;
}

/** メニューが参照する料理(と、その作り方)が実在するか確かめる。無ければエラーの文を返す */
export async function missingDishError(parts: MenuInput["items"]): Promise<string | null> {
  const refs = parts.filter((part): part is { kind: "dish"; dishId: string; variantId: string } => part.kind === "dish");
  if (!refs.length) return null;
  const rows = (await env.DB.prepare(`SELECT id, variants FROM my_dishes WHERE deleted_at IS NULL AND id IN (${refs.map(() => "?").join(",")})`).bind(...refs.map((ref) => ref.dishId)).all<{ id: string; variants: string }>()).results ?? [];
  const byId = new Map(rows.map((row) => [row.id, row.variants]));
  for (const ref of refs) {
    const variants = byId.get(ref.dishId);
    if (variants === undefined) return "メニューに入れた料理が見つかりません。";
    if (ref.variantId) {
      try {
        if (!(JSON.parse(variants) as { id: string }[]).some((variant) => variant.id === ref.variantId)) return "料理の作り方が見つかりません。";
      } catch {
        return "料理の作り方が読めません。";
      }
    }
  }
  return null;
}
