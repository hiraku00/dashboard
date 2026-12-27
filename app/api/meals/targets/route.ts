import { ensureSchema } from "@/db";
import { isMealDay } from "@/app/lib/meal-input";
import { NUTRIENT_KEYS } from "@/app/lib/meal-nutrients";
import { dailyTargets, estimatedEnergy, targetInputError, targetRowFrom, type TargetMode } from "@/app/lib/meal-targets";
import { saveTarget } from "@/app/lib/meal-store";
import { route } from "@/app/lib/route";
import { mealToday } from "@/app/lib/meal-time";
import { env } from "cloudflare:workers";

/** GET /api/meals/targets?date=: その日に効く目標の行と、計算後の栄養素ごとの目安(設定していなければ row は null で、既定の値)。 */
export const GET = route(async (request: Request) => {
  const date = new URL(request.url).searchParams.get("date") ?? mealToday();
  if (!isMealDay(date)) return Response.json({ error: "dateはYYYY-MM-DDの実在する日で指定してください。" }, { status: 400 });
  await ensureSchema({ seed: false });
  const found = await env.DB.prepare(`SELECT effective_from, mode, profile, kcal, pfc, overrides FROM meal_targets
    ORDER BY (effective_from <= ?1) DESC, CASE WHEN effective_from <= ?1 THEN effective_from END DESC, effective_from ASC LIMIT 1`).bind(date).first<Record<string, unknown>>();
  const row = found ? targetRowFrom(found) : null;
  return Response.json({ row, targets: dailyTargets(row, date) });
});

/** PUT { effectiveFrom, mode: 'calc'|'manual', profile, kcal?, pfc: {p,f,c}, overrides? }: 目標を保存する(同じ effectiveFrom は置き換え)。
 *  calc のときの kcal は、サーバーが身長・体重・活動量から計算し直す(画面の値は信じない)。 */
export const PUT = route(async (request: Request) => {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return Response.json({ error: "本文がJSONではありません。" }, { status: 400 });
  const effectiveFrom = body.effectiveFrom;
  if (typeof effectiveFrom !== "string" || !isMealDay(effectiveFrom)) return Response.json({ error: "effectiveFromはYYYY-MM-DDの実在する日で指定してください。" }, { status: 400 });
  const mode = body.mode as TargetMode;
  const draft = targetRowFrom({ effective_from: effectiveFrom, mode, profile: body.profile, kcal: body.kcal, pfc: body.pfc, overrides: body.overrides });
  // 壊れた入力を既定で埋めずに断るため、検証は生の値でも行う
  const raw = (body.profile ?? {}) as Record<string, unknown>;
  const pfcRaw = (body.pfc ?? {}) as Record<string, unknown>;
  if (typeof body.profile !== "object" || body.profile === null || typeof body.pfc !== "object" || body.pfc === null) return Response.json({ error: "profileとpfcが必要です。" }, { status: 400 });
  const kcal = mode === "calc" ? estimatedEnergy(draft.profile, effectiveFrom) : Number(body.kcal);
  const error = targetInputError({
    mode,
    profile: { ...draft.profile, sex: raw.sex as never, activity: raw.activity as never, birthYear: Number(raw.birthYear), heightCm: Number(raw.heightCm), weightKg: Number(raw.weightKg), kcalAdjust: Number(raw.kcalAdjust ?? 0) },
    kcal,
    pfc: { p: Number(pfcRaw.p), f: Number(pfcRaw.f), c: Number(pfcRaw.c) },
  });
  if (error) return Response.json({ error }, { status: 400 });
  const overrides = Object.fromEntries(Object.entries((body.overrides ?? {}) as Record<string, unknown>).filter(([key, value]) => (NUTRIENT_KEYS as string[]).includes(key) && typeof value === "number" && value > 0 && value < 100_000));
  await ensureSchema({ seed: false });
  await saveTarget({ effectiveFrom, mode, profile: draft.profile, kcal, pfc: draft.pfc, overrides });
  return Response.json({ ok: true, effectiveFrom, kcal });
});
