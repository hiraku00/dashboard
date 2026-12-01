/** 食事記録の読み取り(D1呼び出しを伴う層)。/meals の Server Component と、GET /api/meals が呼ぶ。書き込みは app/lib/meal-store.ts。
 *  1回の env.DB.batch で、その日の食事・確認が要る食事を読み、さらに1回の batch で、それぞれの写真・品目をまとめて読む。 */
import { env } from "cloudflare:workers";
import { ensureSchema } from "@/db";
import { mealFromRows, type CustomFoodView, type DishView, type MealRow, type MealView, type MealsModel, type MenuItemView, type MenuPartView, type MenuView } from "@/app/lib/meal-model";
import { emptyNutrients, readNutrients, type Nutrients } from "@/app/lib/meal-nutrients";
import { MAX_LIKE_TERM_BYTES, truncateUtf8Bytes } from "@/app/lib/sql-text";

const INBOX_LIMIT = 20;
const RECENT_PLACES_LIMIT = 20;
const MENU_LIMIT = 30;
const CUSTOM_FOOD_LIMIT = 100;
const DISH_LIMIT = 50;
const NUTRIENT_COLUMNS = "kcal, protein, fat, carbs, sugar, fiber, salt, vit_a, vit_b1, vit_b2, vit_b6, vit_b12, vit_c, vit_d, vit_e, potassium, calcium, magnesium, iron";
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
  const [dayRows, inboxRows, placeRows, menuRows, customRows, dishRows] = await env.DB.batch([
    env.DB.prepare(`SELECT ${MEAL_COLUMNS} FROM meals WHERE day = ? AND deleted_at IS NULL ORDER BY eaten_at`).bind(day),
    env.DB.prepare(`SELECT ${MEAL_COLUMNS} FROM meals WHERE status <> 'confirmed' AND deleted_at IS NULL ORDER BY eaten_at DESC LIMIT ?`).bind(INBOX_LIMIT),
    // 店ごとに1行。地図リンクは、その店で最後に貼ったもの
    env.DB.prepare(`SELECT m.place_name,
        (SELECT r.place_url FROM meals r WHERE r.place_name = m.place_name AND r.place_url <> '' AND r.deleted_at IS NULL ORDER BY r.eaten_at DESC LIMIT 1) AS place_url
      FROM meals m WHERE m.place_kind = 'out' AND m.place_name <> '' AND m.deleted_at IS NULL
      GROUP BY m.place_name ORDER BY MAX(m.eaten_at) DESC LIMIT ?`).bind(RECENT_PLACES_LIMIT),
    env.DB.prepare(`SELECT id, name, meal_type, items, use_count FROM my_menus WHERE deleted_at IS NULL ORDER BY use_count DESC, updated_at DESC LIMIT ${MENU_LIMIT}`),
    env.DB.prepare(`SELECT food_code, name, note, ${NUTRIENT_COLUMNS} FROM food_composition WHERE source = 'custom' ORDER BY name LIMIT ${CUSTOM_FOOD_LIMIT}`),
    env.DB.prepare(`SELECT id, name, variants FROM my_dishes WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT ${DISH_LIMIT}`),
  ]);
  const catalog = await catalogViews((menuRows.results ?? []) as MealRow[], (dishRows.results ?? []) as MealRow[]);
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
    menus: catalog.menus,
    dishes: catalog.dishes,
    customFoods: ((customRows.results ?? []) as MealRow[]).map((row): CustomFoodView => ({ foodCode: String(row.food_code), name: String(row.name), note: String(row.note ?? ""), per100: readNutrients(row) ?? emptyNutrients() })),
    meals: dayList.map((row) => byId.get(String(row.id))!),
    inbox: inboxList.map((row) => byId.get(String(row.id))!),
  };
}

type RawItem = { foodCode: string; label: string; grams: number; unit?: { name: string; grams: number } };

function rawItem(item: unknown): RawItem | null {
  const record = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
  if (!record || typeof record.foodCode !== "string") return null;
  const unitGrams = Number(record.unitGrams);
  const unit = typeof record.unitName === "string" && record.unitName && unitGrams > 0 ? { unit: { name: record.unitName, grams: unitGrams } } : {};
  return { foodCode: record.foodCode, label: String(record.label ?? ""), grams: Number(record.grams) || 0, ...unit };
}

function parseJson(raw: unknown): unknown {
  try {
    return JSON.parse(String(raw ?? "[]"));
  } catch {
    return [];
  }
}

/** マイメニューと料理の食材に、成分表(自分の食品を含む)の100gあたりの値を付ける。成分表から消えた食品は、画面に出さない */
async function catalogViews(menuRows: MealRow[], dishRows: MealRow[]): Promise<{ menus: MenuView[]; dishes: DishView[] }> {
  const menusRaw = menuRows.map((row) => {
    const list = parseJson(row.items);
    const parts: ({ kind: "food"; item: RawItem } | { kind: "dish"; dishId: string; variantId: string })[] = [];
    for (const entry of Array.isArray(list) ? list : []) {
      const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      if (record.kind === "dish" && typeof record.dishId === "string") parts.push({ kind: "dish", dishId: record.dishId, variantId: typeof record.variantId === "string" ? record.variantId : "" });
      else {
        const item = rawItem(entry);
        if (item) parts.push({ kind: "food", item });
      }
    }
    return { row, parts };
  });
  const dishesRaw = dishRows.map((row) => {
    const list = parseJson(row.variants);
    const variants = (Array.isArray(list) ? list : []).flatMap((entry) => {
      const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      if (typeof record.id !== "string") return [];
      const items = (Array.isArray(record.items) ? record.items : []).flatMap((item) => rawItem(item) ?? []);
      return [{ id: record.id, name: String(record.name ?? ""), items }];
    });
    return { row, variants };
  });
  const codes = [...new Set([
    ...menusRaw.flatMap(({ parts }) => parts.flatMap((part) => (part.kind === "food" ? [part.item.foodCode] : []))),
    ...dishesRaw.flatMap(({ variants }) => variants.flatMap((variant) => variant.items.map((item) => item.foodCode))),
  ])];
  const per100 = new Map<string, Nutrients>();
  for (let start = 0; start < codes.length; start += 80) {
    const chunk = codes.slice(start, start + 80);
    const found = (await env.DB.prepare(`SELECT food_code, ${NUTRIENT_COLUMNS} FROM food_composition WHERE food_code IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all<MealRow>()).results ?? [];
    for (const food of found) {
      const values = readNutrients(food);
      if (values) per100.set(String(food.food_code), values);
    }
  }
  const withValues = (item: RawItem): MenuItemView[] => (per100.has(item.foodCode) ? [{ ...item, per100: per100.get(item.foodCode)! }] : []);
  const dishes: DishView[] = dishesRaw.map(({ row, variants }) => ({
    id: String(row.id), name: String(row.name),
    variants: variants.map((variant) => ({ id: variant.id, name: variant.name, items: variant.items.flatMap(withValues) })),
  }));
  const menus: MenuView[] = menusRaw.map(({ row, parts }) => ({
    id: String(row.id),
    name: String(row.name),
    mealType: String(row.meal_type ?? "") as MenuView["mealType"],
    useCount: Number(row.use_count) || 0,
    parts: parts.flatMap((part): MenuPartView[] => (part.kind === "dish" ? [{ kind: "dish", dishId: part.dishId, variantId: part.variantId }] : withValues(part.item).map((item) => ({ kind: "food" as const, ...item })))),
  }));
  return { menus, dishes };
}

export type FoodHit = { foodCode: string; name: string; per100: Nutrients | null; custom: boolean; note: string };

/** 成分表の食品を名前で探す(品目を足すときの候補) */
export async function searchFoods(term: string): Promise<FoodHit[]> {
  await ensureSchema({ seed: false });
  const pattern = `%${truncateUtf8Bytes(term, MAX_LIKE_TERM_BYTES).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = (await env.DB.prepare("SELECT * FROM food_composition WHERE name LIKE ? ESCAPE '\\' ORDER BY (source = 'custom') DESC, length(name), food_code LIMIT 20").bind(pattern).all<MealRow>()).results ?? [];
  return rows.map((row) => ({ foodCode: String(row.food_code), name: String(row.name), per100: readNutrients(row), custom: row.source === "custom", note: String(row.note ?? "") }));
}
