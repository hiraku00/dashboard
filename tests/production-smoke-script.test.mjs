import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";

// 本番の確認(tests/production-smoke.mjs)を、Access と Worker の真似をするサーバーに向けて動かす。
// この確認が「何が起きても合格する」状態に戻らないように、壊れ方ごとに落ちることを見る。

let server;
let baseUrl;
let assets;
let state;

beforeEach(() => {
  state = { open: [], health: { ok: true, sha: "abc", checks: { db: true, wallet2: true, files: true } }, restricted: true, assetStatus: 200 };
});

beforeAll(async () => {
  assets = mkdtempSync(join(tmpdir(), "smoke-assets-"));
  mkdirSync(join(assets, "static"));
  writeFileSync(join(assets, "static", "app.css"), "");
  writeFileSync(join(assets, "static", "app.js"), "");
  server = createServer((request, response) => {
    const path = request.url.split("?")[0];
    const signedIn = request.headers["cf-access-client-id"] === "id" && request.headers["cf-access-client-secret"] === "secret";
    if (!signedIn && !state.open.includes(path)) return response.writeHead(302, { location: "https://team.cloudflareaccess.com/login" }).end();
    if (path === "/api/deploy-check") return response.writeHead(state.health.ok ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify(state.health));
    if (path === "/static/app.css") return response.writeHead(state.assetStatus, { "content-type": "text/css" }).end();
    if (path === "/static/app.js") return response.writeHead(200, { "content-type": "text/javascript" }).end();
    return response.writeHead(state.restricted && signedIn ? 403 : 200).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => {
  server.close();
  rmSync(assets, { recursive: true, force: true });
});

const TOKEN = { SMOKE_ACCESS_CLIENT_ID: "id", SMOKE_ACCESS_CLIENT_SECRET: "secret", SMOKE_EXPECT_SHA: "abc" };

function run(env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["tests/production-smoke.mjs"], {
      env: { PATH: process.env.PATH, SMOKE_BASE_URL: baseUrl, SMOKE_ASSETS_DIR: assets, SMOKE_RETRY_MS: "1", ...env },
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("close", (code) => resolve({ code, output }));
  });
}

test("トークンが無ければ入口だけを確かめ、中身は見ていないと書く", async () => {
  const { code, output } = await run();
  expect(code, output).toBe(0);
  expect(output).toContain("中身は確かめていません");
});

test("Access を通らずに届く画面があれば落ちる", async () => {
  state.open = ["/api/items"];
  const { code, output } = await run();
  expect(code).toBe(1);
  expect(output).toContain("/api/items: Cloudflare Access を通らずに届きます(HTTP 200)");
});

test("トークンがあれば、中身まで確かめて合格する", async () => {
  const { code, output } = await run(TOKEN);
  expect(code, output).toBe(0);
  expect(output).toContain("新しい版が動き");
});

test.each([
  ["D1 に届かない", () => { state.health = { ok: false, sha: "abc", checks: { db: false, wallet2: true, files: true } }; }, "届かないもの: db"],
  ["古い版のまま", () => { state.health.sha = "old"; }, "動いている版(old)が、デプロイした版(abc)と違います"],
  ["トークンでほかの API も読める", () => { state.restricted = false; }, "ACCESS_DEPLOY_CHECK_CLIENT_IDS"],
  ["CSS が配信されない", () => { state.assetStatus = 404; }, "/static/app.css: 配信されていません(HTTP 404"],
])("%s と落ちる", async (_name, breakIt, message) => {
  breakIt();
  const { code, output } = await run(TOKEN);
  expect(code).toBe(1);
  expect(output).toContain(message);
});

test("トークンの片方だけなら、設定の間違いとして落ちる", async () => {
  const { code, output } = await run({ SMOKE_ACCESS_CLIENT_ID: "id" });
  expect(code).toBe(1);
  expect(output).toContain("両方とも必要です");
});
