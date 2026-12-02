/** 食事記録の栄養素(19項目)と、その計算。I/O の無い純関数だけ(クライアントからも、テストからも読める)。
 *
 *  キーは D1 の food_composition の列名と、meal_items.per100 / nutrients・meals.totals の JSON のキーに共通。
 *  値は100gあたり(per100)か、その品目の量あたり(nutrients)か、1食の合計(totals)。単位は NUTRIENTS の unit。
 *  Mac 側の collector/meals/nutrition.py も、同じキーと単位を使う(両方を変えること)。 */

export const NUTRIENTS = [
  { key: "kcal", label: "エネルギー", unit: "kcal", group: "main", digits: 0 },
  { key: "protein", label: "たんぱく質", unit: "g", group: "main", digits: 1 },
  { key: "fat", label: "脂質", unit: "g", group: "main", digits: 1 },
  { key: "carbs", label: "炭水化物", unit: "g", group: "main", digits: 1 },
  { key: "sugar", label: "糖質", unit: "g", group: "main", digits: 1 },
  { key: "fiber", label: "食物繊維", unit: "g", group: "main", digits: 1 },
  { key: "salt", label: "塩分", unit: "g", group: "main", digits: 1 },
  { key: "vit_a", label: "ビタミンA", unit: "µg", group: "vitamin", digits: 0 },
  { key: "vit_b1", label: "ビタミンB1", unit: "mg", group: "vitamin", digits: 2 },
  { key: "vit_b2", label: "ビタミンB2", unit: "mg", group: "vitamin", digits: 2 },
  { key: "vit_b6", label: "ビタミンB6", unit: "mg", group: "vitamin", digits: 2 },
  { key: "vit_b12", label: "ビタミンB12", unit: "µg", group: "vitamin", digits: 1 },
  { key: "vit_c", label: "ビタミンC", unit: "mg", group: "vitamin", digits: 0 },
  { key: "vit_d", label: "ビタミンD", unit: "µg", group: "vitamin", digits: 1 },
  { key: "vit_e", label: "ビタミンE", unit: "mg", group: "vitamin", digits: 1 },
  { key: "potassium", label: "カリウム", unit: "mg", group: "mineral", digits: 0 },
  { key: "calcium", label: "カルシウム", unit: "mg", group: "mineral", digits: 0 },
  { key: "magnesium", label: "マグネシウム", unit: "mg", group: "mineral", digits: 0 },
  { key: "iron", label: "鉄", unit: "mg", group: "mineral", digits: 1 },
  { key: "phosphorus", label: "リン", unit: "mg", group: "mineral", digits: 0 },
  { key: "zinc", label: "亜鉛", unit: "mg", group: "mineral", digits: 1 },
  { key: "folate", label: "葉酸", unit: "µg", group: "vitamin", digits: 0 },
  { key: "cholesterol", label: "コレステロール", unit: "mg", group: "other", digits: 0 },
] as const;

/** 後から足した項目。それより前に保存した品目の per100 には、このキーが無い(0 ではなく「不明」) */
export const EXTRA_NUTRIENT_KEYS = ["phosphorus", "zinc", "folate", "cholesterol"] as const;
export const isExtraNutrient = (key: string): boolean => (EXTRA_NUTRIENT_KEYS as readonly string[]).includes(key);

export type NutrientKey = (typeof NUTRIENTS)[number]["key"];
export type Nutrients = Record<NutrientKey, number>;
export type NutrientGroup = (typeof NUTRIENTS)[number]["group"];

export const NUTRIENT_KEYS: NutrientKey[] = NUTRIENTS.map((nutrient) => nutrient.key);
export const NUTRIENT_GROUP_LABEL: Record<NutrientGroup, string> = { main: "主要", vitamin: "ビタミン", mineral: "ミネラル", other: "その他" };

/** 1品目・100gあたりの値の上限(これを超えるのは桁の間違い。油脂でも kcal は 900 台、塩でも塩分は 100g) */
export const NUTRIENT_COLUMNS = NUTRIENT_KEYS.join(", ");

const MAX_PER100 = 100_000;

export function emptyNutrients(): Nutrients {
  return Object.fromEntries(NUTRIENT_KEYS.map((key) => [key, 0])) as Nutrients;
}

/** JSON(オブジェクト)か、その文字列から栄養の値を読む。足りないキーは 0。数でない値・負・極端に大きい値があれば null */
export function readNutrients(raw: unknown): Nutrients | null {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const result = emptyNutrients();
  for (const key of NUTRIENT_KEYS) {
    const entry = record[key];
    if (entry === undefined || entry === null) continue;
    if (typeof entry !== "number" || !Number.isFinite(entry) || entry < 0 || entry > MAX_PER100) return null;
    result[key] = entry;
  }
  return result;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** 100gあたりの値に、その品目の量(g)を掛ける */
export function scaleNutrients(per100: Nutrients, grams: number): Nutrients {
  const result = emptyNutrients();
  for (const key of NUTRIENT_KEYS) result[key] = round3((per100[key] * grams) / 100);
  return result;
}

export function sumNutrients(list: Nutrients[]): Nutrients {
  const result = emptyNutrients();
  for (const item of list) for (const key of NUTRIENT_KEYS) result[key] += item[key];
  for (const key of NUTRIENT_KEYS) result[key] = round3(result[key]);
  return result;
}

/** 量あたりの合計と量から、100gあたりの値を出す(Mac が料理ごとの合計を送るときの逆算と同じ式) */
export function per100FromTotal(total: Nutrients, grams: number): Nutrients {
  const result = emptyNutrients();
  if (!(grams > 0)) return result;
  for (const key of NUTRIENT_KEYS) result[key] = round3((total[key] * 100) / grams);
  return result;
}

export function formatNutrient(key: NutrientKey, value: number): string {
  const nutrient = NUTRIENTS.find((entry) => entry.key === key)!;
  return `${value.toFixed(nutrient.digits)}${nutrient.unit}`;
}
