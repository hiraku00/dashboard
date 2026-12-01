/** 食事記録の読み取り(D1呼び出しを伴う層)。/meals の Server Component と、GET /api/meals が呼ぶ。書き込みは app/lib/meal-store.ts。
 *  1回の env.DB.batch で、その日の食事・確認が要る食事を読み、さらに1回の batch で、それぞれの写真・品目をまとめて読む。 */
import { env } from "cloudflare:workers";
import { ensureSchema } from "@/db";
import { mealFromRows, type MealRow, type MealView, type MealsModel } from "@/app/lib/meal-model";
import { readNutrients, type Nutrients } from "@/app/lib/meal-nutrients";
import { MAX_LIKE_TERM_BYTES, truncateUtf8Bytes } from "@/app/lib/sql-text";

const INBOX_LIMIT = 20;
const RECENT_PLACES_LIMIT = 20;
const MEAL_COLUMNS = "id, eaten_at, day, meal_type, place_kind, place_name, place_url, status, error, note, analysis_notes";

async function assemble(rows: MealRow[]): Promise<MealView[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => String(row.id));
  const marks = ids.map(() => "?").join(",");
  const [photos, items] = await env.DB.batch([
    env.DB.prepare(`SELECT id, meal_id FROM meal_photos WHERE meal_id IN (${marks}) ORDER BY position`).bind(...ids),
    env.DB.prepare(`SELECT id, meal_id, name, name_th, grams, source, confidence, portion_note, per100, ingredients, detail FROM meal_items WHERE meal_id IN (${marks}) ORDER BY position`).bind(...ids),
  ]);
  const photosBy = new Map<string, string[]>();
  for (const photo of (photos.results ?? []) as MealRow[]) photosBy.set(String(photo.meal_id), [...(photosBy.get(String(photo.meal_id)) ?? []), String(photo.id)]);
  const itemsBy = new Map<string, MealRow[]>();
  for (const item of (items.results ?? []) as MealRow[]) itemsBy.set(String(item.meal_id), [...(itemsBy.get(String(item.meal_id)) ?? []), item]);
  return rows.map((row) => mealFromRows(row, photosBy.get(String(row.id)) ?? [], itemsBy.get(String(row.id)) ?? []));
}

export async function mealsModel(day: string, today: string): Promise<MealsModel> {
  await ensureSchema({ seed: false });
  const [dayRows, inboxRows, placeRows] = await env.DB.batch([
    env.DB.prepare(`SELECT ${MEAL_COLUMNS} FROM meals WHERE day = ? AND deleted_at IS NULL ORDER BY eaten_at`).bind(day),
    env.DB.prepare(`SELECT ${MEAL_COLUMNS} FROM meals WHERE status <> 'confirmed' AND deleted_at IS NULL ORDER BY eaten_at DESC LIMIT ?`).bind(INBOX_LIMIT),
    // 店ごとに1行。地図リンクは、その店で最後に貼ったもの
    env.DB.prepare(`SELECT m.place_name,
        (SELECT r.place_url FROM meals r WHERE r.place_name = m.place_name AND r.place_url <> '' AND r.deleted_at IS NULL ORDER BY r.eaten_at DESC LIMIT 1) AS place_url
      FROM meals m WHERE m.place_kind = 'out' AND m.place_name <> '' AND m.deleted_at IS NULL
      GROUP BY m.place_name ORDER BY MAX(m.eaten_at) DESC LIMIT ?`).bind(RECENT_PLACES_LIMIT),
  ]);
  const dayList = (dayRows.results ?? []) as MealRow[];
  const inboxList = (inboxRows.results ?? []) as MealRow[];
  // その日の食事と確認待ちが重なる分は、1回だけ読む
  const seen = new Set(dayList.map((row) => String(row.id)));
  const views = await assemble([...dayList, ...inboxList.filter((row) => !seen.has(String(row.id)))]);
  const byId = new Map(views.map((view) => [view.id, view]));
  return {
    today,
    day,
    recentPlaces: ((placeRows.results ?? []) as MealRow[]).map((row) => ({ name: String(row.place_name), url: String(row.place_url ?? "") })),
    meals: dayList.map((row) => byId.get(String(row.id))!),
    inbox: inboxList.map((row) => byId.get(String(row.id))!),
  };
}

export type FoodHit = { foodCode: string; name: string; per100: Nutrients | null };

/** 成分表の食品を名前で探す(品目を足すときの候補) */
export async function searchFoods(term: string): Promise<FoodHit[]> {
  await ensureSchema({ seed: false });
  const pattern = `%${truncateUtf8Bytes(term, MAX_LIKE_TERM_BYTES).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = (await env.DB.prepare("SELECT * FROM food_composition WHERE name LIKE ? ESCAPE '\\' ORDER BY length(name), food_code LIMIT 20").bind(pattern).all<MealRow>()).results ?? [];
  return rows.map((row) => ({ foodCode: String(row.food_code), name: String(row.name), per100: readNutrients(row) }));
}
