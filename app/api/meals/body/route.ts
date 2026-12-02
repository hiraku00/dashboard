import { ensureSchema } from "@/db";
import { isMealDay } from "@/app/lib/meal-input";
import { deleteBodyLog, saveBodyLog } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";

/** PUT { day, weightKg, bodyFatPct? }: その日の体重(と体脂肪率)を記録する(同じ日は置き換え)。DELETE ?day=: その日の記録を消す。 */
export const PUT = route(async (request: Request) => {
  const body = await request.json().catch(() => null) as { day?: unknown; weightKg?: unknown; bodyFatPct?: unknown } | null;
  if (!body || typeof body.day !== "string" || !isMealDay(body.day)) return Response.json({ error: "dayはYYYY-MM-DDの実在する日で指定してください。" }, { status: 400 });
  const weight = Number(body.weightKg);
  if (!(weight >= 20 && weight <= 300)) return Response.json({ error: "体重は20〜300kgにしてください。" }, { status: 400 });
  const fatRaw = body.bodyFatPct === null || body.bodyFatPct === undefined || body.bodyFatPct === "" ? null : Number(body.bodyFatPct);
  if (fatRaw !== null && !(fatRaw >= 2 && fatRaw <= 70)) return Response.json({ error: "体脂肪率は2〜70%にしてください。" }, { status: 400 });
  await ensureSchema({ seed: false });
  await saveBodyLog(body.day, Math.round(weight * 10) / 10, fatRaw === null ? null : Math.round(fatRaw * 10) / 10);
  return Response.json({ ok: true, day: body.day });
});

export const DELETE = route(async (request: Request) => {
  const day = new URL(request.url).searchParams.get("day") ?? "";
  if (!isMealDay(day)) return Response.json({ error: "dayはYYYY-MM-DDの実在する日で指定してください。" }, { status: 400 });
  await ensureSchema({ seed: false });
  return Response.json({ ok: true, day, deleted: await deleteBodyLog(day) });
});
