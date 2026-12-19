import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { ensureSchema } from "@/db";
import { POST as ingestPost } from "@/app/api/morning-pages/route";
import { DELETE as manualDelete, PUT as manualPut } from "@/app/api/morning-pages/drinking/[date]/route";
import { DELETE as outfitDelete, PUT as outfitPut } from "@/app/api/morning-pages/outfit/[date]/route";
import { buildMorningModel } from "@/app/lib/morning-page-model";
import { morningPageView } from "@/app/lib/queries/morning-page";

// モーニングページの取り込みAPIと読み出し: 作成 → 同じ内容で skipped → 内容変更で updated → 不正な件の error と、
// Service Token 以外からの拒否、月ごとの集計・検索を、実際の(ephemeralな)D1で確かめる。
// 実際のページは個人的な内容を含むので、書式だけを写した架空の内容を使う。

const TODAY = "2026-11-27";

beforeAll(async () => {
  await ensureSchema({ seed: false });
});

const assertion = (payload: Record<string, unknown>) => {
  const part = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${part({ alg: "RS256", kid: "test" })}.${part(payload)}.signature`;
};
const SERVICE = { "cf-access-jwt-assertion": assertion({ common_name: "test-client.access", sub: "" }) };
const BROWSER = { "cf-access-jwt-assertion": assertion({ email: "someone@example.com", sub: "user" }) };

type Json = Record<string, unknown>;
type Result = { date: string; status: string; error?: string };

async function ingest(body: unknown, headers: Record<string, string> = SERVICE) {
  const response = await ingestPost(new Request("http://x/api/morning-pages", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
  return { response, body: (await response.json()) as Json & { results: Result[] } };
}

const page = (date: string, patch: Record<string, unknown> = {}) => ({
  date, startedAt: "08:00", endedAt: "08:40", minutes: 40, place: "自宅", chars: 2000,
  yesterday: ["図書館へ行った"], plan: ["ブログを書く"], notes: ["自転車のタイヤの空気が少ない"], extracted: true, ...patch,
});

describe("POST /api/morning-pages", () => {
  test("creates, then skips the same content, then updates a changed page", async () => {
    const first = await ingest({ pages: [page("2023-06-15"), page("2023-06-16")] });
    expect(first.response.status).toBe(200);
    expect(first.body).toMatchObject({ created: 2, updated: 0, skipped: 0, errors: 0 });

    const again = await ingest({ pages: [page("2023-06-15"), page("2023-06-16")] });
    expect(again.body).toMatchObject({ created: 0, updated: 0, skipped: 2 });

    const changed = await ingest({ pages: [page("2023-06-15", { notes: ["別の気がかり"] }), page("2023-06-16")] });
    expect(changed.body).toMatchObject({ created: 0, updated: 1, skipped: 1 });
  });

  test("stores the outfit, and changing only the outfit updates the page", async () => {
    const outfit = { top: { item: "ストライプシャツ", brand: "UNIQLO" }, middle: { item: "Tシャツ", brand: "WHITESVILLE" }, bottom: { item: "白デニム", brand: "UNIQLO" } };
    expect((await ingest({ pages: [page("2023-06-20")] })).body).toMatchObject({ created: 1 });
    expect((await ingest({ pages: [page("2023-06-20", { outfit })] })).body).toMatchObject({ updated: 1 });
    expect((await ingest({ pages: [page("2023-06-20", { outfit })] })).body).toMatchObject({ skipped: 1 });
    const row = await env.DB.prepare("SELECT outfit_top, outfit_top_brand, outfit_middle, outfit_middle_brand, outfit_bottom, outfit_bottom_brand FROM morning_pages WHERE page_date = ?").bind("2023-06-20").first();
    expect(row).toEqual({ outfit_top: "ストライプシャツ", outfit_top_brand: "UNIQLO", outfit_middle: "Tシャツ", outfit_middle_brand: "WHITESVILLE", outfit_bottom: "白デニム", outfit_bottom_brand: "UNIQLO" });
    // ブランドだけ変えても updated
    expect((await ingest({ pages: [page("2023-06-20", { outfit: { ...outfit, bottom: { item: "白デニム", brand: "Levi's" } } })] })).body).toMatchObject({ updated: 1 });
    await ingest({ pages: [page("2023-06-20", { outfit })] });
    const view = await morningPageView({ range: "month", anchor: "2023-06" }, "");
    expect(view.rows.find((r) => r.date === "2023-06-20")?.outfit).toEqual(outfit);
    expect(view.rows.find((r) => r.date === "2023-06-15")?.outfit).toBeNull();

    // 服装タブの集計: 同じ品名はブランドの大文字・小文字を揃えて数え、ブランドは上・中・下のどれかで着た日数
    await ingest({ pages: [page("2023-06-21", { outfit: { top: { item: "ストライプシャツ", brand: "uniqlo" }, middle: { item: "", brand: "" }, bottom: { item: "黒パンツ", brand: "GU" } } })] });
    const june = await morningPageView({ range: "month", anchor: "2023-06" }, "");
    expect(june.firstOutfitDate).toBe("2023-06-20");
    expect(june.outfitDays).toBe(2);
    expect(june.outfitItems.map((i) => [i.layer, i.item, i.brand.toUpperCase(), i.days, i.last])).toEqual(expect.arrayContaining([
      ["top", "ストライプシャツ", "UNIQLO", 2, "2023-06-21"],
      ["middle", "Tシャツ", "WHITESVILLE", 1, "2023-06-20"],
      ["bottom", "白デニム", "UNIQLO", 1, "2023-06-20"],
      ["bottom", "黒パンツ", "GU", 1, "2023-06-21"],
    ]));
    expect(june.outfitItems).toHaveLength(4);
    expect(june.outfitBrands.map((b) => [b.brand.toUpperCase(), b.days])).toEqual([["UNIQLO", 2], ["GU", 1], ["WHITESVILLE", 1]]);
    // 表示は、いちばん新しく着た日(6/21)の書き方
    expect(june.outfitBrands[0].brand).toBe("uniqlo");
    // 期間の外は数えない
    expect((await morningPageView({ range: "year", anchor: "2024" }, "")).outfitDays).toBe(0);
    expect((await morningPageView({ range: "all", anchor: null }, "")).outfitDays).toBe(2);
  });

  test("stores habits and drinking, replaces them on resend, and reads the range around a period", async () => {
    const habit = (key: string, total: number) => ({ key, total, streak: null });
    await ingest({ pages: [
      page("2022-10-31", { habits: [habit("reading", 10), habit("morning_page", 1)], drinking: { status: "yes", note: "ビール2缶" } }),
      page("2022-11-01", { habits: [habit("reading", 11), habit("morning_page", 2)], drinking: { status: "no", note: "" } }),
      page("2022-11-02", { habits: [habit("reading", 11), habit("morning_page", 3)] }),
      page("2022-12-05", { habits: [habit("reading", 14)] }),
    ] });
    // 同じ内容は skipped、習慣のキーが減った送り直しは updated で古い行が残らない
    expect((await ingest({ pages: [page("2022-11-02", { habits: [habit("reading", 11), habit("morning_page", 3)] })] })).body).toMatchObject({ skipped: 1 });
    expect((await ingest({ pages: [page("2022-11-02", { habits: [habit("reading", 11)] })] })).body).toMatchObject({ updated: 1 });
    const stored = await env.DB.prepare("SELECT habit FROM morning_page_habits WHERE page_date = ?").bind("2022-11-02").all();
    expect(stored.results).toEqual([{ habit: "reading" }]);

    // 月次は、直前のページ(10/31)から次のページ(12/05)までを読む
    const view = await morningPageView({ range: "month", anchor: "2022-11" }, "");
    expect(view.habits.filter((row) => row.habit === "reading").map((row) => row.date)).toEqual(["2022-10-31", "2022-11-01", "2022-11-02", "2022-12-05"]);
    expect(view.drinking).toEqual([{ date: "2022-11-01", status: "no", note: "" }]);
    const model = buildMorningModel(view, { range: "month", anchor: "2022-11" }, TODAY);
    const reading = model.habitStats.habits.find((entry) => entry.key === "reading")!;
    expect(reading.count).toBe(4);
    expect(reading.days).toMatchObject({ "2022-11-01": "none", "2022-11-02": "unknown" });
    expect(model.habitStats.drinking).toMatchObject({ yes: 0, judged: 1 });

    // 年次・全期間も読める
    expect((await morningPageView({ range: "year", anchor: "2022" }, "")).habits.length).toBeGreaterThan(0);
    expect((await morningPageView({ range: "all", anchor: null }, "")).habits.length).toBeGreaterThan(0);
  });

  test("an outfit-only day shows in the outfit tab only: not in pages, places, the calendar or the portal count", async () => {
    const outfit = { top: { item: "白シャツ", brand: "MB" }, middle: { item: "", brand: "" }, bottom: { item: "カーゴショーツ", brand: "UNIQLO" } };
    const only = (date: string) => ({ date, outfitOnly: true, outfit, startedAt: "08:00", place: "自宅", chars: 6, habits: [{ key: "morning_page", total: 9, streak: null }] });
    expect((await ingest({ pages: [page("2022-03-01"), only("2022-03-02")] })).body).toMatchObject({ created: 2, errors: 0 });
    expect((await ingest({ pages: [only("2022-03-02")] })).body).toMatchObject({ skipped: 1 });
    expect(await env.DB.prepare("SELECT started_at, place, chars, outfit_only FROM morning_pages WHERE page_date = ?").bind("2022-03-02").first()).toEqual({ started_at: null, place: "", chars: null, outfit_only: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM morning_page_habits WHERE page_date = ?").bind("2022-03-02").first()).toEqual({ n: 0 });

    const view = await morningPageView({ range: "month", anchor: "2022-03" }, "");
    expect(view.months.find((m) => m.month === "2022-03")?.pages).toBe(1);
    expect(view.monthPlaces.filter((m) => m.month === "2022-03")).toEqual([{ month: "2022-03", place: "自宅", pages: 1 }]);
    expect(view.outfitDays).toBe(1);
    expect(view.rows.find((r) => r.date === "2022-03-02")).toMatchObject({ outfitOnly: true, outfit });
    const model = buildMorningModel(view, { range: "month", anchor: "2022-03" }, TODAY);
    expect(model.figures.pages).toBe(1);
    expect(model.calendar.days.find((d) => d.date === "2022-03-02")?.written).toBe(false);
    expect(model.calendar.days.find((d) => d.date === "2022-03-01")?.written).toBe(true);

    // 普通のページが後から送られると、印は外れる
    expect((await ingest({ pages: [page("2022-03-02")] })).body).toMatchObject({ updated: 1 });
    expect(await env.DB.prepare("SELECT outfit_only FROM morning_pages WHERE page_date = ?").bind("2022-03-02").first()).toEqual({ outfit_only: 0 });
  });

  test("a day without a page keeps only its drinking, and does not count as a written page", async () => {
    const drink = (date: string, status: string, note = "") => ({ date, pageWritten: false, drinking: { status, note } });
    const saved = await ingest({ pages: [page("2021-08-10"), drink("2021-08-11", "yes", "明け方まで飲んだ"), page("2021-08-12"), drink("2021-08-13", "no")] });
    expect(saved.body).toMatchObject({ created: 4, errors: 0 });
    // 同じ内容は skipped
    expect((await ingest({ pages: [drink("2021-08-11", "yes", "明け方まで飲んだ")] })).body).toMatchObject({ skipped: 1 });

    const view = await morningPageView({ range: "month", anchor: "2021-08" }, "");
    expect(view.rows.map((row) => row.date)).toEqual(["2021-08-10", "2021-08-12"]);
    expect(view.months.find((m) => m.month === "2021-08")?.pages).toBe(2);
    expect(view.drinking).toEqual([{ date: "2021-08-11", status: "yes", note: "明け方まで飲んだ" }, { date: "2021-08-13", status: "no", note: "" }]);
    const model = buildMorningModel(view, { range: "month", anchor: "2021-08" }, TODAY);
    const day = model.calendar.days.find((d) => d.date === "2021-08-11")!;
    expect(day.written).toBe(false);
    expect(day.drinking).toMatchObject({ status: "yes" });
    expect(model.habitStats.drinking).toMatchObject({ yes: 1, judged: 2 });
    expect(model.habitStats.habits.find((h) => h.key === "morning_page")!.days["2021-08-11"]).toBe("none");
    // 年次・全期間にも出る
    expect((await morningPageView({ range: "year", anchor: "2021" }, "")).drinking).toHaveLength(2);
    expect((await morningPageView({ range: "all", anchor: null }, "")).drinking.map((row) => row.date)).toEqual(expect.arrayContaining(["2021-08-11", "2021-08-13"]));

    // 後からページが送られると通常の行になり、飲酒の値は保たれる(重複しない)
    expect((await ingest({ pages: [page("2021-08-11")] })).body).toMatchObject({ created: 1 });
    const after = await morningPageView({ range: "month", anchor: "2021-08" }, "");
    expect(after.rows.map((row) => row.date)).toContain("2021-08-11");
    expect(after.drinking.filter((row) => row.date === "2021-08-11")).toEqual([{ date: "2021-08-11", status: "yes", note: "明け方まで飲んだ" }]);
    expect((await ingest({ pages: [page("2021-08-11")] })).body).toMatchObject({ skipped: 1 });

    // ページのある日に pageWritten:false が来ても、行は壊さず飲酒だけ更新する
    expect((await ingest({ pages: [drink("2021-08-10", "yes", "ワイン")] })).body).toMatchObject({ updated: 1 });
    const row = await env.DB.prepare("SELECT minutes, place, drinking_status, drinking_note FROM morning_pages WHERE page_date = ?").bind("2021-08-10").first();
    expect(row).toEqual({ minutes: 40, place: "自宅", drinking_status: "yes", drinking_note: "ワイン" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM morning_drinking_days WHERE page_date = ?").bind("2021-08-10").first()).toEqual({ n: 0 });
  });

  test("a bad page is that page's error only, and a duplicate date in one request is refused", async () => {
    const { response, body } = await ingest({ pages: [page("2023-07-01"), { ...page("2023-07-02"), minutes: 5000 }, page("2023-07-01")] });
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ created: 1, errors: 2 });
    expect(body.results.filter((r) => r.status === "error").map((r) => r.date).sort()).toEqual(["2023-07-01", "2023-07-02"]);
  });

  test("rejects an empty or oversized request and every caller that is not a service token", async () => {
    expect((await ingest({ pages: [] })).response.status).toBe(400);
    expect((await ingest({})).response.status).toBe(400);
    expect((await ingest({ pages: Array.from({ length: 51 }, (_, i) => page(`2023-08-${String((i % 28) + 1).padStart(2, "0")}`)) })).response.status).toBe(400);
    for (const headers of [{}, BROWSER, { "cf-access-jwt-assertion": "not-a-jwt" }]) {
      expect((await ingest({ pages: [page("2023-09-01")] }, headers)).response.status).toBe(403);
    }
  });
});

describe("morningPageView + buildMorningModel", () => {
  test("opens the newest month by default, aggregates every month, and searches all of them", async () => {
    await ingest({ pages: [
      page("2024-02-10", { minutes: 30, chars: 1000, notes: ["引っ越しの手続きが心配"] }),
      page("2024-02-11", { minutes: 50, chars: 3000, extracted: false, yesterday: [], plan: [], notes: [] }),
      page("2024-03-01", { place: "ホテル(Hi Hotel Bangkok)", minutes: null, chars: null, plan: ["引っ越し先を探す"], notes: [] }),
    ] });

    const open = (month: string | null, q = "") => morningPageView({ range: "month", anchor: month }, q).then((view) => buildMorningModel(view, { range: "month", anchor: month }, TODAY));
    const latest = await open(null);
    expect(latest.anchor).toBe("2024-03");
    expect(latest.days.map((d) => d.date)).toEqual(["2024-03-01"]);
    expect(latest.days[0]).toMatchObject({ minutes: null, chars: null, place: "ホテル(Hi Hotel Bangkok)" });

    const feb = await open("2024-02");
    expect(feb.figures).toMatchObject({ pages: 2, days: 29, avgMinutes: 40, avgChars: 2000 });
    expect(feb.places.map((p) => [p.label, p.count])).toEqual([["自宅", 2]]);

    // 年次は月の行を読まず、月ごとの集計から作る(3月は所要時間・文字数が分からないので平均に入らない)
    const yearView = await morningPageView({ range: "year", anchor: "2024" }, "");
    expect(yearView.rows).toEqual([]);
    const year = buildMorningModel(yearView, { range: "year", anchor: "2024" }, TODAY);
    expect(year.figures).toMatchObject({ pages: 3, avgMinutes: 40, avgChars: 2000 });
    expect(year.trend.map((t) => [t.month, t.pages])).toEqual([["2024-02", 2], ["2024-03", 1]]);

    const found = await open("2024-03", "引っ越し");
    expect(found.search?.hits.map((h) => [h.date, h.kind]).sort()).toEqual([["2024-02-10", "notes"], ["2024-03-01", "plan"]]);
    // LIKE の特殊文字は文字として探す(% や _ で全件にならない)
    expect((await morningPageView({ range: "month", anchor: "2024-03" }, "100%")).search?.hits).toEqual([]);
    expect((await morningPageView({ range: "all", anchor: null }, "_")).search?.hits).toEqual([]);
  });
});

// 日報のある期間のページはヘッダーだけ。日報 D の6節目の予定はページ D、PCの外の活動と気がかりはページ D+1 に付く
const reflection = (concern: string) => `## 6. 予定と振り返り

> モーニングページ: 当日朝の予定・翌朝の振り返り

### 予定と実績

| 予定 | 結果 | 状態 |
|---|---|---|
| 牛乳を買う | 買った | 済 |
| （予定になし）動画視聴 | 夜に見た | 予定外 |

### PCの外の活動

| 時刻 | 活動 | 種類 |
|---|---|---|
| 12:30頃 | 昼食（外食） | 食事 |

### 気になったこと・持ち越し

- [持ち越し] メルマガの続きを読む
- [気がかり] ${concern}
`;

async function seedReport(date: string, markdown: string) {
  await env.DB.prepare(`INSERT OR REPLACE INTO daily_reports (report_date, markdown, sha256, parser_version, parse_status, created_at, updated_at, reflection)
    VALUES (?1, '', ?1, 1, 'ok', '', '', ?2)`).bind(date, markdown).run();
}

describe("pages in the daily report period are filled from the report's reflection", () => {
  test("plans go to the same day, activities and concerns to the next morning, and search finds the report's concerns", async () => {
    await ingest({ pages: [
      page("2026-03-10", { extracted: false, yesterday: [], plan: [], notes: [], place: "7F-中庭" }),
      page("2026-03-11", { extracted: false, yesterday: [], plan: [], notes: [], place: "自宅(co-working)" }),
    ] });
    await seedReport("2026-03-10", reflection("タイヤの空気が少ない"));
    await seedReport("2026-02-28", reflection("前の月の気がかり"));

    const march = buildMorningModel(await morningPageView({ range: "month", anchor: "2026-03" }, ""), { range: "month", anchor: "2026-03" }, TODAY);
    const [first, second] = march.days;
    expect(first).toMatchObject({ date: "2026-03-10", plan: ["牛乳を買う"], yesterday: [], notes: [], source: "report" });
    expect(second).toMatchObject({ date: "2026-03-11", plan: [], yesterday: ["12:30頃 昼食（外食）"], notes: ["タイヤの空気が少ない"], source: "report" });
    // 「7F-中庭」と「自宅(co-working)」は、どちらも共用スペース
    expect(march.places.map((p) => [p.label, p.count])).toEqual([["共用スペース", 2]]);

    const found = buildMorningModel(await morningPageView({ range: "all", anchor: null }, "タイヤ"), { range: "all", anchor: null }, TODAY);
    expect(found.search?.hits).toContainEqual({ date: "2026-03-11", kind: "notes", text: "タイヤの空気が少ない" });
  });
});

// 画面で手で直した飲酒(morning_drinking_manual)。自動の判定とは別に持ち、画面では優先し、送り直しでは消えない。
describe("manual drinking", () => {
  const put = (date: string, body: unknown, headers: Record<string, string> = BROWSER) =>
    manualPut(new Request(`http://x/api/morning-pages/drinking/${date}`, { method: "PUT", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ date }) });
  const del = (date: string) => manualDelete(new Request(`http://x/api/morning-pages/drinking/${date}`, { method: "DELETE", headers: BROWSER }), { params: Promise.resolve({ date }) });
  const manualRow = (date: string) => env.DB.prepare("SELECT status, note FROM morning_drinking_manual WHERE page_date = ?").bind(date).first();
  const month = async (anchor: string) => {
    const view = await morningPageView({ range: "month", anchor }, "");
    return { view, model: buildMorningModel(view, { range: "month", anchor }, TODAY) };
  };

  test("PUT validates the date and body, and stores the value without touching the page", async () => {
    await ingest({ pages: [page("2020-03-10", { drinking: { status: "yes", note: "ビール" } })] });
    const before = await env.DB.prepare("SELECT content_hash, drinking_status, drinking_note, updated_at FROM morning_pages WHERE page_date = ?").bind("2020-03-10").first();

    for (const date of ["2020-02-30", "2020-3-1", "abc"]) expect((await put(date, { status: "yes", note: "" })).status).toBe(400);
    for (const body of [{ status: "maybe" }, { note: "x" }, { status: "yes", note: "あ".repeat(401) }, "not json", null]) expect((await put("2020-03-10", body)).status).toBe(400);
    expect(await manualRow("2020-03-10")).toBeNull();

    const ok = await put("2020-03-10", { status: "no", note: " 誤判定 " });
    expect(ok.status).toBe(200);
    expect(await manualRow("2020-03-10")).toEqual({ status: "no", note: "誤判定" });
    expect(await env.DB.prepare("SELECT content_hash, drinking_status, drinking_note, updated_at FROM morning_pages WHERE page_date = ?").bind("2020-03-10").first()).toEqual(before);
    // 上書きもできる
    await put("2020-03-10", { status: "yes", note: "" });
    expect(await manualRow("2020-03-10")).toEqual({ status: "yes", note: "" });
    expect((await del("2020-03-10")).status).toBe(200);
    expect((await del("2020-02-30")).status).toBe(400);
  });

  test("the manual value replaces the automatic one in the view, survives a resend, and DELETE brings the automatic one back", async () => {
    const auto = page("2020-04-05", { drinking: { status: "yes", note: "ワインの話" } });
    await ingest({ pages: [auto, page("2020-04-06"), page("2020-04-08", { drinking: { status: "no", note: "" } })] });
    expect((await put("2020-04-05", { status: "no", note: "話だけだった" })).status).toBe(200);

    let { view, model } = await month("2020-04");
    expect(view.drinking).toEqual([
      { date: "2020-04-05", status: "no", note: "話だけだった", manual: true, auto: { status: "yes", note: "ワインの話" } },
      { date: "2020-04-08", status: "no", note: "" },
    ]);
    expect(model.habitStats.drinking).toMatchObject({ yes: 0, judged: 2 });
    expect(model.calendar.days.find((d) => d.date === "2020-04-05")!.drinking).toMatchObject({ status: "no", manual: true, auto: { status: "yes", note: "ワインの話" } });

    // 自動の値の送り直し(同じ内容も、内容が変わったものも)で、手動の値は消えない
    expect((await ingest({ pages: [auto] })).body).toMatchObject({ skipped: 1 });
    expect((await ingest({ pages: [{ ...auto, drinking: { status: "yes", note: "ワインを飲んだ" } }] })).body).toMatchObject({ updated: 1 });
    expect((await ingest({ pages: [{ date: "2020-04-05", pageWritten: false, drinking: { status: "yes", note: "別の判定" } }] })).body).toMatchObject({ updated: 1 });
    expect(await manualRow("2020-04-05")).toEqual({ status: "no", note: "話だけだった" });
    ({ view, model } = await month("2020-04"));
    expect(view.drinking[0]).toMatchObject({ date: "2020-04-05", status: "no", manual: true, auto: { status: "yes", note: "別の判定" } });
    expect(model.habitStats.drinking).toMatchObject({ yes: 0, judged: 2 });

    // 年次・全期間にも反映される
    expect((await morningPageView({ range: "year", anchor: "2020" }, "")).drinking.find((row) => row.date === "2020-04-05")).toMatchObject({ manual: true });
    expect((await morningPageView({ range: "all", anchor: null }, "")).drinking.find((row) => row.date === "2020-04-05")).toMatchObject({ manual: true });

    // DELETE で自動の判定に戻る(削除しても自動の値は残っている)
    expect(await (await del("2020-04-05")).json()).toMatchObject({ ok: true, deleted: true });
    expect(await (await del("2020-04-05")).json()).toMatchObject({ deleted: false });
    ({ view, model } = await month("2020-04"));
    expect(view.drinking[0]).toEqual({ date: "2020-04-05", status: "yes", note: "別の判定" });
    expect(model.habitStats.drinking).toMatchObject({ yes: 1, judged: 2 });
  });

  test("a day with no page or no automatic judgement can be decided by hand, and then counts as judged", async () => {
    await ingest({ pages: [page("2020-05-01"), page("2020-05-20")] });
    expect((await month("2020-05")).model.habitStats.drinking).toMatchObject({ yes: 0, judged: 0 });
    await put("2020-05-10", { status: "yes", note: "友人と" }); // ページの無い日
    await put("2020-05-01", { status: "no", note: "" }); // ページはあるが判定の無い日
    const { view, model } = await month("2020-05");
    expect(view.rows.map((row) => row.date)).toEqual(["2020-05-01", "2020-05-20"]); // ページの数は増えない
    expect(model.habitStats.drinking).toMatchObject({ yes: 1, judged: 2 });
    expect(model.calendar.days.find((d) => d.date === "2020-05-10")!.drinking).toMatchObject({ status: "yes", note: "友人と", manual: true, auto: null });
    expect(model.habitStats.habits.find((h) => h.key === "morning_page")!.days["2020-05-10"]).toBe("none");
    await del("2020-05-10");
    await del("2020-05-01");
    expect((await month("2020-05")).model.habitStats.drinking).toMatchObject({ yes: 0, judged: 0 });
  });

  test("POST with drinking.manual: true stores a manual value only, for a written page and for a day without one", async () => {
    const result = await ingest({ pages: [
      page("2020-06-02", { drinking: { status: "yes", note: "手で直した", manual: true } }),
      { date: "2020-06-03", pageWritten: false, drinking: { status: "no", note: "飲んでいない", manual: true } },
    ] });
    expect(result.body).toMatchObject({ created: 2, errors: 0 });
    expect(await manualRow("2020-06-02")).toEqual({ status: "yes", note: "手で直した" });
    expect(await manualRow("2020-06-03")).toEqual({ status: "no", note: "飲んでいない" });
    // 自動の値としては書かない
    expect(await env.DB.prepare("SELECT drinking_status FROM morning_pages WHERE page_date = ?").bind("2020-06-02").first()).toEqual({ drinking_status: null });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM morning_drinking_days WHERE page_date = ?").bind("2020-06-03").first()).toEqual({ n: 0 });

    // 同じ内容は skipped、手動の値だけ変えると updated
    const again = [page("2020-06-02", { drinking: { status: "yes", note: "手で直した", manual: true } }), { date: "2020-06-03", pageWritten: false, drinking: { status: "no", note: "飲んでいない", manual: true } }];
    expect((await ingest({ pages: again })).body).toMatchObject({ skipped: 2 });
    expect((await ingest({ pages: [page("2020-06-02", { drinking: { status: "no", note: "やはり", manual: true } })] })).body).toMatchObject({ updated: 1 });
    expect(await manualRow("2020-06-02")).toEqual({ status: "no", note: "やはり" });
    expect((await ingest({ pages: [{ date: "2020-06-03", pageWritten: false, drinking: { status: "yes", note: "", manual: true } }] })).body).toMatchObject({ updated: 1 });

    // manual の無い送信は、手動の値を上書きしない(自動の値は自動の列へ)
    await ingest({ pages: [page("2020-06-02", { drinking: { status: "yes", note: "自動" } }), { date: "2020-06-03", pageWritten: false, drinking: { status: "no", note: "自動" } }] });
    expect(await manualRow("2020-06-02")).toEqual({ status: "no", note: "やはり" });
    expect(await manualRow("2020-06-03")).toEqual({ status: "yes", note: "" });
    const { view } = await month("2020-06");
    expect(view.drinking).toEqual([
      { date: "2020-06-02", status: "no", note: "やはり", manual: true, auto: { status: "yes", note: "自動" } },
      { date: "2020-06-03", status: "yes", note: "", manual: true, auto: { status: "no", note: "自動" } },
    ]);
    // manual が真偽値でない件はその件のエラー
    expect((await ingest({ pages: [{ date: "2020-06-04", pageWritten: false, drinking: { status: "yes", manual: "yes" } }] })).body).toMatchObject({ errors: 1 });
  });
});

// 画面で手で直した服装(morning_outfit_manual)。送られた値とは別に持ち、画面では優先し、送り直しでは消えない。
describe("PUT /api/morning-pages/outfit/:date", () => {
  const DATE = "2021-03-05";
  const context = (date: string) => ({ params: Promise.resolve({ date }) });
  const layer = (item: string, brand = "") => ({ item, brand });
  const put = (date: string, body: unknown) => outfitPut(new Request("http://x/api/morning-pages/outfit/" + date, { method: "PUT", body: JSON.stringify(body) }), context(date));
  const sent = { top: layer("シャツ", "アルファ"), middle: layer("Tシャツ", "ベータ"), bottom: layer("デニム", "アルファ") };
  const read = async () => {
    const view = await morningPageView({ range: "month", anchor: "2021-03" }, "");
    return { view, row: view.rows.find((row) => row.date === DATE)! };
  };

  test("overrides the sent value on screen and in totals, survives a resend, and can be reverted", async () => {
    await ingest({ pages: [page(DATE, { outfit: sent })] });
    expect((await put(DATE, { ...sent, top: layer("ポロシャツ", "ガンマ"), middle: layer("") })).status).toBe(200);

    const { view, row } = await read();
    expect(row.outfit).toEqual({ top: layer("ポロシャツ", "ガンマ"), middle: layer(""), bottom: sent.bottom });
    expect(row.outfitManual).toBe(true);
    expect(view.outfitBrands.map((brand) => brand.brand).sort()).toEqual(["アルファ", "ガンマ"]);
    expect(view.outfitItems.map((item) => item.item).sort()).toEqual(["デニム", "ポロシャツ"]);

    // ページの内容を変えて送り直しても、手で直した段は残る
    await ingest({ pages: [page(DATE, { outfit: sent, notes: ["別の気がかり"] })] });
    expect((await read()).row.outfit!.top).toEqual(layer("ポロシャツ", "ガンマ"));

    expect((await outfitDelete(new Request("http://x", { method: "DELETE" }), context(DATE))).status).toBe(200);
    const reverted = (await read()).row;
    expect(reverted.outfit).toEqual(sent);
    expect(reverted.outfitManual).toBe(false);
  });

  test("rejects a partial body and a day without a page", async () => {
    expect((await put(DATE, { top: layer("シャツ") })).status).toBe(400);
    expect((await put("2021-03-06", sent)).status).toBe(404);
  });
});
