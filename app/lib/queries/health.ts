/** ヘルスケアの読み取り(D1)。/health の Server Component が呼ぶ。書き込みは app/lib/health-store.ts。
 *  1回の env.DB.batch で、期間の日ごとの値・睡眠・体重(食事と共通の body_logs)と、最後に届いた時刻を読む。 */
import { env } from "cloudflare:workers";
import { ensureSchema } from "@/db";
import { shiftDay } from "@/app/lib/day";
import { HEALTH_METRICS, type HealthMetricKey } from "@/app/lib/health-input";

export type HealthSleepView = {
  startAt: string; endAt: string; asleepMin: number;
  inBedMin: number | null; coreMin: number | null; deepMin: number | null; remMin: number | null; awakeMin: number | null;
};

export type HealthDayView = {
  day: string;
  metrics: Partial<Record<HealthMetricKey, number>>;
  sleep: HealthSleepView | null;
  weightKg: number | null;
  bodyFatPct: number | null;
};

export type HealthModel = { from: string; to: string; days: HealthDayView[]; lastReceivedAt: string | null };

type Row = Record<string, unknown>;
const KEYS = new Set<string>(HEALTH_METRICS.map((metric) => metric.key));
const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export async function healthModel(from: string, to: string): Promise<HealthModel> {
  await ensureSchema({ seed: false });
  const [metricRows, sleepRows, bodyRows, lastRows] = await env.DB.batch([
    env.DB.prepare("SELECT day, metric, value FROM health_daily WHERE day >= ? AND day <= ?").bind(from, to),
    env.DB.prepare("SELECT * FROM health_sleep WHERE day >= ? AND day <= ?").bind(from, to),
    env.DB.prepare("SELECT day, weight_kg, body_fat_pct FROM body_logs WHERE day >= ? AND day <= ?").bind(from, to),
    // 主キーの索引を逆にたどるだけの1行。updated_at の索引は持たない(届くのは1日1回)
    env.DB.prepare(`SELECT MAX(at) AS at FROM (SELECT * FROM (SELECT updated_at AS at FROM health_daily ORDER BY day DESC LIMIT 20)
      UNION ALL SELECT * FROM (SELECT updated_at AS at FROM health_sleep ORDER BY day DESC LIMIT 5))`),
  ]);
  const days = new Map<string, HealthDayView>();
  for (let day = from; day <= to; day = shiftDay(day, 1)) days.set(day, { day, metrics: {}, sleep: null, weightKg: null, bodyFatPct: null });
  for (const row of (metricRows.results ?? []) as Row[]) {
    const entry = days.get(String(row.day));
    if (entry && KEYS.has(String(row.metric))) entry.metrics[String(row.metric) as HealthMetricKey] = Number(row.value);
  }
  for (const row of (sleepRows.results ?? []) as Row[]) {
    const entry = days.get(String(row.day));
    if (!entry) continue;
    entry.sleep = {
      startAt: String(row.start_at), endAt: String(row.end_at), asleepMin: Number(row.asleep_min),
      inBedMin: num(row.in_bed_min), coreMin: num(row.core_min), deepMin: num(row.deep_min), remMin: num(row.rem_min), awakeMin: num(row.awake_min),
    };
  }
  for (const row of (bodyRows.results ?? []) as Row[]) {
    const entry = days.get(String(row.day));
    if (!entry) continue;
    entry.weightKg = Number(row.weight_kg);
    entry.bodyFatPct = num(row.body_fat_pct);
  }
  const last = ((lastRows.results ?? []) as Row[])[0]?.at;
  return { from, to, days: [...days.values()], lastReceivedAt: typeof last === "string" ? last : null };
}
