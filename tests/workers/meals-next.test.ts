import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { ensureSchema } from "@/db";
import { GET as listGet, POST as createPost } from "@/app/api/meals/route";
import { POST as mealPost } from "@/app/api/meals/[id]/route";
import { GET as foodsGet, POST as foodsPost } from "@/app/api/meals/foods/route";
import { GET as targetsGet, PUT as targetsPut } from "@/app/api/meals/targets/route";
import { GET as historyGet } from "@/app/api/meals/history/route";
import { GET as statsGet } from "@/app/api/meals/stats/route";
import { DELETE as bodyDelete, PUT as bodyPut } from "@/app/api/meals/body/route";

// 食事の「目標・履歴から記録・複製・推移・体重」(docs/meal-next-design.md)のAPIを、実際の(ephemeralな)D1で確かめる。

beforeAll(async () => {
  await ensureSchema({ seed: false });
});

const assertion = (payload: Record<string, unknown>) => {
  const part = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${part({ alg: "RS256", kid: "test" })}.${part(payload)}.signature`;
};
const SERVICE = { "cf-access-jwt-assertion": assertion({ common_name: "test-client.access", sub: "" }) };
const BROWSER = { "cf-access-jwt-assertion": assertion({ email: "someone@example.com", sub: "user" }) };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const json = (method: string, body: unknown, headers: Record<string, string> = BROWSER) =>
  new Request("http://x/api", { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const model = async (date: string) => (await (await listGet(new Request(`http://x/api/meals?date=${date}`))).json()) as Json;

const PROFILE = { sex: "male", birthYear: 1990, heightCm: 172, weightKg: 68, activity: "normal", kcalAdjust: -300 };
const PFC = { p: 20, f: 25, c: 55 };

async function recordPicked(picked: unknown[], fields: Record<string, string> = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ eatenAt: "2026-12-01T19:30:00+07:00", mealType: "dinner", placeKind: "home", placeName: "", note: "", ...fields })) form.set(key, value);
  form.set("pickedItems", JSON.stringify(picked));
  const response = await createPost(new Request("http://x/api/meals", { method: "POST", headers: BROWSER, body: form }));
  return { response, body: (await response.json()) as Json };
}

describe("targets", () => {
  test("rejects bad input, computes kcal on the server in calc mode, and a day uses the target that was in effect then", async () => {
    expect((await targetsPut(json("PUT", { effectiveFrom: "2026-11-01", mode: "calc", profile: PROFILE, pfc: { p: 20, f: 25, c: 50 } }))).status).toBe(400);
    expect((await targetsPut(json("PUT", { effectiveFrom: "2026-11-01", mode: "calc", profile: { ...PROFILE, heightCm: 20 }, pfc: PFC }))).status).toBe(400);
    expect((await targetsPut(json("PUT", { effectiveFrom: "2026-11-01", mode: "manual", profile: PROFILE, kcal: 300, pfc: PFC }))).status).toBe(400);

    const saved = (await (await targetsPut(json("PUT", { effectiveFrom: "2026-11-01", mode: "calc", profile: PROFILE, kcal: 1, pfc: PFC }))).json()) as Json;
    expect(saved.kcal).toBe(Math.round(22.5 * 68 * 1.75 - 300));       // 画面の kcal(1)は信じない
    await targetsPut(json("PUT", { effectiveFrom: "2026-12-01", mode: "manual", profile: PROFILE, kcal: 1800, pfc: PFC, overrides: { salt: 6 } }));
    // 同じ日に直すと置き換わる(1行のまま)
    await targetsPut(json("PUT", { effectiveFrom: "2026-12-01", mode: "manual", profile: PROFILE, kcal: 1900, pfc: PFC, overrides: { salt: 6 } }));
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM meal_targets WHERE effective_from = '2026-12-01'").first<{ n: number }>())!.n).toBe(1);

    const old = (await (await targetsGet(new Request("http://x/api/meals/targets?date=2026-11-15"))).json()) as Json;
    expect(old.row.mode).toBe("calc");
    expect(old.targets.kcal.value).toBe(saved.kcal);
    const now = (await (await targetsGet(new Request("http://x/api/meals/targets?date=2026-12-02"))).json()) as Json;
    expect(now.targets.kcal.value).toBe(1900);
    expect(now.targets.salt).toEqual({ value: 6, direction: "max" });
    // 画面(/meals)の読み取りにも、その日に効く目標が入る
    expect((await model("2026-11-15")).target.kcal).toBe(saved.kcal);
    expect((await model("2026-12-02")).target.kcal).toBe(1900);
    // いちばん早い設定より前の日は、いちばん早い設定を使う
    expect((await model("2026-10-01")).target.effectiveFrom).toBe("2026-11-01");
  });
});

describe("recording from history / search", () => {
  async function seed() {
    await foodsPost(json("POST", { foods: [{ foodCode: "P-RICE", name: "水稲めし 精白米", values: { kcal: 156, protein: 2.5, carbs: 35.6 } }] }, SERVICE));
  }

  test("a food from the table is saved confirmed with nutrients computed on the server; a past item is re-read from D1 (the client sends only its id and grams)", async () => {
    await seed();
    const first = await recordPicked([{ kind: "food", foodCode: "P-RICE", label: "ご飯", grams: 200 }]);
    expect(first.response.status).toBe(201);
    expect(first.body.status).toBe("confirmed");
    const day = await model("2026-12-01");
    const meal = day.meals.find((entry: Json) => entry.id === first.body.id);
    expect(meal.totals.kcal).toBeCloseTo(312, 1);
    const itemId = (await env.DB.prepare("SELECT id FROM meal_items WHERE meal_id = ?").bind(first.body.id).first<{ id: string }>())!.id;

    // 履歴には、同じ名前がまとまって出る
    await recordPicked([{ kind: "past", itemId, grams: 100 }], { eatenAt: "2026-11-25T19:30:00+07:00" });
    const history = (await (await historyGet(new Request("http://x/api/meals/history?mealType=dinner&q=ご飯"))).json()) as Json;
    const found = history.items.filter((item: Json) => item.name === "ご飯");
    expect(found).toHaveLength(1);
    expect(found[0].count).toBeGreaterThanOrEqual(2);
    expect(found[0].per100.kcal).toBe(156);

    // parts=1 は、品目を食材に分けて返す(量は、最後に記録した品目の重さに合わせる)。付けなければ返さない
    expect(found[0].parts).toBeUndefined();
    const split = (await (await historyGet(new Request("http://x/api/meals/history?parts=1&q=ご飯"))).json()) as Json;
    expect(split.items.find((item: Json) => item.name === "ご飯").parts).toMatchObject([{ foodCode: "P-RICE", label: "ご飯", grams: found[0].grams }]);

    // 過去の品目は、量だけ変えて、栄養は D1 の値から計算される
    const copy = await recordPicked([{ kind: "past", itemId, grams: 50 }], { eatenAt: "2026-11-26T12:00:00+07:00", mealType: "lunch" });
    expect(copy.response.status).toBe(201);
    const meal3 = (await model("2026-11-26")).meals.find((entry: Json) => entry.id === copy.body.id);
    expect(meal3.totals.kcal).toBeCloseTo(78, 1);
    expect(meal3.items[0].name).toBe("ご飯");
  });

  test("refuses bad input: unknown food, unknown past item, no/invalid grams, empty list, bad JSON", async () => {
    expect((await recordPicked([{ kind: "food", foodCode: "NOPE", label: "x", grams: 100 }])).response.status).toBe(400);
    expect((await recordPicked([{ kind: "past", itemId: "00000000-0000-4000-8000-000000000000", grams: 100 }])).response.status).toBe(400);
    expect((await recordPicked([{ kind: "food", foodCode: "P-RICE", label: "ご飯", grams: 0 }])).response.status).toBe(400);
    expect((await recordPicked([])).response.status).toBe(400);
    const form = new FormData();
    for (const [key, value] of Object.entries({ eatenAt: "2026-12-01T19:30:00+07:00", mealType: "dinner", placeKind: "home", placeName: "", note: "", pickedItems: "{" })) form.set(key, value);
    expect((await createPost(new Request("http://x/api/meals", { method: "POST", headers: BROWSER, body: form }))).status).toBe(400);
  });

  test("the history API validates the meal type", async () => {
    expect((await historyGet(new Request("http://x/api/meals/history?mealType=brunch"))).status).toBe(400);
  });
});

describe("copying a meal", () => {
  test("copies the items and place of a confirmed meal (not the photo or memo) to a new time; refuses an unconfirmed one", async () => {
    await foodsPost(json("POST", { foods: [{ foodCode: "C-EGG", name: "卵", values: { kcal: 142, protein: 12.2 } }] }, SERVICE));
    const original = await recordPicked([{ kind: "food", foodCode: "C-EGG", label: "ゆで卵", grams: 100 }], { placeKind: "out", placeName: "ร้านป้า", note: "元のメモ" });
    const response = await mealPost(json("POST", { action: "copy", eatenAt: "2026-11-27T08:00:00+07:00", mealType: "breakfast" }), context(original.body.id));
    expect(response.status).toBe(201);
    const copied = (await response.json()) as Json;
    expect(copied.id).not.toBe(original.body.id);
    const meal = (await model("2026-11-27")).meals.find((entry: Json) => entry.id === copied.id);
    expect(meal).toMatchObject({ mealType: "breakfast", placeKind: "out", placeName: "ร้านป้า", note: "", status: "confirmed", photoIds: [] });
    expect(meal.items.map((item: Json) => [item.name, item.grams])).toEqual([["ゆで卵", 100]]);
    expect(meal.totals.kcal).toBeCloseTo(142, 1);

    await env.DB.prepare("UPDATE meals SET status = 'ready' WHERE id = ?").bind(original.body.id).run();
    expect((await mealPost(json("POST", { action: "copy", eatenAt: "2026-11-27T08:00:00+07:00", mealType: "breakfast" }), context(original.body.id))).status).toBe(409);
    expect((await mealPost(json("POST", { action: "copy", eatenAt: "bad", mealType: "breakfast" }), context(original.body.id))).status).toBe(400);
    expect((await mealPost(json("POST", { action: "copy", eatenAt: "2026-11-27T08:00:00+07:00", mealType: "breakfast" }), context("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
  });
});

describe("body weight", () => {
  test("is recorded once per day (re-saving replaces it), shows as today's and the latest, can be deleted, and is validated", async () => {
    expect((await bodyPut(json("PUT", { day: "2026-11-10", weightKg: 5 }))).status).toBe(400);
    expect((await bodyPut(json("PUT", { day: "2026-11-10", weightKg: 68, bodyFatPct: 99 }))).status).toBe(400);
    expect((await bodyPut(json("PUT", { day: "nope", weightKg: 68 }))).status).toBe(400);
    await bodyPut(json("PUT", { day: "2026-11-10", weightKg: 68.04, bodyFatPct: 12 }));
    await bodyPut(json("PUT", { day: "2026-11-10", weightKg: 67.5 }));
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM body_logs WHERE day = '2026-11-10'").first<{ n: number }>())!.n).toBe(1);
    const same = await model("2026-11-10");
    expect(same.body.today).toEqual({ day: "2026-11-10", weightKg: 67.5, bodyFatPct: null });
    expect(same.body.previous).toBeNull();
    const later = await model("2026-11-12");
    expect(later.body.today).toBeNull();
    expect(later.body.latest.weightKg).toBe(67.5);
    expect(later.body.previous.weightKg).toBe(67.5);
    await bodyPut(json("PUT", { day: "2026-11-12", weightKg: 67 }));
    const next = await model("2026-11-12");
    expect([next.body.today.weightKg, next.body.latest.weightKg, next.body.previous.weightKg]).toEqual([67, 67, 67.5]);
    await bodyDelete(new Request("http://x/api/meals/body?day=2026-11-12", { method: "DELETE" }));
    expect(((await (await bodyDelete(new Request("http://x/api/meals/body?day=2026-11-10", { method: "DELETE" }))).json()) as Json).deleted).toBe(true);
    expect((await model("2026-11-12")).body.latest).toBeNull();
  });
});

describe("stats", () => {
  test("sums meals per day from the cached totals, counts only analysed meals, and limits the range to 92 days", async () => {
    await foodsPost(json("POST", { foods: [{ foodCode: "S-RICE", name: "ご飯S", values: { kcal: 100, protein: 2 } }] }, SERVICE));
    await recordPicked([{ kind: "food", foodCode: "S-RICE", label: "ご飯", grams: 200 }], { eatenAt: "2026-10-01T08:00:00+07:00", mealType: "breakfast" });
    await recordPicked([{ kind: "food", foodCode: "S-RICE", label: "ご飯", grams: 100 }], { eatenAt: "2026-10-01T19:00:00+07:00", mealType: "dinner", placeKind: "out", placeName: "店" });
    const pending = new FormData();
    for (const [key, value] of Object.entries({ eatenAt: "2026-10-01T12:00:00+07:00", mealType: "lunch", placeKind: "home", placeName: "", note: "" })) pending.set(key, value);
    pending.append("photo", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0xff, 0xd9])], "m.jpg", { type: "image/jpeg" }));
    await createPost(new Request("http://x/api/meals", { method: "POST", headers: BROWSER, body: pending }));
    const stats = (await (await statsGet(new Request("http://x/api/meals/stats?from=2026-09-29&to=2026-10-03"))).json()) as Json;
    expect(stats.days).toHaveLength(1);
    expect(stats.days[0]).toMatchObject({ day: "2026-10-01", mealCount: 2, outCount: 1, pending: 1 });
    expect(stats.days[0].totals.kcal).toBeCloseTo(300, 1);
    expect(stats.days[0].mealTypeKcal).toMatchObject({ breakfast: 200, dinner: 100, lunch: 0 });
    expect(stats.targets.length).toBeGreaterThan(0);

    expect((await statsGet(new Request("http://x/api/meals/stats?from=2026-01-01&to=2026-12-31"))).status).toBe(400);
    expect((await statsGet(new Request("http://x/api/meals/stats?from=2026-10-03&to=2026-10-01"))).status).toBe(400);
  });
});

describe("the added nutrients", () => {
  test("a food's phosphorus, zinc, folate and cholesterol are stored, found by search, and an item saved before them stays unknown after a hand edit", async () => {
    await foodsPost(json("POST", { foods: [{ foodCode: "N-LIVER", name: "レバー", values: { kcal: 100, phosphorus: 300, zinc: 3.2, folate: 1000, cholesterol: 370 } }] }, SERVICE));
    const hit = (await (await foodsGet(new Request("http://x/api/meals/foods?q=レバー"))).json()) as Json;
    expect(hit.foods[0].per100).toMatchObject({ phosphorus: 300, zinc: 3.2, folate: 1000, cholesterol: 370 });

    const recorded = await recordPicked([{ kind: "food", foodCode: "N-LIVER", label: "レバー", grams: 50 }]);
    const fresh = (await model("2026-12-01")).meals.find((entry: Json) => entry.id === recorded.body.id);
    expect(fresh.items[0].hasExtra).toBe(true);
    expect(fresh.totals.cholesterol).toBeCloseTo(185, 1);

    // 古い記録(キーが無い per100)は「不明」。画面で直して保存しても、0 と記録しない
    await env.DB.prepare("UPDATE meal_items SET per100 = ? WHERE meal_id = ?").bind(JSON.stringify({ kcal: 100 }), recorded.body.id).run();
    const old = (await model("2026-12-01")).meals.find((entry: Json) => entry.id === recorded.body.id);
    expect(old.items[0].hasExtra).toBe(false);
    const { PUT } = await import("@/app/api/meals/[id]/route");
    const item = old.items[0];
    await PUT(json("PUT", { confirm: true, items: [{ name: item.name, grams: 80, source: "manual", per100: item.per100, extraUnknown: !item.hasExtra, ingredients: item.ingredients, detail: item.detail }] }), context(recorded.body.id));
    const after = (await model("2026-12-01")).meals.find((entry: Json) => entry.id === recorded.body.id);
    expect(after.items[0].hasExtra).toBe(false);
    expect(after.items[0].grams).toBe(80);
  });
});
