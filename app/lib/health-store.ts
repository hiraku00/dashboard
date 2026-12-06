import { env } from "cloudflare:workers";
import type { HealthPayload } from "./health-input";

/** ショートカットから届いた分を書く(同じ日・同じ項目は置き換え)。届いていない項目は消さない。
 *  体重・体脂肪率はヘルスケアを正とし、食事の体重の記録(body_logs)を置き換える。体脂肪率だけ届かなかった日は、記録済みの値を残す。 */
export async function saveHealth(payload: HealthPayload): Promise<{ metrics: number; nights: number; weights: number }> {
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  let metrics = 0;
  let weights = 0;
  for (const day of payload.days) {
    for (const [metric, value] of Object.entries(day.metrics)) {
      statements.push(env.DB.prepare(`INSERT INTO health_daily (day,metric,value,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(day, metric) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(day.day, metric, value, now));
      metrics += 1;
    }
    if (day.weightKg !== null) {
      statements.push(env.DB.prepare(`INSERT INTO body_logs (day,weight_kg,body_fat_pct,created_at,updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT(day) DO UPDATE SET weight_kg = excluded.weight_kg, body_fat_pct = COALESCE(excluded.body_fat_pct, body_logs.body_fat_pct), updated_at = excluded.updated_at`)
        .bind(day.day, day.weightKg, day.bodyFatPct, now, now));
      weights += 1;
    } else if (day.bodyFatPct !== null) {
      statements.push(env.DB.prepare("UPDATE body_logs SET body_fat_pct = ?, updated_at = ? WHERE day = ?").bind(day.bodyFatPct, now, day.day));
    }
  }
  for (const night of payload.nights) {
    statements.push(env.DB.prepare(`INSERT INTO health_sleep (day,start_at,end_at,asleep_min,in_bed_min,core_min,deep_min,rem_min,awake_min,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(day) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at, asleep_min = excluded.asleep_min, in_bed_min = excluded.in_bed_min,
        core_min = excluded.core_min, deep_min = excluded.deep_min, rem_min = excluded.rem_min, awake_min = excluded.awake_min, updated_at = excluded.updated_at`)
      .bind(night.day, night.startAt, night.endAt, night.asleepMin, night.inBedMin, night.coreMin, night.deepMin, night.remMin, night.awakeMin, now));
  }
  // 過去分をまとめて送ると文が多くなるので、300文ずつに分けて書く
  for (let at = 0; at < statements.length; at += 300) await env.DB.batch(statements.slice(at, at + 300));
  return { metrics, nights: payload.nights.length, weights };
}
