/** モーニングページ(Obsidian の朝の書き物)の取り込み(POST /api/morning-pages)の入力検証。D1 にも cloudflare:workers にも
 *  触れない純粋なロジック(vitest の "node" project でテストする)。
 *
 *  auto-daily-report の morning_pages.py が、1ページごとに「ヘッダーの表(時間・場所・服装・文字数)」と、
 *  Claude で取り出した「昨日のこと・今日の予定・気になったこと」を送る。本文そのものは送らない。 */

import { OUTFIT_LAYERS, emptyOutfit, hasOutfit, type Outfit } from "./outfit.ts";

export const MAX_PAGES_PER_REQUEST = 50;
/** 1つの一覧の項目数と、1項目の長さの上限(取り出した結果は短い箇条書き) */
export const MAX_LIST_ITEMS = 16;
export const MAX_ITEM_CHARS = 400;
export const MAX_PLACE_CHARS = 100;
/** 服装の品名・ブランドそれぞれの長さの上限 */
export const MAX_OUTFIT_CHARS = 100;
/** 所要時間の上限(分)。これを超える値はヘッダーの書き間違いなので、送り手が null にして送る */
export const MAX_MINUTES = 600;

/** 習慣のキー(ヘッダーの累計の欄に対応)。morning_page は「そのページを書いた」自体 */
export const HABIT_KEYS = ["github_push", "news", "english", "reading", "electric", "workout", "morning_page"] as const;
export type HabitKey = (typeof HABIT_KEYS)[number];
export type HabitInput = { key: HabitKey; total: number; streak: number | null };
export type DrinkingInput = { status: "yes" | "no"; note: string };
export const MAX_HABIT_VALUE = 1_000_000;
export const MAX_DRINKING_NOTE_CHARS = 400;

export type MorningPageInput = {
  date: string;
  startedAt: string | null;
  endedAt: string | null;
  minutes: number | null;
  place: string;
  chars: number | null;
  /** ヘッダーの「服装」の上・中・下。書かなかった段・欄の無いページは空文字 */
  outfit: Outfit;
  yesterday: string[];
  plan: string[];
  notes: string[];
  /** 昨日のこと・今日の予定・気になったことを Claude で取り出した(false なら、ヘッダーだけ) */
  extracted: boolean;
  /** 服装だけを書いた日(時間・場所・本文は空)。書いた日の数・カレンダー・習慣には入れず、服装タブだけに出す */
  outfitOnly: boolean;
  /** 習慣ごとの累計(キー順に並べ直し、同じキーは1つ)。無いページは空配列 */
  habits: HabitInput[];
  /** このページの日付の日の飲酒(自動の判定)。判定できない・送られなかったページは null。manual: true で送られたものはここに入れない */
  drinking: DrinkingInput | null;
  /** drinking に manual: true を付けて送られた、手で直した飲酒(morning_drinking_manual へ入れる。ページの内容ハッシュには入れない) */
  manualDrinking: DrinkingInput | null;
};

/** ページを書かなかった日の飲酒(pageWritten: false)。ページの行ではなく、その日の飲酒だけ。manual は drinking に manual: true が付いていたか */
export type DrinkingOnlyInput = { date: string; drinking: DrinkingInput; manual: boolean };

export type Normalized =
  | { ok: true; page: MorningPageInput; drinkingOnly?: undefined }
  | { ok: true; drinkingOnly: DrinkingOnlyInput; page?: undefined }
  | { ok: false; date: string; error: string };

/** 実在する YYYY-MM-DD か(2026-02-30 のような日付は通さない) */
export function isPageDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

function clock(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === "string" && CLOCK.test(value) ? value : undefined;
}

function wholeNumber(value: unknown, max: number): number | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : undefined;
}

function list(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_LIST_ITEMS) return undefined;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return undefined;
    const text = item.replace(/\s+/g, " ").trim();
    if (text.length > MAX_ITEM_CHARS) return undefined;
    if (text) items.push(text);
  }
  return items;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** 画面の服装の編集の入力。3段すべてを {item, brand} の文字列で受ける(欠けた段を「消した」と取り違えないため) */
export function normalizeManualOutfit(value: unknown): Outfit | null {
  const input = value as Record<string, { item?: unknown; brand?: unknown } | undefined> | null;
  if (!input || !OUTFIT_LAYERS.every(({ key }) => typeof input[key]?.item === "string" && typeof input[key]?.brand === "string")) return null;
  return outfitValue(input) ?? null;
}

/** outfit は {top, middle, bottom} で、各段は {item, brand}(どちらも省略・null は空文字) */
function outfitValue(value: unknown): Outfit | undefined {
  const outfit = emptyOutfit();
  if (value === undefined || value === null) return outfit;
  if (!isPlainObject(value)) return undefined;
  for (const { key } of OUTFIT_LAYERS) {
    const layer = value[key];
    if (layer === undefined || layer === null) continue;
    if (!isPlainObject(layer)) return undefined;
    for (const field of ["item", "brand"] as const) {
      const raw = layer[field];
      if (raw === undefined || raw === null) continue;
      if (typeof raw !== "string") return undefined;
      const text = raw.replace(/\s+/g, " ").trim();
      if (text.length > MAX_OUTFIT_CHARS) return undefined;
      outfit[key][field] = text;
    }
  }
  return outfit;
}

/** habits は [{key, total, streak}]。total は0以上の整数、streak は無ければ null。省略・null は空配列 */
function habitsValue(value: unknown): HabitInput[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > HABIT_KEYS.length) return undefined;
  const byKey = new Map<HabitKey, HabitInput>();
  for (const item of value) {
    if (!isPlainObject(item)) return undefined;
    const key = HABIT_KEYS.find((candidate) => candidate === item.key);
    if (!key || byKey.has(key)) return undefined;
    const total = wholeNumber(item.total, MAX_HABIT_VALUE);
    const streak = wholeNumber(item.streak, MAX_HABIT_VALUE);
    if (total === undefined || total === null || streak === undefined) return undefined;
    byKey.set(key, { key, total, streak });
  }
  return HABIT_KEYS.flatMap((key) => byKey.get(key) ?? []);
}

/** drinking は {status: "yes"|"no", note, manual?: boolean}。省略・null は判定なし。manual は真偽値以外なら不正 */
function drinkingValue(value: unknown): (DrinkingInput & { manual: boolean }) | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value) || (value.status !== "yes" && value.status !== "no")) return undefined;
  if (value.manual !== undefined && typeof value.manual !== "boolean") return undefined;
  const raw = value.note;
  if (raw !== undefined && raw !== null && typeof raw !== "string") return undefined;
  const note = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (note.length > MAX_DRINKING_NOTE_CHARS) return undefined;
  return { status: value.status, note, manual: value.manual === true };
}

/** 画面の編集(PUT /api/morning-pages/drinking/:date)の本文 {status: "yes"|"no", note}。manual は読まない(いつも手動) */
export function normalizeManualDrinking(raw: unknown): { ok: true; drinking: DrinkingInput } | { ok: false; error: string } {
  const drinking = isPlainObject(raw) && raw.status !== undefined ? drinkingValue(raw) : null;
  if (!drinking) return { ok: false, error: `{status: "yes"か"no", note}を指定してください。noteは${MAX_DRINKING_NOTE_CHARS}文字までです。` };
  return { ok: true, drinking: { status: drinking.status, note: drinking.note } };
}

export function normalizeMorningPage(raw: unknown): Normalized {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const date = typeof input.date === "string" ? input.date : "";
  const fail = (error: string): Normalized => ({ ok: false, date, error });
  if (!isPageDate(input.date)) return fail("dateはYYYY-MM-DDで指定してください。");

  // ページを書かなかった日: 飲酒だけを受ける(時間・場所・服装・習慣などは読まない)
  if (input.pageWritten !== undefined && typeof input.pageWritten !== "boolean") return fail("pageWrittenは真偽値で指定してください。");
  if (input.pageWritten === false) {
    const only = drinkingValue(input.drinking);
    if (!only) return fail(`pageWrittenがfalseの日は、drinking({status: "yes"か"no", note})が必要です。noteは${MAX_DRINKING_NOTE_CHARS}文字までです。`);
    return { ok: true, drinkingOnly: { date, drinking: { status: only.status, note: only.note }, manual: only.manual } };
  }

  // 服装だけを書いた日: 服装(と飲酒)だけを受け、時間・場所・文字数・習慣・取り出しは読まない(枠のテンプレートの値を入れないため)
  if (input.outfitOnly !== undefined && typeof input.outfitOnly !== "boolean") return fail("outfitOnlyは真偽値で指定してください。");
  if (input.outfitOnly === true) {
    const only = outfitValue(input.outfit);
    if (!only || !hasOutfit(only)) return fail(`outfitOnlyの日は、outfit({top, middle, bottom}、各段は{item, brand}。それぞれ${MAX_OUTFIT_CHARS}文字まで)に1段以上が必要です。`);
    const drinkingOfOnly = drinkingValue(input.drinking);
    if (drinkingOfOnly === undefined) return fail(`drinkingは{status: "yes"か"no", note}で指定してください。noteは${MAX_DRINKING_NOTE_CHARS}文字までです。`);
    const [autoOnly, manualOnly] = drinkingOfOnly?.manual ? [null, drinkingOfOnly] : [drinkingOfOnly, null];
    const plainOnly = (value: (DrinkingInput & { manual: boolean }) | null): DrinkingInput | null => (value ? { status: value.status, note: value.note } : null);
    return { ok: true, page: { date, startedAt: null, endedAt: null, minutes: null, place: "", chars: null, outfit: only, yesterday: [], plan: [], notes: [], extracted: false, outfitOnly: true, habits: [], drinking: plainOnly(autoOnly), manualDrinking: plainOnly(manualOnly) } };
  }

  const startedAt = clock(input.startedAt);
  const endedAt = clock(input.endedAt);
  if (startedAt === undefined || endedAt === undefined) return fail("startedAt・endedAtはHH:MMで指定してください。");
  const minutes = wholeNumber(input.minutes, MAX_MINUTES);
  if (minutes === undefined) return fail(`minutesは0〜${MAX_MINUTES}の整数で指定してください。`);
  const chars = wholeNumber(input.chars, 1_000_000);
  if (chars === undefined) return fail("charsは0以上の整数で指定してください。");
  const place = input.place === undefined || input.place === null ? "" : typeof input.place === "string" ? input.place.trim() : undefined;
  if (place === undefined || place.length > MAX_PLACE_CHARS) return fail(`placeは${MAX_PLACE_CHARS}文字までの文字列で指定してください。`);

  const outfit = outfitValue(input.outfit);
  if (!outfit) return fail(`outfitは{top, middle, bottom}、各段は{item, brand}(それぞれ${MAX_OUTFIT_CHARS}文字までの文字列)で指定してください。`);

  const habits = habitsValue(input.habits);
  if (!habits) return fail(`habitsは[{key, total, streak}]で指定してください。keyは${HABIT_KEYS.join("・")}のどれか(重複なし)、totalは0以上の整数、streakは0以上の整数かnullです。`);
  const drinking = drinkingValue(input.drinking);
  if (drinking === undefined) return fail(`drinkingは{status: "yes"か"no", note}で指定してください。noteは${MAX_DRINKING_NOTE_CHARS}文字までです。`);

  const yesterday = list(input.yesterday);
  const plan = list(input.plan);
  const notes = list(input.notes);
  if (!yesterday || !plan || !notes) return fail(`yesterday・plan・notesは${MAX_ITEM_CHARS}文字まで・${MAX_LIST_ITEMS}件までの文字列の配列で指定してください。`);
  if (input.extracted !== undefined && typeof input.extracted !== "boolean") return fail("extractedは真偽値で指定してください。");

  // manual: true の飲酒は、自動の値には入れず、手動の値として別に持つ(手動の値を自動の送り直しで消さず、自動の値も汚さない)
  const [auto, manual] = drinking?.manual ? [null, drinking] : [drinking, null];
  const plain = (value: (DrinkingInput & { manual: boolean }) | null): DrinkingInput | null => (value ? { status: value.status, note: value.note } : null);
  return { ok: true, page: { date, startedAt, endedAt, minutes, place, chars, outfit, yesterday, plan, notes, extracted: input.extracted === true, outfitOnly: false, habits, drinking: plain(auto), manualDrinking: plain(manual) } };
}

/** 同じ内容かの判定に使う、キーの並びを固定した JSON(日付は主キーなので含めない)。
 *  服装・習慣・飲酒は書いたページでだけ足す(服装の無いページのハッシュを、服装の列を足す前と同じに保ち、全件を書き直さない) */
export function canonicalContent(page: MorningPageInput): string {
  const content: unknown[] = [page.startedAt, page.endedAt, page.minutes, page.place, page.chars, page.yesterday, page.plan, page.notes, page.extracted];
  if (hasOutfit(page.outfit)) content.push(OUTFIT_LAYERS.map(({ key }) => [page.outfit[key].item, page.outfit[key].brand]));
  // 習慣・飲酒も、あるページだけ足す(服装と同じ。無いページのハッシュは変えない)
  if (page.habits.length) content.push(page.habits.map((habit) => [habit.key, habit.total, habit.streak]));
  if (page.drinking) content.push([page.drinking.status, page.drinking.note]);
  // 服装だけの日の印も、立つ日だけ足す(普通のページのハッシュは変えない)
  if (page.outfitOnly) content.push("outfitOnly");
  return JSON.stringify(content);
}
