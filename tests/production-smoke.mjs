import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

// デプロイしたあとの本番の確認(npm run smoke:production)。2つのことを見る。
//
// 1. 入口: どの画面・API も Cloudflare Access に守られていること。CI は Access にログインできないので、
//    ここではアプリ自身の応答は見えない(Access が Worker より先に返す)。以前、Access の付いていない
//    プレビュー用の URL から、資産の API を含む全体が見えてしまったことがあるので、これは必ず確かめる。
// 2. 中身: 確認専用の Service Token があるときだけ、新しい版が動いて D1・R2 に届くことと、CSS・JS が
//    配信されていることを見る。トークンの作り方は docs/deployment-and-access.md。

const baseUrl = (process.env.SMOKE_BASE_URL ?? "https://dashboard.hiraku00.workers.dev").replace(/\/$/, "");
const clientId = process.env.SMOKE_ACCESS_CLIENT_ID ?? "";
const clientSecret = process.env.SMOKE_ACCESS_CLIENT_SECRET ?? "";
const expectedSha = process.env.SMOKE_EXPECT_SHA ?? "";
const assetsDir = process.env.SMOKE_ASSETS_DIR ?? "dist/client";
const retryMs = Number(process.env.SMOKE_RETRY_MS ?? 5_000);

const guardedPaths = [
  "/", "/watch-list", "/text-tube", "/manage-asset", "/todo", "/daily-report", "/morning-page", "/meals", "/workouts", "/health", "/chikirin", "/settings/storage",
  // データを読み書きする API。ここが開いていたら、いちばん困る。
  "/api/manage-asset/state", "/api/manage-asset/history", "/api/items", "/api/meals", "/api/deploy-check",
];
const tokenHeaders = { "cf-access-client-id": clientId, "cf-access-client-secret": clientSecret };
const failures = [];

await checkGuard();
if (clientId && clientSecret) {
  await checkHealth();
  await checkTokenIsRestricted();
  await checkAssets();
} else if (clientId || clientSecret) {
  failures.push("SMOKE_ACCESS_CLIENT_ID と SMOKE_ACCESS_CLIENT_SECRET は、両方とも必要です");
}

if (failures.length) {
  console.error("本番の確認で問題が見つかりました:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`入口: ${guardedPaths.length} 件すべてが Cloudflare Access に守られています(${baseUrl})`);
if (clientId) {
  console.log("中身: 新しい版が動き、D1・R2 に届き、CSS・JS も配信されています");
} else {
  // ::warning:: は GitHub Actions の実行結果の画面に注意として出る
  console.log(`${process.env.GITHUB_ACTIONS ? "::warning::" : ""}中身は確かめていません。確認用の Service Token がありません(docs/deployment-and-access.md の「デプロイ直後の確認のトークン」)`);
}

async function request(path, headers = {}) {
  return fetch(`${baseUrl}${path}`, { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) });
}

async function checkGuard() {
  for (const path of guardedPaths) {
    try {
      const response = await request(path);
      const location = response.headers.get("location") ?? "";
      const challenge = response.headers.get("www-authenticate") ?? "";
      const guarded = challenge.toLowerCase().includes("cloudflare-access") || location.includes("cloudflareaccess.com");
      if (!guarded) failures.push(`${path}: Cloudflare Access を通らずに届きます(HTTP ${response.status})`);
    } catch (error) {
      failures.push(`${path}: 応答がありません(${error.message})`);
    }
  }
}

/** 新しい版が全体に行き渡るまで少しかかるので、5回まで待ち直す。 */
async function checkHealth() {
  let problem = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, retryMs));
    problem = await healthProblem();
    if (!problem) return;
  }
  failures.push(`/api/deploy-check: ${problem}`);
}

async function healthProblem() {
  try {
    const response = await request("/api/deploy-check", tokenHeaders);
    const body = await response.json().catch(() => null);
    if (!body?.checks) return `確認の応答が返りません(HTTP ${response.status})。トークンが Access のポリシーに入っているか、Worker が起動しているかを確かめてください`;
    const broken = Object.entries(body.checks).filter(([, ok]) => !ok).map(([name]) => name);
    if (!body.ok) return `届かないもの: ${broken.join("、")}`;
    if (expectedSha && body.sha !== expectedSha) return `動いている版(${body.sha ?? "不明"})が、デプロイした版(${expectedSha})と違います`;
    return "";
  } catch (error) {
    return `応答がありません(${error.message})`;
  }
}

/** 確認用のトークンで、ほかの API まで読めてはいけない。Worker の secret を入れ忘れると読めてしまう。 */
async function checkTokenIsRestricted() {
  try {
    const response = await request("/api/items?limit=1", tokenHeaders);
    await response.body?.cancel();
    if (response.status !== 403) failures.push(`確認用のトークンで /api/items が HTTP ${response.status} を返します。Worker の secret ACCESS_DEPLOY_CHECK_CLIENT_IDS に Client ID を入れてください`);
  } catch (error) {
    failures.push(`/api/items: 応答がありません(${error.message})`);
  }
}

/** ビルドした CSS と JS を1つずつ、本番から取れるか。届かないと、文字だけの画面や、押しても動かない画面になる。 */
async function checkAssets() {
  if (!existsSync(assetsDir)) return;
  const files = readdirSync(assetsDir, { recursive: true }).map(String);
  for (const [extension, type] of [[".css", "text/css"], [".js", "javascript"]]) {
    const file = files.find((name) => name.endsWith(extension));
    if (!file) { failures.push(`${join(assetsDir)} に ${extension} がありません`); continue; }
    const path = `/${file.split("\\").join("/")}`;
    try {
      const response = await request(path, tokenHeaders);
      await response.body?.cancel();
      const actual = response.headers.get("content-type") ?? "";
      if (response.status !== 200 || !actual.includes(type)) failures.push(`${path}: 配信されていません(HTTP ${response.status} ${actual})`);
    } catch (error) {
      failures.push(`${path}: 応答がありません(${error.message})`);
    }
  }
}
