import { SELF, env } from "cloudflare:test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { GET } from "@/app/api/deploy-check/route";

// デプロイ直後の確認(GET /api/deploy-check、docs/deployment-and-access.md)。
afterEach(() => vi.restoreAllMocks());

describe("GET /api/deploy-check", () => {
  test("ビルドしたWorkerが、D1とR2に届くことを返す", async () => {
    const response = await SELF.fetch("http://x/api/deploy-check");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    // 保存データの中身を足していないことも、項目を丸ごと比べて確かめる
    expect(await response.json()).toEqual({ ok: true, sha: null, checks: { db: true, wallet2: true, files: true } });
  });

  test("1つでも届かなければ503で、どれが届かないかを返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(env.FILES, "head").mockRejectedValue(new Error("R2 is down"));
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, checks: { db: true, wallet2: true, files: false } });
  });
});
