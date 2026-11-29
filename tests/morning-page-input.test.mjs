import { describe, expect, test } from "vitest";
import { canonicalContent, isPageDate, normalizeMorningPage } from "../app/lib/morning-page-input.ts";

const GOOD = {
  date: "2024-04-15", startedAt: "09:53", endedAt: "10:31", minutes: 38, place: "自宅", chars: 1301,
  yesterday: ["22時ごろに帰宅した", "  Perfect Days を\n観に行った  "], plan: ["洗濯物を干す"], notes: ["[気がかり] 木漏れ日のメタファー"], extracted: true,
};

describe("normalizeMorningPage", () => {
  test("accepts a full page and tidies whitespace in the lists", () => {
    const result = normalizeMorningPage(GOOD);
    expect(result.ok).toBe(true);
    expect(result.page.yesterday).toEqual(["22時ごろに帰宅した", "Perfect Days を 観に行った"]);
    expect(result.page).toMatchObject({ startedAt: "09:53", minutes: 38, place: "自宅", extracted: true });
  });

  test("a header-only page may leave everything else out", () => {
    const result = normalizeMorningPage({ date: "2026-02-03" });
    expect(result).toEqual({ ok: true, page: { date: "2026-02-03", startedAt: null, endedAt: null, minutes: null, place: "", chars: null, outfit: { top: { item: "", brand: "" }, middle: { item: "", brand: "" }, bottom: { item: "", brand: "" } }, yesterday: [], plan: [], notes: [], extracted: false, habits: [], drinking: null } });
  });

  test("reads the outfit as item and brand per layer, leaving what is missing empty", () => {
    const result = normalizeMorningPage({ ...GOOD, outfit: { top: { item: " ストライプシャツ ", brand: "UNIQLO" }, bottom: { item: "短パン" } } });
    expect(result.page.outfit).toEqual({ top: { item: "ストライプシャツ", brand: "UNIQLO" }, middle: { item: "", brand: "" }, bottom: { item: "短パン", brand: "" } });
    const bad = (outfit) => normalizeMorningPage({ ...GOOD, outfit });
    expect(bad("上:シャツ")).toMatchObject({ ok: false });
    expect(bad(["シャツ"])).toMatchObject({ ok: false });
    expect(bad({ top: "シャツ (UNIQLO)" })).toMatchObject({ ok: false });
    expect(bad({ top: { item: 1 } })).toMatchObject({ ok: false });
    expect(bad({ middle: { brand: "あ".repeat(101) } })).toMatchObject({ ok: false });
  });

  test("rejects each wrong field with the date kept for the report", () => {
    const bad = (patch) => normalizeMorningPage({ ...GOOD, ...patch });
    expect(bad({ date: "2026-02-30" })).toMatchObject({ ok: false });
    expect(bad({ startedAt: "9:53" })).toMatchObject({ ok: false, date: "2024-04-15" });
    expect(bad({ endedAt: "25:00" })).toMatchObject({ ok: false });
    expect(bad({ minutes: 1413 })).toMatchObject({ ok: false });
    expect(bad({ minutes: 3.5 })).toMatchObject({ ok: false });
    expect(bad({ chars: -1 })).toMatchObject({ ok: false });
    expect(bad({ place: "あ".repeat(101) })).toMatchObject({ ok: false });
    expect(bad({ yesterday: "文字列" })).toMatchObject({ ok: false });
    expect(bad({ plan: Array(17).fill("x") })).toMatchObject({ ok: false });
    expect(bad({ notes: ["あ".repeat(401)] })).toMatchObject({ ok: false });
    expect(bad({ notes: [1] })).toMatchObject({ ok: false });
    expect(bad({ extracted: "yes" })).toMatchObject({ ok: false });
    expect(normalizeMorningPage(null)).toMatchObject({ ok: false, date: "" });
  });

  test("the content key ignores the date, so the same page content on a re-send is the same", () => {
    const a = normalizeMorningPage(GOOD).page;
    const b = normalizeMorningPage({ ...GOOD, date: "2024-04-16" }).page;
    expect(canonicalContent(a)).toBe(canonicalContent(b));
    expect(canonicalContent(a)).not.toBe(canonicalContent({ ...a, plan: [] }));
    // 服装の無いページは、服装の列を足す前と同じ内容の鍵のまま(全件が updated にならない)
    expect(canonicalContent(a)).toBe(JSON.stringify([a.startedAt, a.endedAt, a.minutes, a.place, a.chars, a.yesterday, a.plan, a.notes, a.extracted]));
    expect(canonicalContent(a)).not.toBe(canonicalContent({ ...a, outfit: { top: { item: "", brand: "" }, middle: { item: "", brand: "" }, bottom: { item: "白デニム", brand: "UNIQLO" } } }));
  });

  test("isPageDate checks the calendar", () => {
    expect(isPageDate("2024-02-29")).toBe(true);
    expect(isPageDate("2025-02-29")).toBe(false);
    expect(isPageDate("2025-2-1")).toBe(false);
  });
});

describe("習慣と飲酒", () => {
  const habits = [{ key: "reading", total: 105, streak: 0 }, { key: "news", total: 40, streak: null }];
  test("習慣はキー順に並べ直し、飲酒は status と note を読む", () => {
    const result = normalizeMorningPage({ ...GOOD, habits, drinking: { status: "yes", note: " ビール2缶 " } });
    expect(result.page.habits).toEqual([{ key: "news", total: 40, streak: null }, { key: "reading", total: 105, streak: 0 }]);
    expect(result.page.drinking).toEqual({ status: "yes", note: "ビール2缶" });
    expect(normalizeMorningPage({ ...GOOD, habits: null, drinking: null }).page).toMatchObject({ habits: [], drinking: null });
  });

  test("不正な習慣・飲酒は弾く", () => {
    const bad = (patch) => normalizeMorningPage({ ...GOOD, ...patch }).ok;
    expect(bad({ habits: [{ key: "yoga", total: 1, streak: null }] })).toBe(false);
    expect(bad({ habits: [{ key: "news", total: -1, streak: null }] })).toBe(false);
    expect(bad({ habits: [{ key: "news", total: null, streak: null }] })).toBe(false);
    expect(bad({ habits: [{ key: "news", total: 1, streak: 1.5 }] })).toBe(false);
    expect(bad({ habits: [{ key: "news", total: 1 }, { key: "news", total: 2 }] })).toBe(false);
    expect(bad({ drinking: { status: "maybe" } })).toBe(false);
    expect(bad({ drinking: { status: "no", note: "あ".repeat(401) } })).toBe(false);
  });

  test("習慣・飲酒の無いページのハッシュは変わらず、あるページでは変わる", () => {
    const a = normalizeMorningPage(GOOD).page;
    const withHabits = normalizeMorningPage({ ...GOOD, habits }).page;
    expect(canonicalContent(a)).toBe(JSON.stringify([a.startedAt, a.endedAt, a.minutes, a.place, a.chars, a.yesterday, a.plan, a.notes, a.extracted]));
    expect(canonicalContent(withHabits)).not.toBe(canonicalContent(a));
    expect(canonicalContent({ ...a, drinking: { status: "no", note: "" } })).not.toBe(canonicalContent(a));
  });
});

describe("pageWritten: false (飲酒だけの日)", () => {
  test("accepts a date with only a drinking record", () => {
    const result = normalizeMorningPage({ date: "2026-08-11", pageWritten: false, drinking: { status: "yes", note: " 明け方まで\n飲んだ " } });
    expect(result).toEqual({ ok: true, drinkingOnly: { date: "2026-08-11", drinking: { status: "yes", note: "明け方まで 飲んだ" } } });
  });

  test("ignores the page fields, and needs a valid drinking", () => {
    expect(normalizeMorningPage({ ...GOOD, pageWritten: false, drinking: { status: "no" } })).toEqual({ ok: true, drinkingOnly: { date: GOOD.date, drinking: { status: "no", note: "" } } });
    for (const drinking of [undefined, null, { status: "maybe" }, { status: "no", note: "あ".repeat(401) }]) {
      expect(normalizeMorningPage({ date: "2026-08-11", pageWritten: false, drinking }).ok).toBe(false);
    }
    expect(normalizeMorningPage({ date: "2026-08-22", pageWritten: false, drinking: { status: "yes" } }).ok).toBe(true);
    expect(normalizeMorningPage({ date: "2026-02-30", pageWritten: false, drinking: { status: "yes" } }).ok).toBe(false);
  });

  test("pageWritten true or absent is the ordinary page, and anything else is refused", () => {
    expect(normalizeMorningPage({ ...GOOD, pageWritten: true }).page?.date).toBe(GOOD.date);
    expect(normalizeMorningPage(GOOD).page?.date).toBe(GOOD.date);
    expect(normalizeMorningPage({ ...GOOD, pageWritten: "no" }).ok).toBe(false);
  });
});

