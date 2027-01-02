import { env } from "cloudflare:test";
import { beforeAll, expect, test } from "vitest";
import { ensureSchema } from "@/db";
import { GET as exportsGet } from "@/app/api/exports/route";
import { POST as itemsPost } from "@/app/api/items/route";

// Watch List の書き出し。手元に残す控えなので、消したものが混ざらないことと、CSV が表計算ソフトで崩れないことを確かめる。

const TRICKY = 'カンマ, と "引用符"\nと改行';

beforeAll(async () => {
  await ensureSchema({ seed: false });
  const create = async (body: Record<string, unknown>) => {
    const response = await itemsPost(new Request("http://x/api/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contentType: "movie", status: "backlog", ...body }) }));
    expect(response.status).toBe(201);
  };
  await create({ title: "古い番組", addedOn: "2026-01-01", links: [{ label: "1", url: "https://noimage.example.org/1" }, { label: "2", url: "https://noimage.example.org/2" }] });
  await create({ title: "新しい番組", addedOn: "2026-02-01", comment: TRICKY });
  await create({ title: "消した番組", addedOn: "2026-03-01" });
  await env.DB.prepare("UPDATE items SET deleted_at='2026-03-02T00:00:00Z' WHERE title='消した番組'").run();
});

/** RFC 4180 の読み方(引用符の中の改行・カンマ・二重の引用符)で、CSV を行と列に戻す。 */
function parseCsv(text: string) {
  const rows: string[][] = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const row = rows.at(-1)!;
    if (quoted && text[i] === '"' && text[i + 1] === '"') { row[row.length - 1] += '"'; i += 1; }
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ",") row.push("");
    else if (!quoted && text[i] === "\n") rows.push([""]);
    else row[row.length - 1] += text[i];
  }
  return rows;
}

test("JSON は消したものを除き、新しい順に、リンクを順番どおり付けて出す", async () => {
  const response = await exportsGet(new Request("http://x/api/exports"));
  expect(response.headers.get("content-disposition")).toContain("watch-list.json");
  const { items } = (await response.json()) as { items: Array<{ title: string; comment: string; links: Array<{ url: string }> }> };
  expect(items.map((item) => item.title)).toEqual(["新しい番組", "古い番組"]);
  expect(items[0]).toMatchObject({ comment: TRICKY, links: [] });
  expect(items[1].links.map((link) => link.url)).toEqual(["https://noimage.example.org/1", "https://noimage.example.org/2"]);
});

test("CSV は、カンマ・引用符・改行を含んでいても列がずれない", async () => {
  const response = await exportsGet(new Request("http://x/api/exports?format=csv"));
  expect(response.headers.get("content-type")).toContain("text/csv");
  expect(response.headers.get("content-disposition")).toContain("watch-list.csv");
  const [header, ...rows] = parseCsv(await response.text());
  const records = rows.map((row) => { expect(row).toHaveLength(header.length); return Object.fromEntries(header.map((key, index) => [key, row[index]])); });
  expect(records.map((record) => record.title)).toEqual(["新しい番組", "古い番組"]);
  expect(records[0]).toMatchObject({ type: "movie", comment: TRICKY, links: "", added_on: "2026-02-01" });
  expect(records[1].links).toBe("https://noimage.example.org/1\nhttps://noimage.example.org/2");
});
