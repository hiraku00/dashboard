import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { backupObjects, backupR2, readLedger } from "../scripts/backup-r2.mjs";

// scripts/backup-r2.mjs は、R2 にしか無いファイル（食事の写真など）を手元に保存する。
// 本番には触れず、wrangler の代わりに偽のダウンロードを渡して、選び方・確かめ方・失敗の扱いを確かめる。

const sha = (text) => createHash("sha256").update(text).digest("hex");
const entry = (key, body) => ({ key, size: Buffer.byteLength(body), sha256: sha(body) });
const row = (key, body, { expires = "NULL", deleted = "NULL" } = {}) =>
  `INSERT INTO "storage_objects" ("object_key","category","size_bytes","sha256","content_type","created_at","expires_at","deleted_at") VALUES('${key}','meal-photo',${Buffer.byteLength(body)},'${sha(body)}','image/jpeg','2026-12-01T00:00:00Z',${expires},${deleted});`;
const dump = (...rows) => `PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE items (id TEXT PRIMARY KEY, title TEXT);
INSERT INTO "items" ("id","title") VALUES('a','INSERT INTO "storage_objects" は本文の中の文字');
CREATE TABLE storage_objects (
      object_key TEXT PRIMARY KEY, category TEXT NOT NULL, size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL,
      content_type TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT, deleted_at TEXT
    );
${rows.join("\n")}
CREATE INDEX storage_objects_category_idx ON storage_objects(category, created_at DESC);
`;

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-r2-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

const fakeBucket = (bodies) => vi.fn(async (key, file) => {
  if (!(key in bodies)) throw new Error(`no such key: ${key}\n詳しい出力`);
  fs.writeFileSync(file, bodies[key]);
});

test("台帳からは、消されておらず期限もないものだけを読む", () => {
  const ledger = readLedger(dump(
    row("meals/2026/m/1.jpg", "写真1"),
    row("meals/2026/m/it''s.jpg", "写真2"),
    row("meals/2026/m/deleted.jpg", "x", { deleted: "'2026-12-02T00:00:00Z'" }),
    row("manage-asset/raw/a.json", "{}", { expires: "'2027-12-01T00:00:00Z'" }),
  ));
  expect(ledger).toEqual([entry("meals/2026/m/1.jpg", "写真1"), entry("meals/2026/m/it's.jpg", "写真2")]);
});

test("台帳の表が無い SQL ファイルは断る", () => {
  expect(() => readLedger("CREATE TABLE items (id TEXT);\n")).toThrow("storage_objects");
});

test("キーと同じパスに保存し、2回目は増えた分だけを取る", async () => {
  const bodies = { "meals/2026/m/1.jpg": "写真1", "text-tube/videos/v/1.md": "本文" };
  const ledger = Object.entries(bodies).map(([key, body]) => entry(key, body));
  const first = fakeBucket(bodies);
  expect(await backupObjects({ ledger, dir, download: first })).toMatchObject({ total: 2, saved: 2, skipped: 0, failed: [] });
  expect(fs.readFileSync(path.join(dir, "meals/2026/m/1.jpg"), "utf8")).toBe("写真1");
  expect(fs.statSync(path.join(dir, "meals/2026/m/1.jpg")).mode & 0o777).toBe(0o600);

  const second = fakeBucket({ ...bodies, "meals/2026/m/2.jpg": "写真2" });
  expect(await backupObjects({ ledger: [...ledger, entry("meals/2026/m/2.jpg", "写真2")], dir, download: second })).toMatchObject({ saved: 1, skipped: 2, failed: [] });
  expect(second.mock.calls.map(([key]) => key)).toEqual(["meals/2026/m/2.jpg"]);
});

test("手元のファイルが壊れていたら取り直す", async () => {
  fs.writeFileSync(path.join(dir, "a.jpg"), "こわれた");
  expect(await backupObjects({ ledger: [entry("a.jpg", "正しい")], dir, download: fakeBucket({ "a.jpg": "正しい" }) })).toMatchObject({ saved: 1, skipped: 0 });
  expect(fs.readFileSync(path.join(dir, "a.jpg"), "utf8")).toBe("正しい");
});

test("内容が台帳と合わないものは置かず、手元の前のファイルも上書きしない", async () => {
  fs.writeFileSync(path.join(dir, "a.jpg"), "前の内容");
  const result = await backupObjects({ ledger: [entry("a.jpg", "正しい")], dir, download: fakeBucket({ "a.jpg": "途中まで" }) });
  expect(result).toMatchObject({ saved: 0, failed: [{ key: "a.jpg", error: expect.stringContaining("SHA-256") }] });
  expect(fs.readdirSync(dir)).toEqual(["a.jpg"]);
  expect(fs.readFileSync(path.join(dir, "a.jpg"), "utf8")).toBe("前の内容");
});

test("1件の失敗で止めず、残りを保存する", async () => {
  const result = await backupObjects({ ledger: [entry("none.jpg", "x"), entry("b.jpg", "写真")], dir, download: fakeBucket({ "b.jpg": "写真" }), concurrency: 1 });
  expect(result).toMatchObject({ saved: 1, failed: [{ key: "none.jpg", error: "no such key: none.jpg" }] });
});

test("出力先の外を指すキーは取らない", async () => {
  const download = fakeBucket({ "../outside.jpg": "x" });
  const result = await backupObjects({ ledger: [entry("../outside.jpg", "x")], dir, download });
  expect(result.failed).toHaveLength(1);
  expect(download).not.toHaveBeenCalled();
});

test("backupR2: 全部そろえば true、失敗があれば false、対象が0件なら成功にしない", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const file = path.join(dir, "dump.sql");
  const out = path.join(dir, "r2");
  fs.writeFileSync(file, dump(row("a.jpg", "写真")));
  expect(await backupR2(file, out, { download: fakeBucket({}) })).toBe(false);
  expect(await backupR2(file, out, { download: fakeBucket({ "a.jpg": "写真" }) })).toBe(true);
  fs.writeFileSync(file, dump());
  await expect(backupR2(file, out, { download: fakeBucket({}) })).rejects.toThrow("1件もありません");
});

test("backupR2: 出力先がリポジトリの中なら断る", async () => {
  const file = path.join(dir, "dump.sql");
  fs.writeFileSync(file, dump(row("a.jpg", "写真")));
  await expect(backupR2(file, path.join(import.meta.dirname, "..", "r2"), { download: fakeBucket({}) })).rejects.toThrow("リポジトリの中");
});
