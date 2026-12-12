import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  buildProgramsFilter, formatPostedAt, isWatchCompleted, KIND_CONDITIONS, programCountsSql, matchWatched, watchedKey, parseKind, parseSort, parseWatch, programsOrderBy, resolveThumbnails, thumbnailSourceUrl, toProgram, MAX_PAGE, PAGE_SIZE,
} from "../app/lib/openchat-query.ts";
import { likePattern } from "../app/lib/sql-text.ts";

// vinextの静的解析は searchParams の読み取りだけでは動的ページと判定しない(実機で確認:
// ビルドが app/chikirin/page.tsx を "?"(未分類)にし、SSRのISRキャッシュがパス名だけで
// 作られるため、/chikirin?page=2 のような検索パラメータ違いのURLで、別のページの内容
// (キャッシュ済みの既定表示)を返すことがあった)。force-dynamic を明示して、このページを
// 常にキャッシュさせないようにしている。この指定がうっかり消えるのを防ぐための回帰テスト。
test("app/chikirin/page.tsx is explicitly marked force-dynamic (searchParams-driven SSR must never be page-cached)", () => {
  const path = fileURLToPath(new URL("../app/chikirin/page.tsx", import.meta.url));
  const source = readFileSync(path, "utf8");
  expect(source).toMatch(/export const dynamic\s*=\s*["']force-dynamic["']/);
});

describe("buildProgramsFilter", () => {
  test("default view (all): every thread, never deleted, with no involvement condition", () => {
    const f = buildProgramsFilter({});
    expect(f.where).toContain("n.deleted_at IS NULL");
    expect(f.where).not.toContain("author_is_target");
    expect(f.where).not.toContain("target_comment_count");
    expect(f.limit).toBe(PAGE_SIZE);
  });

  test("kind narrows the view", () => {
    expect(buildProgramsFilter({ kind: "thread" }).where).toContain("n.author_is_target = 1");
    expect(buildProgramsFilter({ kind: "thread" }).where).not.toContain("target_comment_count");
    expect(buildProgramsFilter({ kind: "comment" }).where).toContain("n.target_comment_count > 0");
    expect(buildProgramsFilter({ kind: "involved" }).where).toContain("(n.author_is_target = 1 OR n.target_comment_count > 0)");
    expect(buildProgramsFilter({ kind: "none" }).where).toContain("n.author_is_target = 0 AND n.target_comment_count = 0");
    expect(parseKind("weird")).toBe("all");
  });

  test("the count strip's SQL counts every kind with the same conditions the list filters by (one query, whole room, not deleted)", () => {
    const sql = programCountsSql();
    expect(Object.keys(KIND_CONDITIONS).sort()).toEqual(["comment", "involved", "none", "thread"]);
    for (const [kind, condition] of Object.entries(KIND_CONDITIONS)) {
      expect(buildProgramsFilter({ kind }).where).toContain(condition);
      expect(sql).toContain(`CASE WHEN ${condition} THEN 1 ELSE 0 END), 0) AS ${kind}`);
    }
    expect(sql).toContain("COUNT(*) AS all_count");
    expect(sql).toContain("WHERE n.room = ? AND n.deleted_at IS NULL");
    expect(sql).not.toContain("LIKE");   // 検索は件数に関係しない
  });

  test("search looks only at what the screen shows: every thread's body, the target's own comments and the edited programme info", () => {
    const f = buildProgramsFilter({ q: "鉄道" });
    expect(f.values.filter((v) => v === "%鉄道%")).toHaveLength(5);      // 本文・ちきりんのコメント・放送局・番組名・番組タイトル
    // 画面に出ないOCRの値(1行目・リンクカードの題名)は探さない(顔アイコンの誤読で、画面に無い文字がヒットしていた)
    expect(f.where).not.toContain("program_title");
    expect(f.where).not.toContain("link_title");
    expect(f.where).toContain("m.program_name LIKE");
    expect(f.where).toContain("c.is_target = 1");
    // 全スレッドの本文は探すが、ほかの人のコメント本文を直接探す条件は無い
    expect(f.where).toContain("n.body_text LIKE");
    expect(f.where).not.toContain("author_is_target");
    expect(f.where.match(/body_text LIKE/g)).toHaveLength(2);
    expect(f.where).toContain("openchat_note_meta");                       // 編集した放送局・番組名・番組タイトルも探す
  });

  test("search terms are escaped and cut to D1's 50-byte LIKE limit", () => {
    expect(likePattern("100%_\\")).toBe("%100\\%\\_\\\\%");
    const long = likePattern("あ".repeat(40));
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(50);
  });

  test("page becomes an offset; broken or out-of-range pages fall back safely", () => {
    expect(buildProgramsFilter({}).offset).toBe(0);
    expect(buildProgramsFilter({ page: 3 }).offset).toBe(2 * PAGE_SIZE);
    expect(buildProgramsFilter({ page: "2", limit: 10 })).toMatchObject({ page: 2, offset: 10, limit: 10 });
    for (const bad of [0, -4, "abc", null, undefined, NaN]) expect(buildProgramsFilter({ page: bad }).page).toBe(1);
    expect(buildProgramsFilter({ page: 10 ** 9 }).page).toBe(MAX_PAGE);
    expect(buildProgramsFilter({ q: "鉄道", page: 2 }).where).not.toContain("OFFSET");   // OFFSET は値として渡す
  });

  test("limit is clamped", () => {
    expect(buildProgramsFilter({ limit: 999 }).limit).toBe(50);
    expect(buildProgramsFilter({ limit: -5 }).limit).toBe(PAGE_SIZE);
  });
});

describe("sort", () => {
  test("posted is the default; unknown values fall back to it", () => {
    expect(parseSort(undefined)).toBe("posted");
    expect(parseSort("weird")).toBe("posted");
    expect(parseSort("latest")).toBe("latest");
    expect(buildProgramsFilter({}).sort).toBe("posted");
    expect(buildProgramsFilter({ sort: "latest" }).sort).toBe("latest");
  });

  test("latest orders by the newest chikirin post, threads without one last", () => {
    expect(programsOrderBy("posted")).toBe("ORDER BY n.posted_at DESC, n.id ASC");
    const sql = programsOrderBy("latest");
    expect(sql).toContain("MAX(c.posted_at)");
    expect(sql).toContain("c.is_target = 1");
    expect(sql).toContain("IS NULL");
    expect(sql).toMatch(/DESC, n\.posted_at DESC, n\.id ASC$/);
  });
});

describe("toProgram", () => {
  const noteRow = (over = {}) => ({ id: "n1", author_name: "参加者B", author_is_target: 0, program_title: "8/23放送 NHKスペシャル", link_title: "地球超解析", link_url: "https://www.nhk-ondemand.jp/x",
    body_text: "他の人が書いた本文", posted_at: "2026-09-21T06:47:00Z", posted_at_precision: "exact", comment_count: 8, last_checked_at: "2026-09-24T03:00:00Z", ...over });

  test("another person's note: its body is returned as the programme info, and only the target's comments", () => {
    const p = toProgram(noteRow(), [
      { id: "c1", body_text: "私もこれ観ました", posted_at: "2026-09-21T07:15:00Z", posted_at_precision: "exact", is_target: 1 },
      { id: "c2", body_text: "補足", posted_at: "2026-09-21T09:00:00Z", posted_at_precision: "approx_hour", is_target: 1 },
    ]);
    expect(p.noteByTarget).toBe(false);
    expect(p.targetBody).toBeNull();
    expect(p.noteBody).toBe("他の人が書いた本文");
    expect(p.involvement).toBe("comment");
    expect(p.targetComments.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(p.latestAt).toBe("2026-09-21T09:00:00Z");                    // ちきりんの最新のコメント
    expect(p.latestPrecision).toBe("approx_hour");
  });

  test("the target's own thread includes the body, and her comments on it", () => {
    const p = toProgram(noteRow({ author_is_target: 1, author_name: "ちきりん", body_text: "報道特集の本文" }), [
      { id: "c1", body_text: "自分で補足", posted_at: "2026-09-21T09:00:00Z", posted_at_precision: "exact", is_target: 1 },
    ]);
    expect(p.noteByTarget).toBe(true);
    expect(p.targetBody).toBe("報道特集の本文");
    expect(p.noteBody).toBe("報道特集の本文");
    expect(p.involvement).toBe("thread");
    expect(p.latestAt).toBe("2026-09-21T09:00:00Z");
    expect(p.targetComments).toHaveLength(1);
  });

  test("a note the target has nothing to do with: still returns the body, but no involvement and no latest date", () => {
    const p = toProgram(noteRow(), []);
    expect(p.involvement).toBe("none");
    expect(p.noteBody).toBe("他の人が書いた本文");
    expect(p.targetComments).toEqual([]);
    expect(p.latestAt).toBe("");
    expect(p.latestPrecision).toBe("");
  });

  test("a non-target comment row passed in by mistake is never returned", () => {
    const p = toProgram(noteRow(), [{ id: "x", body_text: "他人", posted_at: "2026-09-21T09:00:00Z", posted_at_precision: "exact", is_target: 0 }]);
    expect(p.targetComments).toEqual([]);
    expect(p.involvement).toBe("none");
  });
});

describe("formatPostedAt", () => {
  test("shows Japan time", () => {
    expect(formatPostedAt("2026-09-23T12:46:00Z")).toBe("09.23 21:46");
    expect(formatPostedAt("2026-09-23T16:00:00Z")).toBe("09.24 01:00");
    expect(formatPostedAt("nope")).toBe("");
  });
});

describe("resolveThumbnails (一覧のサムネイル)", () => {
  const meta = (urls) => ({ broadcaster: "", programName: "", episodeTitle: "", links: urls.map((url) => ({ url, label: "" })) });
  const nhk = "https://www.web.nhk/tv/an/gendai/pl/series-tep-R7Y6NGLJ6G/ep/4NQ2YJ3V5J";

  test("探すリンクは、編集したリンクの1件目、無ければノートのリンクカード", () => {
    expect(thumbnailSourceUrl({ meta: meta([nhk, "https://example.com/b"]), linkUrl: "https://example.com/card" })).toBe(nhk);
    expect(thumbnailSourceUrl({ meta: meta([]), linkUrl: "https://example.com/card" })).toBe("https://example.com/card");
  });

  test("YouTubeはリンクから決め、保存済みはそのまま使い、無いものは空", () => {
    const programs = [
      { noteId: "yt", meta: meta(["https://www.youtube.com/watch?v=dQw4w9WgXcQ"]), linkUrl: "" },
      { noteId: "stored", meta: meta([nhk]), linkUrl: "" },
      { noteId: "new", meta: meta([]), linkUrl: "https://example.com/card" },
      { noteId: "nolink", meta: meta([]), linkUrl: "" },
    ];
    const cached = new Map([["stored", { source_url: nhk, thumbnail_url: "https://img/a.jpg" }]]);
    const t = resolveThumbnails(programs, cached);
    expect(t.get("yt")).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg");
    expect(t.get("stored")).toBe("https://img/a.jpg");
    expect(t.has("new")).toBe(false);
    expect(t.has("nolink")).toBe(false);
  });

  test("探したリンクが今のリンクと違う保存(OCRの誤りを手で直した後など)は、古い画像なので使わない", () => {
    const cached = new Map([["n", { source_url: "https://example.com/misread", thumbnail_url: "https://img/old.jpg" }]]);
    expect(resolveThumbnails([{ noteId: "n", meta: meta([nhk]), linkUrl: "" }], cached).has("n")).toBe(false);
  });
});

describe("視聴での絞り込み", () => {
  test("watch は unwatched だけを受け付け、それ以外は all", () => {
    expect(parseWatch("unwatched")).toBe("unwatched");
    expect(parseWatch("weird")).toBe("all");
    expect(parseWatch(undefined)).toBe("all");
    expect(buildProgramsFilter({ watch: "unwatched" }).watch).toBe("unwatched");
    expect(buildProgramsFilter({}).watch).toBe("all");
  });
});

describe("matchWatched", () => {
  const program = (noteId, episodeTitle, links, linkUrl = "") => ({ noteId, linkUrl, meta: { broadcaster: "", programName: "", episodeTitle, links: links.map((url) => ({ url, label: "" })) } });
  const row = (canonicalUrl, itemId, title, status = "backlog", watchedOn = null) => ({ canonicalUrl, url: canonicalUrl, itemId, title, status, watchedOn });
  const INDEX = "https://bs.tbs.co.jp/houdou1930/archives/index.html";

  test("a URL held by one item matches by URL alone, whatever the episode title says", () => {
    const watched = matchWatched([program("n1", "", ["https://example.com/ep1"])], [row("https://example.com/ep1", "i1", "別の題名", "completed", "2026-01-02")]);
    expect(watched[watchedKey("n1", "https://example.com/ep1")]).toMatchObject({ count: 1, status: "completed", watchedOn: "2026-01-02", title: "別の題名" });
  });

  test("a URL shared by many items (a program index page) matches only the item with the same episode title", () => {
    const rows = [row(INDEX, "i1", "サイバー攻撃急増の裏側 先端ＡＩが日本を狙う？"), row(INDEX, "i2", "別の回"), row(INDEX, "i3", "さらに別の回")];
    const watched = matchWatched([program("n1", "サイバー攻撃急増の裏側先端AIが日本を狙う?", [INDEX])], rows);
    expect(watched[watchedKey("n1", INDEX)]).toMatchObject({ count: 1, title: "サイバー攻撃急増の裏側 先端ＡＩが日本を狙う？" });
  });

  test("a shared URL with no matching title, or no episode title, is not registered", () => {
    const rows = [row(INDEX, "i1", "回A"), row(INDEX, "i2", "回B")];
    expect(matchWatched([program("n1", "回C", [INDEX])], rows)).toEqual({});
    expect(matchWatched([program("n2", "", [INDEX])], rows)).toEqual({});
  });

  test("isWatchCompleted follows the 視聴 column: only 完了 counts, and only the links the list shows (edited links over the link card)", () => {
    const rows = [row("https://example.com/done", "i1", "回A", "completed", "2026-01-01"), row("https://example.com/doing", "i2", "回B", "in_progress")];
    const check = (p) => isWatchCompleted(p, matchWatched([p], rows));
    expect(check(program("n1", "", ["https://example.com/done"]))).toBe(true);
    expect(check(program("n2", "", ["https://example.com/doing"]))).toBe(false);
    expect(check(program("n3", "", []))).toBe(false);
    expect(check(program("n4", "", [], "https://example.com/done"))).toBe(true);                               // 編集したリンクが無ければリンクカード
    expect(check(program("n5", "", ["https://example.com/doing"], "https://example.com/done"))).toBe(false);   // 編集したリンクがあればリンクカードは見ない(画面と同じ)
  });

  test("two notes sharing one URL are matched separately", () => {
    const rows = [row(INDEX, "i1", "回A"), row(INDEX, "i2", "回B", "completed", "2026-03-04")];
    const watched = matchWatched([program("n1", "回A", [INDEX]), program("n2", "回B", [INDEX])], rows);
    expect(watched[watchedKey("n1", INDEX)].status).toBe("backlog");
    expect(watched[watchedKey("n2", INDEX)].status).toBe("completed");
  });

  test("the note's link-card URL is matched too, ignoring utm_ parameters", () => {
    const watched = matchWatched([program("n1", "", [], "https://example.com/ep1?utm_source=x")], [row("https://example.com/ep1", "i1", "題")]);
    expect(Object.keys(watched)).toEqual([watchedKey("n1", "https://example.com/ep1?utm_source=x")]);
  });
});
