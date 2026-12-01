import { env } from "cloudflare:workers";
import { ensureSchema } from "@/db";
import { requireServiceToken } from "@/app/lib/access";
import { normalizeAnalysis } from "@/app/lib/meal-input";
import { saveAnalysis } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** Mac の解析(collector/meals/analyze.py)が、解析の結果を戻す。Service Token からだけ受け付ける。
 *  { status: "ready", items: [{ name, nameTh?, grams, source, confidence?, portionNote?, per100, ingredients? }], model, seconds, raw }
 *  か { status: "failed", error, model?, seconds?, raw? }。解析中(か解析待ち)の食事にだけ書く。画面で直した・確定した食事は、409 で断る(上書きしない)。 */
type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request: Request, { params }: Context) => {
  const denied = await requireServiceToken(request, env as unknown as Record<string, unknown>);
  if (denied) return denied;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return Response.json({ error: "食事が見つかりません。" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const analysis = normalizeAnalysis(body);
  if (!analysis.ok) return Response.json({ error: analysis.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const result = await saveAnalysis(id, analysis);
  if (result === "not_found") return Response.json({ error: "食事が見つかりません。" }, { status: 404 });
  if (result === "conflict") return Response.json({ error: "この食事は、解析を受け付ける状態ではありません。" }, { status: 409 });
  return Response.json({ ok: true, id, status: analysis.status });
});
