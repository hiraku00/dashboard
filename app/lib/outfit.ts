/** モーニングページのヘッダーの表「服装」(`上:ストライプシャツ (UNIQLO)<br>中:Tシャツ (WHITESVILLE)<br>下:白デニム (UNIQLO)`)。
 *  auto-daily-report が上・中・下の段ごとに、品名と末尾の括弧のブランドに分けて送り、
 *  morning_pages の outfit_top / outfit_top_brand(中・下も同じ)に置く。
 *  服装はその日の朝に書くので、日報 D にはページ D の服装を出す。 */

export type OutfitLayer = { item: string; brand: string };
export type Outfit = { top: OutfitLayer; middle: OutfitLayer; bottom: OutfitLayer };

export const OUTFIT_LAYERS = [
  { key: "top", label: "上" },
  { key: "middle", label: "中" },
  { key: "bottom", label: "下" },
] as const;

export const emptyOutfit = (): Outfit => ({ top: { item: "", brand: "" }, middle: { item: "", brand: "" }, bottom: { item: "", brand: "" } });

export const hasOutfit = (outfit: Outfit | null | undefined): outfit is Outfit =>
  Boolean(outfit && OUTFIT_LAYERS.some(({ key }) => outfit[key].item || outfit[key].brand));

/** 書いた段だけを「上」と品名・ブランドの組で返す(表示用) */
export function outfitParts(outfit: Outfit | null | undefined): ({ label: string } & OutfitLayer)[] {
  if (!outfit) return [];
  return OUTFIT_LAYERS.filter(({ key }) => outfit[key].item || outfit[key].brand).map(({ key, label }) => ({ label, ...outfit[key] }));
}

/** D1 の行(outfit_top・outfit_top_brand など)から読む。列が無い・NULL の値は空文字 */
export function outfitFromRow(row: Record<string, unknown>): Outfit {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const layer = (key: string): OutfitLayer => ({ item: text(row[`outfit_${key}`]), brand: text(row[`outfit_${key}_brand`]) });
  return { top: layer("top"), middle: layer("middle"), bottom: layer("bottom") };
}

/** 画面で手で直した段(morning_outfit_manual)があればその値、無ければ送られた値。FROM morning_pages の SELECT の中で使う */
const effective = (layer: string, field: "item" | "brand") => {
  const column = field === "item" ? `outfit_${layer}` : `outfit_${layer}_brand`;
  return `COALESCE((SELECT m.${field} FROM morning_outfit_manual m WHERE m.page_date = morning_pages.page_date AND m.layer = '${layer}'), morning_pages.${column}) AS ${column}`;
};

/** SELECT に並べる列(手で直した値を反映したもの) */
export const OUTFIT_COLUMNS = OUTFIT_LAYERS.flatMap(({ key }) => [effective(key, "item"), effective(key, "brand")]).join(", ");

/** 手で直した値を反映した (page_date, outfit_*) の表。集計の FROM に置く */
export const OUTFIT_SOURCE = `(SELECT page_date, ${OUTFIT_COLUMNS} FROM morning_pages)`;
