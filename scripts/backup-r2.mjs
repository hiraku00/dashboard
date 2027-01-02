#!/usr/bin/env node
// 本番の R2（hiraku-portal-files）のうち、取り直せないファイルを手元に保存する。
//
//   node scripts/backup-r2.mjs <D1のバックアップ.sql> [出力先ディレクトリ]   既定: ~/Backups/dashboard/r2
//
// ふだんは scripts/backup-d1.mjs が D1 の保存に続けて呼ぶ（週次の launchd も同じ）。単独で動かすのは、
// R2 の分だけをやり直したいとき。
//
// 何を保存するか: D1 の台帳（storage_objects）で、消されておらず、期限（expires_at）のないもの。
// いまは食事の写真・品目の画像と、TextTube の本文。資産同期の原本は1年の期限つきで、数値は D1 にあるので含めない。
// 台帳は、いま保存した SQL ファイルから読む（本番の D1 をもう一度読まない）。
//
// 保存の決まり:
//   - R2 のキーをそのままパスにする（meals/2026/<食事>/<写真>.jpg）。D1 の行もこのキーを指すので、同じキーへ戻せば元どおりになる。
//   - 手元にあって SHA-256 が台帳と同じものは取らない。2回目からは増えた分だけになる。
//   - 取ったものは SHA-256 を確かめてから置く。合わないものは置かず、失敗として数える。
//   - 手元のファイルは消さない。画面で消した写真も残る（誤って消したときに戻せるように）。

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify, stripVTControlCharacters } from "node:util";

const BUCKET = "hiraku-portal-files";
/** wrangler を1件ごとに起動するので、Mac が重くならない数にする */
const CONCURRENCY = 3;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const root = path.resolve(import.meta.dirname, "..");

/** `wrangler d1 export` の SQL から、保存する対象の台帳を読む。値の引用符の扱いは SQLite に任せる */
export function readLedger(sql) {
  const lines = sql.split("\n");
  const start = lines.findIndex((line) => /^CREATE TABLE (IF NOT EXISTS )?["`]?storage_objects["`]?\s*\(/.test(line));
  if (start < 0) throw new Error("SQL ファイルに storage_objects の表がありません。");
  const end = lines.findIndex((line, index) => index >= start && line.trimEnd().endsWith(";"));
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(lines.slice(start, end + 1).join("\n"));
    for (const line of lines) if (/^INSERT INTO ["`]?storage_objects["`]?[ (]/.test(line)) db.exec(line);
    return db.prepare("SELECT object_key AS key, size_bytes AS size, sha256 FROM storage_objects WHERE deleted_at IS NULL AND expires_at IS NULL ORDER BY object_key").all()
      .map((row) => ({ key: String(row.key), size: Number(row.size), sha256: String(row.sha256) }));
  } finally {
    db.close();
  }
}

const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** キーを出力先の中のパスにする。外へ出るキーは断る */
function targetPath(dir, key) {
  const target = path.resolve(dir, key);
  if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error("出力先の外を指すキーです");
  return target;
}

async function downloadWithWrangler(key, file) {
  try {
    await promisify(execFile)("npx", ["wrangler", "r2", "object", "get", `${BUCKET}/${key}`, "--remote", "--file", file], { cwd: root, timeout: DOWNLOAD_TIMEOUT_MS });
  } catch (error) {
    // 「Command failed: npx …」だけでは理由が分からないので、wrangler の書いた行を使う。
    if (error.killed) throw new Error(`${DOWNLOAD_TIMEOUT_MS / 1000}秒で終わりませんでした`, { cause: error });
    const lines = stripVTControlCharacters(String(error.stderr ?? "")).split("\n").map((line) => line.trim()).filter(Boolean);
    throw new Error(lines.find((line) => line.includes("[ERROR]")) ?? lines[0] ?? error.message, { cause: error });
  }
}

/** 台帳のうち、手元に無いか内容が違うものだけを取る。1件の失敗で止めず、最後に失敗の一覧を返す */
export async function backupObjects({ ledger, dir, download = downloadWithWrangler, concurrency = CONCURRENCY }) {
  const result = { total: ledger.length, skipped: 0, saved: 0, savedBytes: 0, failed: [] };
  const queue = [...ledger];
  async function worker() {
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      let part = null;
      try {
        const target = targetPath(dir, entry.key);
        if (fs.existsSync(target) && sha256(target) === entry.sha256) { result.skipped += 1; continue; }
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        part = `${target}.part`;
        await download(entry.key, part);
        if (sha256(part) !== entry.sha256) throw new Error("内容が台帳の SHA-256 と合いません");
        fs.chmodSync(part, 0o600);
        fs.renameSync(part, target);
        result.saved += 1;
        result.savedBytes += entry.size;
      } catch (error) {
        if (part) fs.rmSync(part, { force: true });
        result.failed.push({ key: entry.key, error: String(error instanceof Error ? error.message : error).split("\n")[0] });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return result;
}

/** SQL ファイルの台帳をもとに保存し、結果を表示する。全部そろえば true */
export async function backupR2(sqlFile, dir, options = {}) {
  const resolved = path.resolve(dir);
  if (resolved === root || resolved.startsWith(root + path.sep)) throw new Error(`出力先がリポジトリの中です（${resolved}）。外を指定してください。`);
  const ledger = readLedger(fs.readFileSync(sqlFile, "utf8"));
  // 対象が0件なら、台帳の読み方か中身がおかしい。「全部そろっている」と取り違えない。
  if (!ledger.length) throw new Error("台帳に保存の対象が1件もありません。");
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  const result = await backupObjects({ ledger, dir: resolved, ...options });
  const summary = `対象 ${result.total} 件、新しく保存 ${result.saved} 件（${(result.savedBytes / 1024 / 1024).toFixed(2)} MB）、保存済み ${result.skipped} 件`;
  if (!result.failed.length) {
    console.log(`R2 のファイルを保存しました: ${resolved}（${summary}）`);
    return true;
  }
  console.error(`R2 のファイルの一部を保存できませんでした: ${resolved}（${summary}、失敗 ${result.failed.length} 件）`);
  for (const { key, error } of result.failed.slice(0, 10)) console.error(`  ${key}: ${error}`);
  return false;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const [sqlFile, dir = path.join(os.homedir(), "Backups", "dashboard", "r2")] = process.argv.slice(2);
  if (!sqlFile) {
    console.error("使い方: node scripts/backup-r2.mjs <D1のバックアップ.sql> [出力先ディレクトリ]");
    process.exit(2);
  }
  try {
    if (!(await backupR2(sqlFile, dir))) process.exit(1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
