/** モーニングページの D1 への書き込み(POST /api/morning-pages)。入力の検証は morning-page-input.ts の純関数に任せ、ここは保存だけを受け持つ。
 *
 *  先にまとめて既存の内容のハッシュを読み、変わっていないページは書かない(何度送り直してもよい)。
 *  書くのは変わった・新しいページだけを1回の DB.batch にまとめる(1回の呼び出しで50クエリまで、の無料枠に収まる件数。文の数が48を超えないよう、batch を分ける)。 */

import { env } from "cloudflare:workers";
import { OUTFIT_LAYERS, type Outfit } from "./outfit.ts";
import { canonicalContent, normalizeMorningPage, type DrinkingInput, type DrinkingOnlyInput, type MorningPageInput } from "./morning-page-input.ts";

/** 1つの batch に入れる文の数(1回の呼び出しで50クエリまで)。1ページは最大5文(本体・習慣の削除・習慣の挿入・ページの無い日の飲酒の削除・手動の飲酒)なので、
 *  1ページずつ見て、収まらなければ次の batch にする */
const STATEMENTS_PER_BATCH = 48;

export type MorningIngestResult = { date: string; status: "created" | "updated" | "skipped" | "error"; error?: string };

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const upsertManual = (date: string, drinking: DrinkingInput, now: string) => env.DB.prepare(`INSERT INTO morning_drinking_manual (page_date,status,note,updated_at) VALUES (?,?,?,?)
  ON CONFLICT(page_date) DO UPDATE SET status=excluded.status,note=excluded.note,updated_at=excluded.updated_at`).bind(date, drinking.status, drinking.note, now);

/** 画面で手で直した飲酒を保存する(PUT /api/morning-pages/drinking/:date)。自動の判定の行は触らない */
export async function saveManualDrinking(date: string, drinking: DrinkingInput) {
  await env.DB.batch([upsertManual(date, drinking, new Date().toISOString())]);
}

/** 手で直した飲酒を消し、自動の判定に戻す(DELETE)。消した行があれば true */
export async function deleteManualDrinking(date: string): Promise<boolean> {
  const result = await env.DB.prepare("DELETE FROM morning_drinking_manual WHERE page_date = ?").bind(date).run();
  return Boolean(result.meta.changes);
}

/** 画面で手で直した服装を保存する(PUT /api/morning-pages/outfit/:date)。送られた値と違う段だけを持ち、同じに戻した段の行は消す。
 *  送られた値(morning_pages)は触らない。ページが無ければ false */
export async function saveManualOutfit(date: string, outfit: Outfit): Promise<boolean> {
  const sent = await env.DB.prepare("SELECT outfit_top, outfit_top_brand, outfit_middle, outfit_middle_brand, outfit_bottom, outfit_bottom_brand FROM morning_pages WHERE page_date = ?")
    .bind(date).first<Record<string, string>>();
  if (!sent) return false;
  const now = new Date().toISOString();
  await env.DB.batch(OUTFIT_LAYERS.map(({ key }) => {
    const { item, brand } = outfit[key];
    if (item === sent[`outfit_${key}`] && brand === sent[`outfit_${key}_brand`]) {
      return env.DB.prepare("DELETE FROM morning_outfit_manual WHERE page_date = ? AND layer = ?").bind(date, key);
    }
    return env.DB.prepare(`INSERT INTO morning_outfit_manual (page_date,layer,item,brand,updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(page_date,layer) DO UPDATE SET item=excluded.item,brand=excluded.brand,updated_at=excluded.updated_at`).bind(date, key, item, brand, now);
  }));
  return true;
}

/** 手で直した服装を消し、送られた値に戻す(DELETE) */
export async function deleteManualOutfit(date: string): Promise<boolean> {
  const result = await env.DB.prepare("DELETE FROM morning_outfit_manual WHERE page_date = ?").bind(date).run();
  return Boolean(result.meta.changes);
}

export async function ingestMorningPages(rawPages: unknown[]): Promise<MorningIngestResult[]> {
  const results: MorningIngestResult[] = [];
  const valid: MorningPageInput[] = [];
  const drinkingOnly: DrinkingOnlyInput[] = [];
  const seen = new Set<string>();
  for (const raw of rawPages) {
    const normalized = normalizeMorningPage(raw);
    if (!normalized.ok) {
      results.push({ date: normalized.date, status: "error", error: normalized.error });
    } else {
      const date = normalized.page ? normalized.page.date : normalized.drinkingOnly.date;
      if (seen.has(date)) {
        results.push({ date, status: "error", error: "同じdateが1リクエストに2回あります。" });
      } else {
        seen.add(date);
        if (normalized.page) valid.push(normalized.page);
        else drinkingOnly.push(normalized.drinkingOnly);
      }
    }
  }
  if (!valid.length && !drinkingOnly.length) return results;

  const stored = new Map<string, string>();
  const storedDrinking = new Map<string, { status: string | null; note: string }>();
  const allDates = [...valid.map((page) => page.date), ...drinkingOnly.map((entry) => entry.date)];
  const placeholders = allDates.map(() => "?").join(",");
  const rows = (await env.DB.prepare(`SELECT page_date, content_hash, drinking_status, drinking_note FROM morning_pages WHERE page_date IN (${placeholders})`)
    .bind(...allDates).all<{ page_date: string; content_hash: string; drinking_status: string | null; drinking_note: string | null }>()).results ?? [];
  for (const row of rows) {
    stored.set(row.page_date, row.content_hash);
    storedDrinking.set(row.page_date, { status: row.drinking_status, note: row.drinking_note ?? "" });
  }
  // ページの無い日の飲酒(書かれたページが後から来たら、その行へ移して消す)
  const aloneRows = (await env.DB.prepare(`SELECT page_date, status, note FROM morning_drinking_days WHERE page_date IN (${placeholders})`)
    .bind(...allDates).all<{ page_date: string; status: string; note: string }>()).results ?? [];
  const alone = new Map(aloneRows.map((row) => [row.page_date, row]));
  // 手動の飲酒(同じ値の送り直しは書かない)
  const manualRows = (await env.DB.prepare(`SELECT page_date, status, note FROM morning_drinking_manual WHERE page_date IN (${placeholders})`)
    .bind(...allDates).all<{ page_date: string; status: string; note: string }>()).results ?? [];
  const manual = new Map(manualRows.map((row) => [row.page_date, row]));
  const manualChanged = (date: string, drinking: DrinkingInput | null) => {
    const current = manual.get(date);
    return Boolean(drinking) && !(current && current.status === drinking!.status && current.note === drinking!.note);
  };

  const now = new Date().toISOString();
  const batches: { statements: D1PreparedStatement[]; written: MorningIngestResult[] }[] = [];
  const nextBatch = (cost: number) => {
    let batch = batches.at(-1);
    if (!batch || batch.statements.length + cost > STATEMENTS_PER_BATCH) {
      batch = { statements: [], written: [] };
      batches.push(batch);
    }
    return batch;
  };
  for (const page of valid) {
    const hash = await sha256Hex(canonicalContent(page));
    const writeManual = manualChanged(page.date, page.manualDrinking);
    if (stored.get(page.date) === hash) {
      // ページの内容は同じ。手動の飲酒だけが変わっていれば、それだけ書く
      if (!writeManual) {
        results.push({ date: page.date, status: "skipped" });
        continue;
      }
      const only = nextBatch(1);
      only.statements.push(upsertManual(page.date, page.manualDrinking!, now));
      only.written.push({ date: page.date, status: "updated" });
      continue;
    }
    const batch = nextBatch(5);
    // 飲酒が送られなかったページでも、その日だけ先に送られていた飲酒(または既存の値)は保つ
    const keptDrinking = page.drinking ?? (alone.has(page.date) ? { status: alone.get(page.date)!.status, note: alone.get(page.date)!.note } : null);
    batch.statements.push(env.DB.prepare(`INSERT INTO morning_pages (page_date,started_at,ended_at,minutes,place,chars,outfit_top,outfit_top_brand,outfit_middle,outfit_middle_brand,outfit_bottom,outfit_bottom_brand,
        yesterday,plan,notes,extracted,drinking_status,drinking_note,content_hash,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(page_date) DO UPDATE SET started_at=excluded.started_at,ended_at=excluded.ended_at,minutes=excluded.minutes,place=excluded.place,chars=excluded.chars,
        outfit_top=excluded.outfit_top,outfit_top_brand=excluded.outfit_top_brand,outfit_middle=excluded.outfit_middle,
        outfit_middle_brand=excluded.outfit_middle_brand,outfit_bottom=excluded.outfit_bottom,outfit_bottom_brand=excluded.outfit_bottom_brand,
        yesterday=excluded.yesterday,plan=excluded.plan,notes=excluded.notes,extracted=excluded.extracted,drinking_status=COALESCE(excluded.drinking_status,morning_pages.drinking_status),drinking_note=CASE WHEN excluded.drinking_status IS NULL THEN morning_pages.drinking_note ELSE excluded.drinking_note END,content_hash=excluded.content_hash,updated_at=excluded.updated_at`)
      .bind(page.date, page.startedAt, page.endedAt, page.minutes, page.place, page.chars, page.outfit.top.item, page.outfit.top.brand, page.outfit.middle.item, page.outfit.middle.brand,
        page.outfit.bottom.item, page.outfit.bottom.brand, JSON.stringify(page.yesterday), JSON.stringify(page.plan), JSON.stringify(page.notes),
        page.extracted ? 1 : 0, keptDrinking?.status ?? null, keptDrinking?.note ?? "", hash, now, now));
    // 習慣は、そのページの分を消して入れ直す(キーが減った送り直しでも古い行が残らない)
    batch.statements.push(env.DB.prepare("DELETE FROM morning_page_habits WHERE page_date = ?").bind(page.date));
    if (page.habits.length) {
      batch.statements.push(env.DB.prepare(`INSERT INTO morning_page_habits (page_date,habit,total,streak) VALUES ${page.habits.map(() => "(?,?,?,?)").join(",")}`)
        .bind(...page.habits.flatMap((habit) => [page.date, habit.key, habit.total, habit.streak])));
    }
    if (alone.has(page.date)) batch.statements.push(env.DB.prepare("DELETE FROM morning_drinking_days WHERE page_date = ?").bind(page.date));
    if (writeManual) batch.statements.push(upsertManual(page.date, page.manualDrinking!, now));
    batch.written.push({ date: page.date, status: stored.has(page.date) ? "updated" : "created" });
  }
  for (const { date, drinking, manual: isManual } of drinkingOnly) {
    if (isManual) {
      // 手で直した値は、ページの有無にかかわらず手動のテーブルへ(自動の値は書かない)
      if (!manualChanged(date, drinking)) {
        results.push({ date, status: "skipped" });
        continue;
      }
      const batch = nextBatch(1);
      batch.statements.push(upsertManual(date, drinking, now));
      batch.written.push({ date, status: manual.has(date) ? "updated" : "created" });
      continue;
    }
    const current = stored.has(date) ? storedDrinking.get(date) : alone.get(date);
    if (current && current.status === drinking.status && current.note === drinking.note) {
      results.push({ date, status: "skipped" });
      continue;
    }
    const batch = nextBatch(1);
    if (stored.has(date)) {
      // その日のページがある: 行は壊さず、飲酒の2列だけ更新する(content_hash は変えない)
      batch.statements.push(env.DB.prepare("UPDATE morning_pages SET drinking_status = ?, drinking_note = ?, updated_at = ? WHERE page_date = ?").bind(drinking.status, drinking.note, now, date));
    } else {
      batch.statements.push(env.DB.prepare(`INSERT INTO morning_drinking_days (page_date,status,note,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(page_date) DO UPDATE SET status=excluded.status,note=excluded.note,updated_at=excluded.updated_at`).bind(date, drinking.status, drinking.note, now));
    }
    batch.written.push({ date, status: stored.has(date) || alone.has(date) ? "updated" : "created" });
  }
  for (const { statements, written } of batches) {
    try {
      await env.DB.batch(statements);
      results.push(...written);
    } catch (error) {
      const message = error instanceof Error ? error.message : "保存に失敗しました。";
      results.push(...written.map((entry) => ({ date: entry.date, status: "error" as const, error: message })));
    }
  }
  return results.sort((a, b) => a.date.localeCompare(b.date));
}
