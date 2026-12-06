import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { ensureSchema } from "@/db";
import { POST } from "@/app/api/health/daily/route";
import { healthModel } from "@/app/lib/queries/health";

// ヘルスケアの受け取り(POST /api/health/daily、docs/health-shortcut.md)を、実際の(ephemeralな)D1で確かめる。

beforeAll(async () => {
  await ensureSchema({ seed: false });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const post = async (body: unknown) => {
  const response = await POST(new Request("http://x/api/health/daily", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { status: response.status, body: (await response.json()) as Json };
};

test("values are saved per day, a resend replaces them, and a missing value keeps the saved one", async () => {
  const first = await post({ days: [{ day: "2026-11-01", steps: "8,000", activeKcal: 400, restingHr: 60 }] });
  expect(first.status).toBe(200);
  expect(first.body).toMatchObject({ ok: true, days: 1, metrics: 3, warnings: [] });
  await post({ days: [{ day: "2026-11-01", steps: 9000, activeKcal: "" }] });
  const model = await healthModel("2026-11-01", "2026-11-01");
  expect(model.days[0].metrics).toEqual({ steps: 9000, active_kcal: 400, resting_hr: 60 });
  expect(model.lastReceivedAt).not.toBe(null);
});

test("the health weight replaces the meal log's weight, and keeps its body fat when none is sent", async () => {
  await env.DB.prepare("INSERT INTO body_logs (day,weight_kg,body_fat_pct,created_at,updated_at) VALUES ('2026-11-02', 71, 20, 'x', 'x')").run();
  await post({ days: [{ day: "2026-11-02", weightKg: 70.44 }] });
  expect(await env.DB.prepare("SELECT weight_kg, body_fat_pct FROM body_logs WHERE day = '2026-11-02'").first()).toEqual({ weight_kg: 70.4, body_fat_pct: 20 });
  await post({ days: [{ day: "2026-11-03", bodyFatPct: 0.19 }] });
  expect(await env.DB.prepare("SELECT 1 FROM body_logs WHERE day = '2026-11-03'").first()).toBe(null);
});

test("sleep is saved for the day you woke up and read back with the range", async () => {
  const sent = await post({ sleepFrom: "2026-11-05", sleep: [
    { start: "2026-11-04T23:30:00+07:00", end: "2026-11-05T03:00:00+07:00", stage: "Core" },
    { start: "2026-11-05T03:00:00+07:00", end: "2026-11-05T06:45:00+07:00", stage: "Deep" },
  ] });
  expect(sent.body).toMatchObject({ nights: 1 });
  const model = await healthModel("2026-11-04", "2026-11-05");
  expect(model.days.map((day) => day.day)).toEqual(["2026-11-04", "2026-11-05"]);
  expect(model.days[1].sleep).toMatchObject({ startAt: "2026-11-04T23:30+07:00", endAt: "2026-11-05T06:45+07:00", asleepMin: 435, deepMin: 225, coreMin: 210 });
});

test("a body that is not the expected shape is refused", async () => {
  expect((await post({ days: "x" })).status).toBe(400);
});
