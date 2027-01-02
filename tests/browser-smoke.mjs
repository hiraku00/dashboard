// ビルドした本番用のバンドルを手元で動かし、本物のブラウザで全部の画面を開いて確かめる(npm run smoke:browser)。
//
// tests/workers/ は返ってきた HTML までしか見ないので、CSS や JS が届かない、JS が動き出さない(ハイドレーションの失敗)、
// CSP に止められる、スマホで横にはみ出す、といった「開いてみないと分からない壊れ方」に気づけない。それをここで見る。
// 先に `npm run build` と、ブラウザの取得(`npx playwright-core install chromium-headless-shell`)が要る。
// 本番には触らない: D1・R2 は使い捨ての一時フォルダに作り、終わったら消す。

import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const PHONE = { name: "スマホ", viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true };
const DESKTOP = { name: "PC", viewport: { width: 1280, height: 800 } };

const work = mkdtempSync(join(tmpdir(), "dashboard-smoke-"));
const logPath = join(work, "wrangler.log");
const problems = [];
let server;
let browser;
// 途中で止められたとき(Ctrl-C や CI の時間切れ)も、サーバーを残さない。
process.on("exit", stopServer);

try {
  const base = await startServer();
  const pages = await seed(base);
  // playwright-core の版に合わせて固定されたブラウザを使う。普段の Chrome は自動で更新され、部品と合わない版だと途中で落ちる。
  // 手元に別の Chromium があれば、SMOKE_CHROME_PATH で実行ファイルを指せる。
  browser = await chromium.launch({ executablePath: process.env.SMOKE_CHROME_PATH || undefined });
  for (const device of [PHONE, DESKTOP]) {
    const context = await browser.newContext({ ...device, baseURL: base, locale: "ja-JP", timezoneId: "Asia/Bangkok" });
    for (const path of pages) await step(`${device.name} ${path}`, () => checkPage(context, path, device));
    await step(`${device.name} メニューで移動`, () => checkNavigation(context));
    await step(`${device.name} Watch List に追加`, () => checkWatchList(context, `smoke ${device.name}`));
    await step(`${device.name} To Do に追加`, () => checkTodo(context, `smoke ${device.name}`));
    await context.close();
  }
  if (!problems.length) console.log(`ブラウザの確認に合格: ${pages.length}画面 × スマホ・PC と、移動・追加の操作`);
} catch (error) {
  problems.push(`確認を続けられませんでした: ${error.stack ?? error}`);
} finally {
  await browser?.close();
  stopServer();
}

if (problems.length) {
  console.error(`ブラウザの確認で ${problems.length} 件の問題が見つかりました:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(`--- サーバーの記録(末尾) ---\n${readFileSync(logPath, "utf8").split("\n").slice(-30).join("\n")}`);
}
rmSync(work, { recursive: true, force: true });
process.exit(problems.length ? 1 : 0);

/** 1つ失敗しても残りを続ける。全部の画面が壊れているときは、待ち時間ばかり延びるので10件で打ち切る。 */
async function step(name, run) {
  if (problems.length >= 10) return;
  try {
    await run();
  } catch (error) {
    problems.push(`${name}: ${String(error.message ?? error).split("\n").slice(0, 4).join(" / ")}`);
  }
}

// --- サーバー ---------------------------------------------------------------

async function startServer() {
  const port = await freePort();
  const emptyEnv = join(work, "empty.env");
  writeFileSync(emptyEnv, "");
  const log = openSync(logPath, "w");
  // detached にして、子の workerd もまとめて止められるようにする(stopServer)。出力をパイプにすると、
  // 子が残ったときに CI の実行がいつまでも終わらないので、ファイルに書く。
  server = spawn(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--config", "wrangler.jsonc",
    "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(await freePort()),
    "--persist-to", join(work, "state"), "--env-file", emptyEnv, "--show-interactive-dev-session=false", "--log-level", "warn",
  ], { detached: true, stdio: ["ignore", log, log], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  closeSync(log);

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`wrangler dev が終了しました(終了コード ${server.exitCode})`);
    const ready = await fetch(`${base}/api/deploy-check`, { signal: AbortSignal.timeout(10_000) }).then((response) => response.ok, () => false);
    if (ready) return base;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error("wrangler dev が60秒たっても応答しません");
}

function stopServer() {
  if (!server?.pid) return;
  try {
    process.kill(-server.pid, "SIGKILL");
  } catch {
    // もう終わっている
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// --- 確認用のデータ -----------------------------------------------------------

/** 各画面が空の表示だけで終わらないように、架空のデータを API から入れる。開く画面のパスを返す。 */
async function seed(base) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok" }).format(new Date());
  const now = new Date().toISOString();
  // 日報などの取り込みは Service Token だけが呼べる。手元では署名を確かめないので、形だけ真似る。
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const service = { "cf-access-jwt-assertion": `${part({ alg: "RS256", kid: "smoke" })}.${part({ common_name: "smoke.access", sub: "" })}.signature` };
  const post = async (path, body, headers = {}) => {
    const response = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`確認用データを入れられません: ${path} → ${response.status} ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };

  await post("/api/items", { contentType: "movie", title: "確認用の映画" });
  const video = await post("/api/text-tube/videos", {
    title: "確認用の動画",
    summary: "## 見出し\n\n| 項目 | 値 |\n| --- | --- |\n| A | 1 |\n\n```mermaid\nflowchart LR\n  A[はじめ] --> B[おわり]\n```\n",
  });

  for (const [offset, totalUsd] of [[1, 1000], [0, 1200]]) {
    const asOfDate = new Date(Date.parse(today) - offset * 86_400_000).toISOString().slice(0, 10);
    const clientRunId = crypto.randomUUID();
    await post("/api/manage-asset/sync", { action: "start", clientRunId, sourceCount: 1 });
    await post("/api/manage-asset/sync", {
      action: "source", clientRunId,
      source: { sourceId: "smoke-wallet", sourceType: "wallet", provider: "manual", displayName: "確認用ウォレット" },
      snapshot: { capturedAt: `${asOfDate}T10:00:00Z`, asOfDate, totalUsd, tokens: [{ symbol: "ETH", amount_value: totalUsd / 100, usd_value_display: totalUsd }] },
    });
    await post("/api/manage-asset/sync", { action: "complete", clientRunId });
  }

  await post("/api/daily-reports", { reports: [{ date: today, markdown: `# 作業日報 ${today.slice(2)}\n記録期間: 08:00~10:00(約2時間)\nキャプチャ回数: 120回\n\n## 1. 本日のメイン作業\n### 1.英語学習\n- 単語を復習\n\n## 2. アプリ使用状況\n| アプリ/ツール | 使用回数 | 主な用途 |\n|---|---|---|\n| Anki | 30+ | 英語学習 |\n\n## 3. 作業詳細\n| 時間帯 | 作業内容 | 所要時間 |\n|---|---|---|\n| 08:00～10:00 | 英語学習 | 2時間 |\n` }] }, service);
  await post("/api/morning-pages", { pages: [{ date: today, startedAt: "08:00", endedAt: "08:40", minutes: 40, place: "自宅", chars: 2000, yesterday: ["図書館へ行った"], plan: ["ブログを書く"], notes: ["確認用のメモ"], extracted: true }] }, service);

  const noteId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  await post("/api/openchat/sync", { action: "start", clientRunId: runId, clientVersion: "smoke" });
  await post("/api/openchat/sync", { action: "notes", clientRunId: runId, notes: [{
    id: noteId, room: "atsumare-tv", authorName: "ちきりん", authorIsTarget: true, programTitle: "確認用の番組", linkTitle: "", linkUrl: "", bodyText: "確認用の本文", bodyComplete: true,
    postedAt: now, postedAtPrecision: "exact", postedAtRaw: "今日", commentCount: 0, needsRecheck: false, firstSeenAt: now, lastCheckedAt: now, deletedAt: null, comments: [],
  }] });
  await post("/api/openchat/sync", { action: "complete", clientRunId: runId, status: "success", stats: {}, warnings: [] });

  const templateId = "aaaaaaaa-0000-0000-0000-000000000001";
  await post("/api/workouts/sync", {
    cursor: 0, templates: [{ id: templateId, name: "チェストプレス", category: "胸", muscleGroup: "大胸筋", isCustom: false, isArchived: false }],
    upserts: [{ baseRev: 0, workout: { id: "smoke-workout", day: today, name: "", notes: "", isActive: false, editedStartAt: null, editedEndAt: null, exercises: [{ id: "smoke-exercise", order: 0, templateId, notes: "", sets: [{ id: "smoke-set", order: 0, weightKg: 40, bodyweight: false, reps: 10, done: true, completedAt: now, comment: "" }] }] } }],
  });

  return [
    "/", "/watch-list", "/chikirin", `/chikirin/${noteId}`, "/text-tube", "/text-tube/new", `/text-tube/watch/${video.id}`, `/text-tube/watch/${video.id}/edit`,
    "/manage-asset", "/manage-asset/currencies", "/manage-asset/locations", "/manage-asset/settings", "/manage-asset/sync",
    "/todo", "/daily-report", `/daily-report/${today}`, "/morning-page", "/meals", "/workouts", "/health", "/settings/storage",
  ];
}

// --- 確かめること -------------------------------------------------------------

/** 画面を開き、読み込みの失敗と画面のエラーを集める。JS が動き出すまで待ってから返す。 */
async function open(context, path) {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  const own = (url) => url.startsWith("http://127.0.0.1");
  page.on("pageerror", (error) => errors.push(`画面のエラー: ${error.message}`));
  // 読み込みの失敗は下の response・requestfailed で、どの URL かと一緒に拾う。外の画像が取れないことは問題にしない。
  page.on("console", (message) => { if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) errors.push(`コンソールのエラー: ${message.text().slice(0, 300)}`); });
  page.on("response", (response) => { if (response.status() >= 400 && own(response.url())) errors.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  page.on("requestfailed", (request) => { if (own(request.url()) && request.failure()?.errorText !== "net::ERR_ABORTED") errors.push(`読み込めない: ${new URL(request.url()).pathname} ${request.failure()?.errorText}`); });

  const response = await page.goto(path, { waitUntil: "load" });
  if (response.status() !== 200) throw new Error(`HTTP ${response.status()}`);
  // React が部品に結び付いた印。JS が届かない・途中で止まると、ボタンを押しても何も起きない画面になる。
  await page.waitForFunction(() => {
    const link = document.querySelector(".portal-nav a");
    return link && Object.keys(link).some((key) => key.startsWith("__reactProps$"));
  }, undefined, { timeout: 10_000 }).catch(() => { throw new Error(["JS が動き出しません", ...errors].join(" / ")); });
  return { page, errors };
}

async function checkPage(context, path, device) {
  const { page, errors } = await open(context, path);
  // 表示のあとに始まる読み込み(一覧や図)の失敗も拾う。本文を読まない応答があると落ち着かないままになるので、待つのは3秒まで。
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {});
  const found = await page.evaluate(() => {
    const visible = (element) => element.getClientRects().length > 0;
    return {
      styled: getComputedStyle(document.querySelector(".portal-nav a")).textDecorationLine === "none",
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      smallInputs: [...document.querySelectorAll('input:not([type="checkbox"],[type="radio"],[type="file"],[type="hidden"]),select,textarea')]
        .filter((element) => visible(element) && parseFloat(getComputedStyle(element).fontSize) < 16)
        .map((element) => element.getAttribute("aria-label") || element.name || element.className || element.tagName),
      errorPage: /問題が発生しました/.test(document.body.innerText),
    };
  });
  if (!found.styled) errors.push("CSS が効いていません");
  if (found.errorPage) errors.push("エラーの画面が出ています");
  if (found.overflow > 0) errors.push(`横に ${found.overflow}px はみ出しています`);
  // 16px 未満の入力欄は、iPhone で触れたときに画面が勝手に拡大される。
  if (device.isMobile && found.smallInputs.length) errors.push(`文字が16px未満の入力欄: ${found.smallInputs.join("、")}`);
  if (path.startsWith("/text-tube/watch/") && !path.endsWith("/edit")) {
    await page.locator("svg[id^=mermaid], .mermaid svg").first().waitFor({ timeout: 10_000 }).catch(() => errors.push("図(mermaid)が描かれません"));
  }
  await page.close();
  if (errors.length) throw new Error(errors.join(" / "));
}

async function checkNavigation(context) {
  const { page, errors } = await open(context, "/");
  await page.locator(".portal-nav a", { hasText: "Watch List" }).click();
  await page.waitForURL("**/watch-list");
  await page.getByRole("heading", { level: 1, name: "Watch List" }).waitFor();
  await page.close();
  if (errors.length) throw new Error(errors.join(" / "));
}

/** 追加のダイアログを開き、書きかけのまま外側を押しても確かめてから閉じること、保存すると残ることを見る。 */
async function checkWatchList(context, title) {
  const { page, errors } = await open(context, "/watch-list");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("タイトル").fill(title);
  await keepsDraft(page, dialog);
  await dialog.getByRole("button", { name: "追加する" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.reload();
  await page.getByText(title, { exact: true }).first().waitFor();
  await page.close();
  if (errors.length) throw new Error(errors.join(" / "));
}

async function checkTodo(context, title) {
  const { page, errors } = await open(context, "/todo");
  await page.getByRole("button", { name: /タスク追加/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("タスク名").fill(title);
  await keepsDraft(page, dialog);
  await dialog.getByRole("button", { name: "保存する" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.reload();
  await page.getByText(title, { exact: true }).first().waitFor();
  await page.close();
  if (errors.length) throw new Error(errors.join(" / "));
}

async function keepsDraft(page, dialog) {
  let asked = false;
  page.once("dialog", (confirm) => { asked = true; return confirm.dismiss(); });
  await page.keyboard.press("Escape");
  if (!asked) throw new Error("書きかけのまま閉じようとしても、確かめずに閉じます");
  if (!(await dialog.isVisible())) throw new Error("「閉じない」を選んだのに、ダイアログが閉じました");
}
