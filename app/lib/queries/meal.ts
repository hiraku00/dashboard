/** 食事記録の読み取り(D1呼び出しを伴う層)。/meals の Server Component と、GET /api/meals が呼ぶ。書き込みは app/lib/meal-store.ts。
 *  1回の env.DB.batch で、その日の食事・確認が要る食事を読み、さらに1回の batch で、それぞれの写真・品目をまとめて読む。 */
import { env } from "cloudflare:workers";
import { ensureSchema } from "@/db";
import { buildDayStats, groupHistory, type DayStat, type HistoryItem } from "@/app/lib/meal-stats";
import { targetRowFrom, type TargetRow } from "@/app/lib/meal-targets";
import { mealFromRows, type BodyLog, type CustomFoodView, type MealRow, type MealView, type MealsModel, type MenuItemView, type MenuView } from "@/app/lib/meal-model";
import { NUTRIENT_COLUMNS, emptyNutrients, readNutrients, type Nutrients } from "@/app/lib/meal-nutrients";
import { likePattern } from "@/app/lib/sql-text";
import { shiftDay } from "@/app/lib/day";

const INBOX_LIMIT = 20;
const RECENT_PLACES_LIMIT = 20;
const MENU_LIMIT = 30;
const CUSTOM_FOOD_LIMIT = 100;
const MEAL_COLUMNS = "id, eaten_at, day, meal_type, place_kind, place_name, place_url, status, error, note, analysis_notes, analysis_answers, updated_at";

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
  const [dayRows, inboxRows, placeRows, menuRows, customRows, targetRows, bodyToday, bodyLatest, bodyPrevious] = await env.DB.batch([
    env.DB.prepare(`SELECT ${MEAL_COLUMNS} FROM meals WHERE day = ? AND deleted_at IS NULL ORDER BY eaten_at`).bind(day),
    env.DB.prepare(`SELECT ${MEAL_COLUMNS} FROM meals WHERE status <> 'confirmed' AND deleted_at IS NULL ORDER BY eaten_at DESC LIMIT ?`).bind(INBOX_LIMIT),
    // 店ごとに1行。地図リンクは、その店で最後に貼ったもの
    env.DB.prepare(`SELECT m.place_name,
        (SELECT r.place_url FROM meals r WHERE r.place_name = m.place_name AND r.place_url <> '' AND r.deleted_at IS NULL ORDER BY r.eaten_at DESC LIMIT 1) AS place_url
      FROM meals m WHERE m.place_kind = 'out' AND m.place_name <> '' AND m.deleted_at IS NULL
      GROUP BY m.place_name ORDER BY MAX(m.eaten_at) DESC LIMIT ?`).bind(RECENT_PLACES_LIMIT),
    env.DB.prepare(`SELECT id, name, meal_type, items, use_count FROM my_menus WHERE deleted_at IS NULL ORDER BY use_count DESC, updated_at DESC LIMIT ${MENU_LIMIT}`),
    env.DB.prepare(`SELECT food_code, name, note, ${NUTRIENT_COLUMNS} FROM food_composition WHERE source = 'custom' ORDER BY name LIMIT ${CUSTOM_FOOD_LIMIT}`),
    // その日に効いている目標。その日より前の設定が無ければ、いちばん早い設定を使う(設定した日より前の日も、目安なしにしない)
    env.DB.prepare(`SELECT effective_from, mode, profile, kcal, pfc, overrides FROM meal_targets
      ORDER BY (effective_from <= ?1) DESC, CASE WHEN effective_from <= ?1 THEN effective_from END DESC, effective_from ASC LIMIT 1`).bind(day),
    env.DB.prepare("SELECT day, weight_kg, body_fat_pct FROM body_logs WHERE day = ?").bind(day),
    env.DB.prepare("SELECT day, weight_kg, body_fat_pct FROM body_logs WHERE day <= ? ORDER BY day DESC LIMIT 1").bind(day),
    // その日より前の最後の記録(アプリが「前回から ±」を出す)
    env.DB.prepare("SELECT day, weight_kg, body_fat_pct FROM body_logs WHERE day < ? ORDER BY day DESC LIMIT 1").bind(day),
  ]);
  const menus = await menuViews((menuRows.results ?? []) as MealRow[]);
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
    menus,
    customFoods: ((customRows.results ?? []) as MealRow[]).map((row): CustomFoodView => ({ foodCode: String(row.food_code), name: String(row.name), note: String(row.note ?? ""), per100: readNutrients(row) ?? emptyNutrients() })),
    target: ((targetRows.results ?? [])[0] ? targetRowFrom((targetRows.results ?? [])[0] as MealRow) : null),
    body: { today: bodyLog((bodyToday.results ?? [])[0] as MealRow | undefined), latest: bodyLog((bodyLatest.results ?? [])[0] as MealRow | undefined), previous: bodyLog((bodyPrevious.results ?? [])[0] as MealRow | undefined) },
    meals: dayList.map((row) => byId.get(String(row.id))!),
    inbox: inboxList.map((row) => byId.get(String(row.id))!),
  };
}

export function bodyLog(row: MealRow | undefined): BodyLog | null {
  return row ? { day: String(row.day), weightKg: Number(row.weight_kg), bodyFatPct: row.body_fat_pct === null || row.body_fat_pct === undefined ? null : Number(row.body_fat_pct) } : null;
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

/** マイメニューの食材に、成分表(自分の食品を含む)の100gあたりの値を付ける。成分表から消えた食品は、画面に出さない */
async function menuViews(menuRows: MealRow[]): Promise<MenuView[]> {
  const menusRaw = menuRows.map((row) => {
    const list = parseJson(row.items);
    return { row, items: (Array.isArray(list) ? list : []).flatMap((entry) => rawItem(entry) ?? []) };
  });
  const codes = [...new Set(menusRaw.flatMap(({ items }) => items.map((item) => item.foodCode)))];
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
  return menusRaw.map(({ row, items }) => ({
    id: String(row.id),
    name: String(row.name),
    mealType: String(row.meal_type ?? "") as MenuView["mealType"],
    useCount: Number(row.use_count) || 0,
    items: items.flatMap(withValues),
  }));
}

export type FoodHit = { foodCode: string; name: string; per100: Nutrients | null; custom: boolean; note: string };

/** 成分表の食品を名前で探す(品目を足すときの候補) */
export async function searchFoods(term: string): Promise<FoodHit[]> {
  await ensureSchema({ seed: false });
  const pattern = likePattern(term);
  const rows = (await env.DB.prepare("SELECT * FROM food_composition WHERE name LIKE ? ESCAPE '\\' ORDER BY (source = 'custom') DESC, length(name), food_code LIMIT 20").bind(pattern).all<MealRow>()).results ?? [];
  return rows.map((row) => ({ foodCode: String(row.food_code), name: String(row.name), per100: readNutrients(row), custom: row.source === "custom", note: String(row.note ?? "") }));
}

/** 過去の品目を食材に分けて、成分表の100gあたりの値を付ける(マイメニューに足すとき)。量は、品目の重さに合わせて按分する。
 *  包装の栄養表示から読んだ品目・内訳の無い品目・成分表に無い食材がある品目は、値が変わってしまうので分けない(空) */
async function withIngredientParts(items: HistoryItem[], byId: Map<string, MealRow>): Promise<HistoryItem[]> {
  const raw = items.map((item) => {
    const row = byId.get(item.itemId);
    const list = row && row.source !== "label" ? parseJson(row.ingredients) : [];
    const entries = Array.isArray(list) ? list : [];
    const parts = entries.flatMap((entry) => rawItem(entry) ?? []).filter((part) => part.foodCode && part.grams > 0);
    return parts.length === entries.length ? parts : [];
  });
  const views = await menuViews(raw.map((parts, index) => ({ id: items[index].itemId, items: JSON.stringify(parts) })));
  return items.map((item, index) => {
    const found = views[index].items;
    if (!raw[index].length || found.length !== raw[index].length) return { ...item, parts: [] };
    const factor = item.grams / found.reduce((sum, part) => sum + part.grams, 0);
    return {
      ...item,
      parts: found.map((part) => ({ ...part, label: found.length === 1 ? item.name : part.label, grams: Math.round(part.grams * factor * 10) / 10 })),
    };
  });
}

const HISTORY_DAYS = 60;
const HISTORY_ROW_LIMIT = 300;

/** 履歴から記録するときの候補。過去60日の確定した品目を、名前でまとめる(mealType が空でなければ、その食事の種類に絞る。q は名前の部分一致) */
export async function historyItems(today: string, mealType: string, term: string, withParts = false): Promise<HistoryItem[]> {
  await ensureSchema({ seed: false });
  const since = shiftDay(today, -HISTORY_DAYS);
  const pattern = likePattern(term);
  const rows = (await env.DB.prepare(`SELECT i.id, i.name, i.grams, i.per100, i.source, i.ingredients, m.eaten_at, m.place_kind, m.place_name, m.place_url
      FROM meals m JOIN meal_items i ON i.meal_id = m.id
      WHERE m.status = 'confirmed' AND m.deleted_at IS NULL AND m.day >= ?1 AND m.day <= ?2
        AND (?3 = '' OR m.meal_type = ?3) AND (?4 = '' OR i.name LIKE ?5 ESCAPE '\\')
      ORDER BY m.eaten_at DESC LIMIT ${HISTORY_ROW_LIMIT}`).bind(since, today, mealType, term, pattern).all<MealRow>()).results ?? [];
  const items = groupHistory(rows.map((row) => ({ id: String(row.id), name: String(row.name), grams: Number(row.grams), per100: readNutrients(row.per100) ?? emptyNutrients(), eatenAt: String(row.eaten_at),
    placeKind: String(row.place_kind), placeName: String(row.place_name ?? ""), placeUrl: String(row.place_url ?? "") })));
  const pictured = await withPictures(items);
  return withParts ? withIngredientParts(pictured, new Map(rows.map((row) => [String(row.id), row]))) : pictured;
}

/** 品目の名前ごとの画像を付ける。名前の索引で引くので、読むのは候補の名前の行だけ */
async function withPictures(items: HistoryItem[]): Promise<HistoryItem[]> {
  if (!items.length) return items;
  const names = items.map((item) => item.name);
  const marks = names.map(() => "?").join(",");
  const [own, first] = await env.DB.batch([
    env.DB.prepare(`SELECT name, id FROM meal_item_images WHERE name IN (${marks})`).bind(...names),
    env.DB.prepare(`SELECT name, photo_id FROM (
        SELECT i.name AS name, p.id AS photo_id, ROW_NUMBER() OVER (PARTITION BY i.name
          ORDER BY (SELECT COUNT(*) FROM meal_items x WHERE x.meal_id = m.id) > 1, m.eaten_at, p.position) AS n
        FROM meal_items i JOIN meals m ON m.id = i.meal_id JOIN meal_photos p ON p.meal_id = m.id
        WHERE i.name IN (${marks}) AND m.deleted_at IS NULL
      ) WHERE n = 1`).bind(...names),
  ]);
  const images = new Map(((own.results ?? []) as MealRow[]).map((row) => [String(row.name), String(row.id)]));
  const photos = new Map(((first.results ?? []) as MealRow[]).map((row) => [String(row.name), String(row.photo_id)]));
  return items.map((item) => {
    const imageId = images.get(item.name);
    if (imageId) return { ...item, imageId };
    const photoId = photos.get(item.name);
    return photoId ? { ...item, photoId } : item;
  });
}

/** 期間(最大92日)の日ごとの集計と、期間の体重。品目は読まず、meals.totals だけを読む */
export async function statsRange(from: string, to: string): Promise<{ days: DayStat[]; body: BodyLog[]; targets: TargetRow[] }> {
  await ensureSchema({ seed: false });
  const [mealRows, bodyRows, targetRows] = await env.DB.batch([
    env.DB.prepare("SELECT day, meal_type, place_kind, status, totals FROM meals WHERE day >= ? AND day <= ? AND deleted_at IS NULL").bind(from, to),
    env.DB.prepare("SELECT day, weight_kg, body_fat_pct FROM body_logs WHERE day >= ? AND day <= ? ORDER BY day").bind(from, to),
    // 期間の始まりに効いていた目標(その日以前で最新の1行)と、期間の中で変わった目標
    env.DB.prepare(`SELECT effective_from, mode, profile, kcal, pfc, overrides FROM meal_targets
      WHERE effective_from > ?1 AND effective_from <= ?2
      UNION ALL SELECT * FROM (SELECT effective_from, mode, profile, kcal, pfc, overrides FROM meal_targets WHERE effective_from <= ?1 ORDER BY effective_from DESC LIMIT 1)
      ORDER BY effective_from`).bind(from, to),
  ]);
  const days = buildDayStats(((mealRows.results ?? []) as MealRow[]).map((row) => ({ day: String(row.day), mealType: String(row.meal_type), placeKind: String(row.place_kind), status: String(row.status), totals: row.totals })));
  const body = ((bodyRows.results ?? []) as MealRow[]).flatMap((row) => bodyLog(row) ?? []);
  let targets = ((targetRows.results ?? []) as MealRow[]).map(targetRowFrom);
  if (!targets.length) {
    // 期間より前に設定が無いときは、いちばん早い設定を使う(設定前の日も、目安なしにしない)
    const first = (await env.DB.prepare("SELECT effective_from, mode, profile, kcal, pfc, overrides FROM meal_targets ORDER BY effective_from LIMIT 1").first<MealRow>());
    targets = first ? [targetRowFrom(first)] : [];
  }
  return { days, body, targets };
}

/** 成分表の版。書き換えるたびに上がる1行を読むだけ(食品の件数は数えない) */
export async function foodsVersion(): Promise<string> {
  await ensureSchema({ seed: false });
  const row = await env.DB.prepare("SELECT revision FROM meal_food_revision WHERE id = 1").first<{ revision: number }>();
  return `1-${row?.revision ?? 0}`;
}

/** 成分表の全件(自分の食品を含む)。iPhone アプリが手元に持って、端末の中で検索する */
export async function allFoods(): Promise<{ code: string; name: string; source: "mext" | "custom"; per100: Nutrients }[]> {
  const rows = (await env.DB.prepare(`SELECT food_code, name, source, ${NUTRIENT_COLUMNS} FROM food_composition`).all<MealRow>()).results ?? [];
  return rows.map((row) => ({ code: String(row.food_code), name: String(row.name), source: row.source === "custom" ? "custom" : "mext", per100: readNutrients(row) ?? emptyNutrients() }));
}
