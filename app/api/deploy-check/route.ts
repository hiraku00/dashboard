import { env } from "cloudflare:workers";
import { ensureSchema } from "@/db";
import { route } from "@/app/lib/route";

/** GET: デプロイの直後に、新しい版が本番で動き、D1 と R2 に届くことを確かめる(docs/deployment-and-access.md)。
 *  GitHub Actions の確認用トークンはここだけを呼べる(app/lib/access.ts)。画面や保存データの中身は返さない。
 *  sha は、デプロイのときに wrangler へ渡すコミットの番号。手で配信した版や手元では null。 */
export const GET = route(async () => {
  const bindings = env as unknown as { DB: D1Database; DB_WALLET2: D1Database; FILES: R2Bucket; DEPLOY_SHA?: string };
  const [db, wallet2, files] = await Promise.all([
    passes("db", async () => {
      await ensureSchema({ seed: false });
      await bindings.DB.prepare("SELECT version FROM schema_meta WHERE id = 1").first();
    }),
    passes("wallet2", () => bindings.DB_WALLET2.prepare("SELECT 1").first()),
    // 無いキーを尋ねるだけ。届けば null が返り、届かなければ例外になる。
    passes("files", () => bindings.FILES.head("deploy-check")),
  ]);
  const ok = db && wallet2 && files;
  return Response.json(
    { ok, sha: bindings.DEPLOY_SHA ?? null, checks: { db, wallet2, files } },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
});

async function passes(name: string, check: () => Promise<unknown>) {
  try {
    await check();
    return true;
  } catch (error) {
    console.error(`deploy-check: ${name} failed`, error);
    return false;
  }
}
