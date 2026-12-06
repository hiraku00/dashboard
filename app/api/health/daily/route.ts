import { ensureSchema } from "@/db";
import { parseHealthPayload } from "@/app/lib/health-input";
import { saveHealth } from "@/app/lib/health-store";
import { route } from "@/app/lib/route";

/** POST: iPhone のショートカットから、ヘルスケアの日ごとの値と睡眠の記録を受け取る(docs/health-shortcut.md)。
 *  本文は { days: [{ day, steps, distanceKm, activeKcal, restingHr, hrv, weightKg, bodyFatPct }], sleep: [{ start, end, stage }], sleepFrom }。
 *  同じ日の再送は置き換え。読めない値は warnings に書いてその値だけ捨て、全体は200で返す(ショートカットの画面で読める)。 */
export const POST = route(async (request: Request) => {
  const body = await request.json().catch(() => null);
  const parsed = parseHealthPayload(body);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  await ensureSchema({ seed: false });
  const saved = await saveHealth(parsed.payload);
  return Response.json({ ok: true, days: parsed.payload.days.length, ...saved, warnings: parsed.payload.warnings });
});
