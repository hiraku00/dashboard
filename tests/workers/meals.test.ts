import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { ensureSchema } from "@/db";
import { GET as listGet, POST as createPost } from "@/app/api/meals/route";
import { GET as pendingGet } from "@/app/api/meals/pending/route";
import { DELETE as mealDelete, POST as mealPost, PUT as mealPut } from "@/app/api/meals/[id]/route";
import { POST as analysisPost } from "@/app/api/meals/[id]/analysis/route";
import { GET as photoGet } from "@/app/api/meals/photos/[id]/route";
import { GET as foodsGet, POST as foodsPost } from "@/app/api/meals/foods/route";
import { POST as placeLinkPost } from "@/app/api/meals/place-link/route";
import { POST as menusPost } from "@/app/api/meals/menus/route";
import { DELETE as menuDelete, PUT as menuPut } from "@/app/api/meals/menus/[id]/route";
import { POST as customFoodPost } from "@/app/api/meals/custom-foods/route";
import { PUT as customFoodPut } from "@/app/api/meals/custom-foods/[code]/route";
import { GET as statusGet } from "@/app/api/meals/status/route";
import { GET as exportGet } from "@/app/api/meals/foods/export/route";
import { DELETE as photoDelete, POST as photoPost } from "@/app/api/meals/[id]/photos/route";
import { PUT as itemImagePut } from "@/app/api/meals/item-images/route";
import { GET as itemImageGet } from "@/app/api/meals/item-images/[id]/route";
import { GET as historyGet } from "@/app/api/meals/history/route";
import { emptyNutrients } from "@/app/lib/meal-nutrients";

// 食事記録のAPI: 写真つきで記録 → Mac が取りに来る(Service Token だけ) → 解析結果を戻す → 画面で直して確定、の流れと、
// 確定したものを解析結果で上書きしないこと・栄養の合計をサーバーが計算し直すことを、実際の(ephemeralな)D1とR2で確かめる。

beforeAll(async () => {
  await ensureSchema({ seed: false });
});

const assertion = (payload: Record<string, unknown>) => {
  const part = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${part({ alg: "RS256", kid: "test" })}.${part(payload)}.signature`;
};
const SERVICE = { "cf-access-jwt-assertion": assertion({ common_name: "test-client.access", sub: "" }) };
const BROWSER = { "cf-access-jwt-assertion": assertion({ email: "someone@example.com", sub: "user" }) };

// 応答の本文。テストが中身を辿るので、値の型は緩くしておく
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (method: string, body: unknown, headers: Record<string, string> = BROWSER) =>
  new Request("http://x/api", { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

async function record(fields: Record<string, string> = {}, photos: Uint8Array[] = [JPEG]) {
  const form = new FormData();
  const values = { eatenAt: "2026-12-01T12:10:00+07:00", mealType: "lunch", placeKind: "out", placeName: "ร้านป้า", note: "", ...fields };
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  for (const bytes of photos) form.append("photo", new File([bytes.buffer.slice(0) as ArrayBuffer], "meal.jpg", { type: "image/jpeg" }));
  const response = await createPost(new Request("http://x/api/meals", { method: "POST", headers: BROWSER, body: form }));
  return { response, body: (await response.json()) as Json };
}

const GAPAO = {
  name: "ガパオライス", nameTh: "ข้าวกะเพรา", grams: 350, source: "estimate", confidence: 0.8, portionNote: "皿25cm",
  per100: { ...emptyNutrients(), kcal: 150, protein: 6 }, ingredients: [{ label: "精白米 めし", grams: 200, foodCode: "01088" }],
};

async function claim(): Promise<Json[]> {
  const response = await pendingGet(new Request("http://x/api/meals/pending?limit=5", { headers: SERVICE }));
  expect(response.status).toBe(200);
  return ((await response.json()) as Json).meals;
}

describe("recording a meal", () => {
  test("stores the meal and its photo, derives the Bangkok day, and serves the photo back", async () => {
    const { response, body } = await record();
    expect(response.status).toBe(201);
    expect(body).toMatchObject({ day: "2026-12-01", status: "pending" });
    const row = await env.DB.prepare("SELECT eaten_at, status, place_name FROM meals WHERE id = ?").bind(body.id).first();
    expect(row).toEqual({ eaten_at: "2026-12-01T05:10:00.000Z", status: "pending", place_name: "ร้านป้า" });
    const photo = await env.DB.prepare("SELECT id FROM meal_photos WHERE meal_id = ?").bind(body.id).first<{ id: string }>();
    const served = await photoGet(new Request("http://x"), context(photo!.id));
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(JPEG);
    const model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    expect(model.meals.map((meal: Json) => meal.id)).toContain(body.id);
  });

  test("refuses a missing photo, too many photos, and a file that is not a JPEG", async () => {
    expect((await record({}, [])).response.status).toBe(400);
    expect((await record({}, [JPEG, JPEG, JPEG, JPEG, JPEG])).response.status).toBe(400);
    expect((await record({}, [new TextEncoder().encode("<script>")])).response.status).toBe(415);
    expect((await record({ mealType: "brunch" })).response.status).toBe(400);
  });
});

describe("keeping one photo", () => {
  const JPEG2 = new Uint8Array([...JPEG.slice(0, -2), 1, 0xff, 0xd9]);
  const JPEG3 = new Uint8Array([...JPEG.slice(0, -2), 2, 0xff, 0xd9]);
  const keep = (mealId: string, photoId: unknown) => mealPost(json("POST", { action: "keep_photo", photoId }), context(mealId));

  test("keeps the chosen photo, and removes the others from the meal, storage and R2; refused while the meal is being analysed", async () => {
    const { body } = await record({}, [JPEG, JPEG2, JPEG3]);
    const photos = ((await env.DB.prepare("SELECT id, r2_key FROM meal_photos WHERE meal_id = ? ORDER BY position").bind(body.id).all<{ id: string; r2_key: string }>()).results ?? []);
    expect(photos).toHaveLength(3);
    // 解析待ちの間は、解析に写真が要るので断る
    expect((await keep(body.id, photos[1].id)).status).toBe(409);

    await claim();
    await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id));
    expect((await keep(body.id, "not-an-id")).status).toBe(400);
    expect((await keep(body.id, crypto.randomUUID())).status).toBe(404);          // この食事の写真ではない
    expect((await keep(crypto.randomUUID(), photos[1].id)).status).toBe(404);

    const done = await keep(body.id, photos[1].id);
    expect(done.status).toBe(200);
    const left = ((await env.DB.prepare("SELECT id, position FROM meal_photos WHERE meal_id = ?").bind(body.id).all<{ id: string; position: number }>()).results ?? []);
    expect(left).toEqual([{ id: photos[1].id, position: 0 }]);
    expect(await env.FILES.get(photos[0].r2_key)).toBeNull();
    expect(await env.FILES.get(photos[2].r2_key)).toBeNull();
    expect(await env.FILES.get(photos[1].r2_key)).not.toBeNull();
    const gone = await env.DB.prepare("SELECT object_key FROM storage_objects WHERE deleted_at IS NOT NULL AND object_key IN (?, ?)").bind(photos[0].r2_key, photos[2].r2_key).all();
    expect(gone.results).toHaveLength(2);
    const model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    expect(model.meals.find((meal: Json) => meal.id === body.id).photoIds).toEqual([photos[1].id]);
    // もう1枚しかないので、もう一度押しても何も変わらない
    expect((await keep(body.id, photos[1].id)).status).toBe(200);
  });
});

describe("the Mac analysis loop", () => {
  test("only a service token can claim, and a claimed meal is not handed out twice", async () => {
    const { body } = await record({ placeName: "ร้านลุง" });
    const denied = await pendingGet(new Request("http://x/api/meals/pending", { headers: BROWSER }));
    expect(denied.status).toBe(403);
    const first = await claim();
    expect(first.map((meal) => meal.id)).toContain(body.id);
    const mine = first.find((meal) => meal.id === body.id)!;
    expect(mine).toMatchObject({ placeKind: "out", placeName: "ร้านลุง", pastItems: [] });
    expect(mine.photos).toHaveLength(1);
    expect((await claim()).map((meal) => meal.id)).not.toContain(body.id);
  });

  test("a claimed meal that never comes back is handed out again after 30 minutes", async () => {
    const { body } = await record();
    await claim();
    await env.DB.prepare("UPDATE meals SET claimed_at = ? WHERE id = ?").bind(new Date(Date.now() - 31 * 60_000).toISOString(), body.id).run();
    expect((await claim()).map((meal) => meal.id)).toContain(body.id);
  });

  test("saves a result, then the person fixes and confirms it; the server recomputes the totals", async () => {
    const { body } = await record();
    await claim();
    const saved = await analysisPost(json("POST", { status: "ready", items: [GAPAO], model: "test-model", seconds: 12, raw: "{}" }, SERVICE), context(body.id));
    expect(saved.status).toBe(200);
    let model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    let meal = model.meals.find((entry: Json) => entry.id === body.id);
    expect(meal).toMatchObject({ status: "ready" });
    expect(meal.totals.kcal).toBe(525);
    expect(meal.items[0]).toMatchObject({ name: "ガパオライス", nameTh: "ข้าวกะเพรา", grams: 350 });

    // 画面で 250g に直して確定する。クライアントが nutrients/totals を付けてきても、使わない
    const edited = await mealPut(json("PUT", { items: [{ ...GAPAO, grams: 250, source: "manual", nutrients: { kcal: 99999 }, totals: { kcal: 99999 } }], confirm: true, note: "辛め" }), context(body.id));
    expect(edited.status).toBe(200);
    model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    meal = model.meals.find((entry: Json) => entry.id === body.id);
    expect(meal).toMatchObject({ status: "confirmed", note: "辛め" });
    expect(meal.totals.kcal).toBe(375);
    const stored = await env.DB.prepare("SELECT totals FROM meals WHERE id = ?").bind(body.id).first<{ totals: string }>();
    expect(JSON.parse(stored!.totals).kcal).toBe(375);
    const log = await env.DB.prepare("SELECT status, model, seconds FROM meal_analyses WHERE meal_id = ?").bind(body.id).first();
    expect(log).toEqual({ status: "ready", model: "test-model", seconds: 12 });

    // 確定したものを、遅れて届いた解析結果で上書きしない
    const late = await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id));
    expect(late.status).toBe(409);
  });

  test("a save based on an old copy is refused, so it does not overwrite a change made elsewhere", async () => {
    const { body } = await record();
    await claim();
    await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id));
    // 同じミリ秒に続けて書いても時刻が変わるように、開いた時点の時刻を古くしておく
    await env.DB.prepare("UPDATE meals SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").bind(body.id).run();
    const opened = ((await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json).meals.find((entry: Json) => entry.id === body.id);
    expect(opened.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // 別の画面が先に直す
    expect((await mealPut(json("PUT", { items: [{ ...GAPAO, grams: 300, source: "manual" }], baseUpdatedAt: opened.updatedAt }), context(body.id))).status).toBe(200);
    // 古い写しのまま保存すると断る(品目は 300g のまま)
    const stale = await mealPut(json("PUT", { items: [{ ...GAPAO, grams: 100, source: "manual" }], confirm: true, baseUpdatedAt: opened.updatedAt }), context(body.id));
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as Json).code).toBe("stale");
    const row = await env.DB.prepare("SELECT grams FROM meal_items WHERE meal_id = ?").bind(body.id).first<{ grams: number }>();
    expect(row!.grams).toBe(300);
    // baseUpdatedAt を付けない保存(前の版のクライアント)は、今までどおり通る
    expect((await mealPut(json("PUT", { items: [{ ...GAPAO, grams: 100, source: "manual" }] }), context(body.id))).status).toBe(200);
  });

  test("a failed analysis shows its reason, can be fixed by hand, and can be analysed again", async () => {
    const { body } = await record();
    await claim();
    expect((await analysisPost(json("POST", { status: "failed", error: "claudeが時間切れでした" }, SERVICE), context(body.id))).status).toBe(200);
    const row = await env.DB.prepare("SELECT status, error FROM meals WHERE id = ?").bind(body.id).first();
    expect(row).toEqual({ status: "failed", error: "claudeが時間切れでした" });
    // 手で品目を入れて確定できる
    expect((await mealPut(json("PUT", { items: [{ ...GAPAO, source: "manual" }], confirm: true }), context(body.id))).status).toBe(200);
    // もう一度解析する
    expect((await mealPost(json("POST", { action: "reanalyze" }), context(body.id))).status).toBe(200);
    expect((await env.DB.prepare("SELECT status FROM meals WHERE id = ?").bind(body.id).first<{ status: string }>())!.status).toBe("pending");
  });

  test("the analysis endpoint refuses a browser, a bad result and an unknown meal", async () => {
    const { body } = await record();
    await claim();
    expect((await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, BROWSER), context(body.id))).status).toBe(403);
    expect((await analysisPost(json("POST", { status: "ready", items: [{ ...GAPAO, grams: -5 }] }, SERVICE), context(body.id))).status).toBe(400);
    expect((await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(crypto.randomUUID()))).status).toBe(404);
  });

  test("a meal still being analysed cannot be edited, and an empty meal cannot be confirmed", async () => {
    const { body } = await record();
    await claim();
    expect((await mealPut(json("PUT", { items: [GAPAO] }), context(body.id))).status).toBe(409);
    await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id));
    expect((await mealPut(json("PUT", { items: [], confirm: true }), context(body.id))).status).toBe(400);
  });
});

describe("the analysis's grounds and the memo", () => {
  const DETAIL = { observations: "平皿にご飯と炒め物", portionBasis: "皿25cm、ご飯は1/3 → 約200g", alternatives: ["ガパオ(鶏)"], dishRef: "gapao_moo", eatenRatio: 0.5, cooking: "stir_fry", flags: ["量が多い"] };
  const NOTES = { memoApplied: ["ご飯大盛りなので1.4倍にした"], assumptions: ["砂糖は5gと置いた"], questions: ["豚ですか、鶏ですか"] };

  test("the notes, the grounds and the prompt version are stored and shown; saving by hand keeps the grounds", async () => {
    const { body } = await record({ note: "ご飯大盛り" });
    await claim();
    const saved = await analysisPost(json("POST", { status: "ready", items: [{ ...GAPAO, detail: DETAIL }], notes: NOTES, promptVersion: "2", model: "m", seconds: 9, raw: "{}" }, SERVICE), context(body.id));
    expect(saved.status).toBe(200);
    expect(await env.DB.prepare("SELECT prompt_version FROM meal_analyses WHERE meal_id = ?").bind(body.id).first()).toEqual({ prompt_version: "2" });
    const read = async () => {
      const model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
      return model.meals.find((meal: Json) => meal.id === body.id) as Json;
    };
    let meal = await read();
    expect(meal.notes).toEqual(NOTES);
    expect(meal.items[0].detail).toEqual(DETAIL);
    // 画面で直して保存しても、根拠は(画面が送り返すので)残り、補足も残る
    await mealPut(json("PUT", { items: [{ ...GAPAO, grams: 300, source: "manual", detail: DETAIL }] }), context(body.id));
    meal = await read();
    expect(meal.items[0]).toMatchObject({ grams: 300, detail: DETAIL });
    expect(meal.notes).toEqual(NOTES);
    // 不正な根拠・補足は断る
    expect((await analysisPost(json("POST", { status: "ready", items: [{ ...GAPAO, detail: { eatenRatio: 3 } }] }, SERVICE), context(body.id))).status).toBe(400);
    expect((await analysisPost(json("POST", { status: "ready", items: [GAPAO], notes: { questions: "x" } }, SERVICE), context(body.id))).status).toBe(400);
  });

  test("an analysis without notes or detail still saves (older clients)", async () => {
    const { body } = await record();
    await claim();
    expect((await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id))).status).toBe(200);
    const model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    const meal = model.meals.find((entry: Json) => entry.id === body.id) as Json;
    expect(meal.notes).toEqual({ memoApplied: [], assumptions: [], questions: [] });
    expect(meal.items[0].detail).toMatchObject({ eatenRatio: 1, flags: [] });
  });

  test("re-analysing with a memo rewrites the memo first, and the Mac gets the new memo", async () => {
    const { body } = await record({ note: "辛め" });
    await claim();
    await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id));
    const response = await mealPost(json("POST", { action: "reanalyze", note: "  辛め。\nご飯大盛り。半分残した  " }), context(body.id));
    expect(response.status).toBe(200);
    expect(await env.DB.prepare("SELECT status, note FROM meals WHERE id = ?").bind(body.id).first()).toEqual({ status: "pending", note: "辛め。 ご飯大盛り。半分残した" });
    const claimed = await claim();
    expect(claimed.find((meal) => meal.id === body.id)!.note).toBe("辛め。 ご飯大盛り。半分残した");
    // メモを渡さない解析し直しは、メモをそのままにする。文字でないメモは断る
    await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id));
    expect((await mealPost(json("POST", { action: "reanalyze" }), context(body.id))).status).toBe(200);
    expect((await env.DB.prepare("SELECT note FROM meals WHERE id = ?").bind(body.id).first<{ note: string }>())!.note).toBe("辛め。 ご飯大盛り。半分残した");
    expect((await mealPost(json("POST", { action: "reanalyze", note: 5 }), context(body.id))).status).toBe(400);
  });

  test("answers to the questions are kept apart from the memo, merged by question, and passed to the Mac", async () => {
    const { body } = await record({ note: "辛め" });
    await claim();
    await analysisPost(json("POST", { status: "ready", items: [GAPAO], notes: { questions: ["肉は鶏肉でしたか?", "ご飯は全部食べましたか?"] } }, SERVICE), context(body.id));
    const first = [{ question: "肉は鶏肉でしたか?", answer: "いいえ" }, { question: "ご飯は全部食べましたか?", answer: " 半分 \n残した " }, { question: "空の答え", answer: "  " }];
    expect((await mealPost(json("POST", { action: "reanalyze", answers: first }), context(body.id))).status).toBe(200);
    const row = await env.DB.prepare("SELECT note, analysis_answers FROM meals WHERE id = ?").bind(body.id).first<{ note: string; analysis_answers: string }>();
    // メモはそのまま。答えは別に持つ(空の答えは捨てる)
    expect(row!.note).toBe("辛め");
    const expected = [{ question: "肉は鶏肉でしたか?", answer: "いいえ" }, { question: "ご飯は全部食べましたか?", answer: "半分 残した" }];
    expect(JSON.parse(row!.analysis_answers)).toEqual(expected);
    expect((await claim()).find((meal) => meal.id === body.id)!.answers).toEqual(expected);
    // 次の答えは前の答えに足す(同じ質問は置き換え、後ろへ)。メモも一緒に変えられる
    await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id));
    expect((await mealPost(json("POST", { action: "reanalyze", note: "辛め。汁は残した", answers: [{ question: "肉は鶏肉でしたか?", answer: "はい" }] }), context(body.id))).status).toBe(200);
    const model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    const meal = model.meals.find((entry: Json) => entry.id === body.id) as Json;
    expect(meal.note).toBe("辛め。汁は残した");
    expect(meal.answers).toEqual([{ question: "ご飯は全部食べましたか?", answer: "半分 残した" }, { question: "肉は鶏肉でしたか?", answer: "はい" }]);
    // 形の違う答えは断る
    await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id));
    expect((await mealPost(json("POST", { action: "reanalyze", answers: "はい" }), context(body.id))).status).toBe(400);
    expect((await mealPost(json("POST", { action: "reanalyze", answers: [{ question: "q", answer: 1 }] }), context(body.id))).status).toBe(400);
  });
});

describe("past meals at the same place", () => {
  test("a confirmed meal at the shop is passed to the next analysis as a hint", async () => {
    const place = `ร้านทดสอบ${crypto.randomUUID().slice(0, 6)}`;
    const first = await record({ placeName: place });
    await claim();
    await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(first.body.id));
    await mealPut(json("PUT", { items: [{ ...GAPAO, grams: 300, source: "manual" }], confirm: true }), context(first.body.id));
    const second = await record({ placeName: place });
    const claimed = await claim();
    expect(claimed.find((meal) => meal.id === second.body.id)!.pastItems).toEqual([{ name: "ガパオライス", grams: 300 }]);
  });
});

describe("deleting a meal", () => {
  test("hides it from the list and its photo", async () => {
    const { body } = await record();
    const photo = await env.DB.prepare("SELECT id FROM meal_photos WHERE meal_id = ?").bind(body.id).first<{ id: string }>();
    expect(((await (await mealDelete(new Request("http://x", { method: "DELETE" }), context(body.id))).json()) as Json).deleted).toBe(true);
    const model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    expect(model.meals.map((meal: Json) => meal.id)).not.toContain(body.id);
    expect((await photoGet(new Request("http://x"), context(photo!.id))).status).toBe(404);
  });
});

describe("the shop's map link", () => {
  const readLink = async (text: string) => {
    const response = await placeLinkPost(json("POST", { text }));
    return { status: response.status, body: (await response.json()) as Json };
  };

  test("follows a Google Maps short link and reads the shop name and pin", async () => {
    const { status, body } = await readLink("https://maps.app.goo.gl/shop");
    expect(status).toBe(200);
    expect(body).toEqual({ url: "https://maps.app.goo.gl/shop", name: "ร้านป้า Gapao", lat: 13.75631, lng: 100.50189, resolved: true });
  });

  test("does not follow a redirect that leaves Google Maps, nor loop forever; keeps the link and the shared name", async () => {
    expect((await readLink("ร้านลุง\nhttps://maps.app.goo.gl/evil")).body).toEqual({ url: "https://maps.app.goo.gl/evil", name: "ร้านลุง", lat: null, lng: null, resolved: false });
    expect((await readLink("https://maps.app.goo.gl/loop")).body).toMatchObject({ resolved: false, name: null });
  });

  test("a link to another site is kept as is, without fetching it", async () => {
    expect((await readLink("Wongnai の店ページ\nhttps://www.wongnai.com/restaurants/x")).body).toEqual({ url: "https://www.wongnai.com/restaurants/x", name: "Wongnai の店ページ", lat: null, lng: null, resolved: false });
  });

  test("text without a link is refused", async () => {
    expect((await readLink("ร้านป้า")).status).toBe(400);
  });

  test("is stored with the meal, shown with it, offered with the recent shop, and can be changed later along with the time", async () => {
    const place = `ร้านลิงก์${crypto.randomUUID().slice(0, 6)}`;
    const { body } = await record({ placeName: place, placeUrl: "https://maps.app.goo.gl/shop" });
    let model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    expect(model.meals.find((meal: Json) => meal.id === body.id).placeUrl).toBe("https://maps.app.goo.gl/shop");
    expect(model.recentPlaces).toContainEqual({ name: place, url: "https://maps.app.goo.gl/shop" });
    expect((await record({ placeUrl: "javascript:alert(1)" })).response.status).toBe(400);

    await claim();
    await analysisPost(json("POST", { status: "ready", items: [GAPAO] }, SERVICE), context(body.id));
    // 時刻を前の日の夜に、場所を家に直す(家にすると、店名とリンクは消える)
    const edited = await mealPut(json("PUT", { items: [GAPAO], eatenAt: "2026-11-30T20:00:00+07:00", mealType: "dinner", placeKind: "home" }), context(body.id));
    expect(edited.status).toBe(200);
    const row = await env.DB.prepare("SELECT eaten_at, day, meal_type, place_kind, place_name, place_url FROM meals WHERE id = ?").bind(body.id).first();
    expect(row).toEqual({ eaten_at: "2026-11-30T13:00:00.000Z", day: "2026-11-30", meal_type: "dinner", place_kind: "home", place_name: "", place_url: "" });
    model = (await (await listGet(new Request("http://x/api/meals?date=2026-11-30"))).json()) as Json;
    expect(model.meals.map((meal: Json) => meal.id)).toContain(body.id);
  });
});

describe("my menus and my own foods", () => {
  const ctx = (code: string) => ({ params: Promise.resolve({ code }) });
  const model = async (date = "2026-12-01") => (await (await listGet(new Request(`http://x/api/meals?date=${date}`))).json()) as Json;

  async function seedFoods() {
    await foodsPost(json("POST", { foods: [
      { foodCode: "M-CHICKEN", name: "若どり むね 皮つき 生", values: { kcal: 133, protein: 21.3, fat: 5.9 } },
      { foodCode: "M-RICE", name: "水稲めし 精白米", values: { kcal: 156, protein: 2.5, carbs: 35.6 } },
    ] }, SERVICE));
  }

  test("a custom food is made from a label (per serving → per 100 g), is found first in a search, and can be edited", async () => {
    const created = await customFoodPost(json("POST", { name: "シラチャー(ボトル)", basisGrams: 15, values: { kcal: 15, carbs: 3.5, fiber: 0.3 }, sodiumMg: 450, note: "ボトルの表示 15gあたり" }));
    expect(created.status).toBe(201);
    const food = (await created.json()) as Json;
    expect(food.foodCode).toMatch(/^C[0-9a-f]{8}$/);
    expect(food.per100.kcal).toBe(100);
    const found = (await (await foodsGet(new Request("http://x/api/meals/foods?q=シラチャー"))).json()) as Json;
    expect(found.foods[0]).toMatchObject({ foodCode: food.foodCode, custom: true, note: "ボトルの表示 15gあたり", per100: { kcal: 100 } });
    expect((await model()).customFoods.map((entry: Json) => entry.foodCode)).toContain(food.foodCode);

    expect((await customFoodPut(json("PUT", { name: "シラチャー(ボトル)", basisGrams: 100, values: { kcal: 90 } }), ctx(food.foodCode))).status).toBe(200);
    expect((await env.DB.prepare("SELECT kcal FROM food_composition WHERE food_code = ?").bind(food.foodCode).first<{ kcal: number }>())!.kcal).toBe(90);
    // 成分表の食品は直せない・不正な値は断る
    expect((await customFoodPut(json("PUT", { name: "x", basisGrams: 100, values: { kcal: 1 } }), ctx("M-RICE"))).status).toBe(404);
    expect((await customFoodPost(json("POST", { name: "x", basisGrams: 100, values: {} }))).status).toBe(400);
  });

  test("a menu is created, listed with each food's values, edited and deleted", async () => {
    await seedFoods();
    const created = await menusPost(json("POST", { name: "夜の定番", mealType: "dinner", items: [{ foodCode: "M-CHICKEN", label: "鶏むね(皮つき)", grams: 270 }, { foodCode: "M-RICE", label: "ご飯", grams: 200 }] }));
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as Json;
    let menu = (await model()).menus.find((entry: Json) => entry.id === id);
    expect(menu).toMatchObject({ name: "夜の定番", mealType: "dinner", useCount: 0 });
    expect(menu.items.map((item: Json) => [item.label, item.grams, item.per100.kcal])).toEqual([["鶏むね(皮つき)", 270, 133], ["ご飯", 200, 156]]);

    expect((await menuPut(json("PUT", { name: "夜の定番(増量)", mealType: "dinner", items: [{ foodCode: "M-CHICKEN", label: "鶏むね(皮つき)", grams: 300 }] }), context(id))).status).toBe(200);
    menu = (await model()).menus.find((entry: Json) => entry.id === id);
    expect(menu).toMatchObject({ name: "夜の定番(増量)" });
    expect(menu.items).toHaveLength(1);

    // 成分表に無い食品・不正な本文は断る。無いメニューは404
    expect((await menusPost(json("POST", { name: "x", items: [{ foodCode: "NOPE", label: "謎", grams: 10 }] }))).status).toBe(400);
    expect((await menusPost(json("POST", { name: "", items: [] }))).status).toBe(400);
    expect((await menuPut(json("PUT", { name: "x", items: [{ foodCode: "M-RICE", label: "ご飯", grams: 10 }] }), context(crypto.randomUUID()))).status).toBe(404);

    expect(((await (await menuDelete(new Request("http://x", { method: "DELETE" }), context(id))).json()) as Json).deleted).toBe(true);
    expect((await model()).menus.map((entry: Json) => entry.id)).not.toContain(id);
  });

  test("recording from a menu needs no photo or analysis: it is saved confirmed, with nutrients from the table at the day's grams, and counts the menu's use", async () => {
    await seedFoods();
    const { id } = (await (await menusPost(json("POST", { name: "記録用", mealType: "dinner", items: [{ foodCode: "M-CHICKEN", label: "鶏むね", grams: 270 }, { foodCode: "M-RICE", label: "ご飯", grams: 200 }] }))).json()) as Json;
    const form = new FormData();
    for (const [key, value] of Object.entries({ eatenAt: "2026-12-01T20:00:00+07:00", mealType: "dinner", placeKind: "home", placeName: "", note: "今日は小さめ", menuId: id })) form.set(key, value);
    // 鶏むねは今日は 250g に直した
    form.set("menuItems", JSON.stringify([{ foodCode: "M-CHICKEN", label: "鶏むね", grams: 250 }, { foodCode: "M-RICE", label: "ご飯", grams: 200 }]));
    const response = await createPost(new Request("http://x/api/meals", { method: "POST", headers: BROWSER, body: form }));
    expect(response.status).toBe(201);
    const body = (await response.json()) as Json;
    expect(body.status).toBe("confirmed");
    const meal = (await model()).meals.find((entry: Json) => entry.id === body.id);
    expect(meal).toMatchObject({ status: "confirmed", note: "今日は小さめ", photoIds: [] });
    expect(meal.items.map((item: Json) => [item.name, item.grams, item.source])).toEqual([["鶏むね", 250, "my_food"], ["ご飯", 200, "my_food"]]);
    expect(meal.totals.kcal).toBeCloseTo(133 * 2.5 + 156 * 2, 1);
    expect((await model()).inbox.map((entry: Json) => entry.id)).not.toContain(body.id);
    const used = await env.DB.prepare("SELECT use_count, last_used_at FROM my_menus WHERE id = ?").bind(id).first<{ use_count: number; last_used_at: string | null }>();
    expect(used!.use_count).toBe(1);
    expect(used!.last_used_at).not.toBeNull();
    // 確定した、食材ごとの食事は、画面から「マイメニューに保存」できる形(食品番号つき)で返る
    expect(meal.items[0].ingredients).toEqual([{ label: "鶏むね", grams: 250, foodCode: "M-CHICKEN" }]);
  });

  test("a recording from a menu refuses a food that is not in the table, bad JSON and an empty list; a photo is still optional but a meal needs one or the other", async () => {
    const send = async (fields: Record<string, string>, extra?: (form: FormData) => void) => {
      const form = new FormData();
      for (const [key, value] of Object.entries({ eatenAt: "2026-12-01T20:00:00+07:00", mealType: "dinner", placeKind: "home", ...fields })) form.set(key, value);
      extra?.(form);
      return createPost(new Request("http://x/api/meals", { method: "POST", headers: BROWSER, body: form }));
    };
    expect((await send({ menuItems: JSON.stringify([{ foodCode: "NOPE", label: "謎", grams: 10 }]) })).status).toBe(400);
    expect((await send({ menuItems: "not json" })).status).toBe(400);
    expect((await send({ menuItems: "[]" })).status).toBe(400);
    expect((await send({})).status).toBe(400);
    await seedFoods();
    // 写真を付けても付けなくても、メニューからの記録は確定になる
    const withPhoto = await send({ menuItems: JSON.stringify([{ foodCode: "M-RICE", label: "ご飯", grams: 100 }]) }, (form) => form.append("photo", new File([JPEG.buffer.slice(0) as ArrayBuffer], "m.jpg", { type: "image/jpeg" })));
    expect(withPhoto.status).toBe(201);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM meal_photos WHERE meal_id = ?").bind(((await withPhoto.json()) as Json).id).first<{ n: number }>())!.n).toBe(1);
  });
});

describe("a menu is a flat set of foods", () => {
  const model = async (date = "2026-12-01") => (await (await listGet(new Request(`http://x/api/meals?date=${date}`))).json()) as Json;

  test("a dish reference is refused, and a dish part left in an old menu is not shown", async () => {
    await foodsPost(json("POST", { foods: [{ foodCode: "F-BROCCOLI", name: "ブロッコリー", values: { kcal: 56 } }] }, SERVICE));
    expect((await menusPost(json("POST", { name: "x", items: [{ kind: "dish", dishId: crypto.randomUUID(), variantId: "" }] }))).status).toBe(400);
    const now = new Date().toISOString();
    await env.DB.prepare("INSERT INTO my_menus (id,name,meal_type,items,created_at,updated_at) VALUES (?,?,?,?,?,?)")
      .bind("00000000-0000-4000-8000-0000000000f1", "古いメニュー", "dinner", JSON.stringify([{ kind: "dish", dishId: crypto.randomUUID(), variantId: "" }, { foodCode: "F-BROCCOLI", label: "ブロッコリー", grams: 100 }]), now, now).run();
    const menu = (await model()).menus.find((entry: Json) => entry.id === "00000000-0000-4000-8000-0000000000f1");
    expect(menu.items.map((item: Json) => item.label)).toEqual(["ブロッコリー"]);
  });

  test("a recording from a menu keeps the foods as they are, with no dish or method on the items", async () => {
    await foodsPost(json("POST", { foods: [{ foodCode: "F-CHICKEN", name: "若どり むね 皮つき 生", values: { kcal: 133 } }] }, SERVICE));
    const form = new FormData();
    for (const [key, value] of Object.entries({ eatenAt: "2026-12-01T20:00:00+07:00", mealType: "dinner", placeKind: "home" })) form.set(key, value);
    form.set("menuItems", JSON.stringify([{ foodCode: "F-CHICKEN", label: "鶏むね", grams: 270, group: "無視される", variant: "無視される" }]));
    const body = (await (await createPost(new Request("http://x/api/meals", { method: "POST", headers: BROWSER, body: form }))).json()) as Json;
    const meal = (await model()).meals.find((entry: Json) => entry.id === body.id);
    expect(meal.items[0]).toMatchObject({ source: "my_food", grams: 270 });
    expect(meal.items[0].detail).toMatchObject({ dishRef: "", observations: "" });
  });
});

describe("units on menu foods", () => {
  test("a unit (1房 = 20g) is kept in a menu and comes back with the food's values", async () => {
    await foodsPost(json("POST", { foods: [{ foodCode: "U-BROCCOLI", name: "ブロッコリー", values: { kcal: 56 } }] }, SERVICE));
    const unit = { unitName: "房", unitGrams: 20 };
    const menuId = ((await (await menusPost(json("POST", { name: "単位つき", items: [{ foodCode: "U-BROCCOLI", label: "ブロッコリー", grams: 100, ...unit }] }))).json()) as Json).id as string;
    const model = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    expect(model.menus.find((menu: Json) => menu.id === menuId).items[0]).toMatchObject({ grams: 100, unit: { name: "房", grams: 20 }, per100: { kcal: 56 } });
    // 単位が不完全なら断る。単位を外して保存すれば、gに戻る
    expect((await menusPost(json("POST", { name: "x", items: [{ foodCode: "U-BROCCOLI", label: "ブロッコリー", grams: 100, unitName: "房" }] }))).status).toBe(400);
    await menuPut(json("PUT", { name: "単位つき", items: [{ foodCode: "U-BROCCOLI", label: "ブロッコリー", grams: 100 }] }), context(menuId));
    const after = (await (await listGet(new Request("http://x/api/meals?date=2026-12-01"))).json()) as Json;
    expect(after.menus.find((menu: Json) => menu.id === menuId).items[0].unit).toBeUndefined();
  });
});

describe("the food composition table", () => {
  test("is imported by a service token (re-sending overwrites) and searched by name", async () => {
    const food = (name: string, kcal: number) => ({ foodCode: "T01088", name, values: { kcal, protein: 2.5 } });
    expect((await foodsPost(json("POST", { foods: [food("水稲めし 精白米", 156)] }, BROWSER))).status).toBe(403);
    expect((await foodsPost(json("POST", { foods: [food("水稲めし 精白米", 156)] }, SERVICE))).status).toBe(200);
    expect((await foodsPost(json("POST", { foods: [food("水稲めし 精白米", 157)] }, SERVICE))).status).toBe(200);
    expect((await foodsPost(json("POST", { foods: [{ foodCode: "x y", name: "bad", values: {} }] }, SERVICE))).status).toBe(400);
    const found = (await (await foodsGet(new Request("http://x/api/meals/foods?q=精白米"))).json()) as Json;
    const mine = found.foods.filter((food: Json) => food.foodCode === "T01088");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ foodCode: "T01088", name: "水稲めし 精白米", per100: { kcal: 157, protein: 2.5, fat: 0 } });
    // LIKE の特殊文字は文字として探す
    expect(((await (await foodsGet(new Request("http://x/api/meals/foods?q=%25"))).json()) as Json).foods).toEqual([]);
  });
});

describe("for the iPhone app", () => {
  const requestId = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";
  const count = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())!.n;

  test("a resend with the same clientRequestId stores nothing more", async () => {
    const first = await record({ clientRequestId: requestId });
    expect(first.response.status).toBe(201);
    const photos = await count("SELECT COUNT(*) AS n FROM storage_objects WHERE deleted_at IS NULL");
    const again = await record({ clientRequestId: requestId.toUpperCase() });
    expect(again.response.status).toBe(200);
    expect(again.body).toEqual({ id: first.body.id, day: "2026-12-01", status: "pending", duplicate: true });
    expect(await count("SELECT COUNT(*) AS n FROM storage_objects WHERE deleted_at IS NULL")).toBe(photos);
  });

  test("two sends at once leave one meal and no stray photo", async () => {
    const id = "2b4e28ba-2fa1-11d2-883f-0016d3cca427";
    const before = await count("SELECT COUNT(*) AS n FROM storage_objects WHERE deleted_at IS NULL");
    const [a, b] = await Promise.all([record({ clientRequestId: id }), record({ clientRequestId: id })]);
    expect([a.response.status, b.response.status].sort()).toEqual([200, 201]);
    expect(a.body.id).toBe(b.body.id);
    expect(await count("SELECT COUNT(*) AS n FROM storage_objects WHERE deleted_at IS NULL")).toBe(before + 1);
  });

  test("a clientRequestId that is not a UUID is refused", async () => {
    expect((await record({ clientRequestId: "abc" })).response.status).toBe(400);
  });

  test("status returns only the asked meals and validates ids", async () => {
    const { body } = await record();
    const ok = await statusGet(new Request(`http://x/api/meals/status?ids=${body.id},00000000-0000-0000-0000-000000000000`));
    expect(((await ok.json()) as Json).meals).toEqual([{ id: body.id, status: "pending", updatedAt: expect.any(String) }]);
    for (const query of ["", "?ids=x", `?ids=${Array.from({ length: 21 }, () => crypto.randomUUID()).join(",")}`]) {
      expect((await statusGet(new Request(`http://x/api/meals/status${query}`))).status, query).toBe(400);
    }
  });

  test("the food export answers 304 until a food changes", async () => {
    const load = async (version = "") => exportGet(new Request(`http://x/api/meals/foods/export?version=${version}`));
    const first = (await (await load()).json()) as Json;
    expect((await load(first.version)).status).toBe(304);
    const response = await foodsPost(json("POST", { foods: [{ foodCode: "99999", name: "テスト食品", values: { ...emptyNutrients(), kcal: 42 } }] }, SERVICE));
    expect(response.status).toBe(200);
    const next = await load(first.version);
    expect(next.status).toBe(200);
    const body = (await next.json()) as Json;
    expect(body.version).not.toBe(first.version);
    expect(body.foods.find((food: Json) => food.code === "99999")).toMatchObject({ name: "テスト食品", source: "mext", per100: { kcal: 42 } });
  });
});

describe("photos of a recorded meal and pictures of history items", () => {
  const upload = (fields: Record<string, string>, method = "POST") => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    form.set("photo", new File([JPEG.buffer.slice(0) as ArrayBuffer], "p.jpg", { type: "image/jpeg" }));
    return new Request("http://x/api", { method, headers: BROWSER, body: form });
  };
  const photoIds = async (mealId: string) => ((await env.DB.prepare("SELECT id FROM meal_photos WHERE meal_id = ? ORDER BY position").bind(mealId).all<{ id: string }>()).results ?? []).map((row) => row.id);

  test("a pending meal is refused; afterwards a photo can be replaced, added up to four, and removed", async () => {
    const { body } = await record();
    expect((await photoPost(upload({}), context(body.id))).status).toBe(409);
    await env.DB.prepare("UPDATE meals SET status = 'confirmed' WHERE id = ?").bind(body.id).run();
    const [first] = await photoIds(body.id);
    const replaced = (await (await photoPost(upload({ replacePhotoId: first }), context(body.id))).json()) as Json;
    expect(await photoIds(body.id)).toEqual([replaced.photoId]);
    expect((await photoGet(new Request("http://x"), context(first))).status).toBe(404);
    for (let count = 0; count < 3; count += 1) expect((await photoPost(upload({}), context(body.id))).status).toBe(201);
    expect((await photoPost(upload({}), context(body.id))).status).toBe(409);
    const removed = await photoDelete(new Request(`http://x/api?photoId=${replaced.photoId}`, { method: "DELETE" }), context(body.id));
    expect(removed.status).toBe(200);
    expect(await photoIds(body.id)).toHaveLength(3);
    expect((await photoPost(upload({ replacePhotoId: first }), context(body.id))).status).toBe(404);
  });

  test("history shows the first photo of an item, and a chosen picture replaces it without touching the meal", async () => {
    const name = "テスト用のコーヒー";
    const item = { ...GAPAO, name };
    const eaten = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const later = new Date(Date.now() - 86_400_000).toISOString();
    const save = async (eatenAt: string) => {
      const { body } = await record({ eatenAt });
      await env.DB.prepare("UPDATE meals SET status = 'ready' WHERE id = ?").bind(body.id).run();
      expect((await mealPut(json("PUT", { items: [item], confirm: true }), context(body.id))).status).toBe(200);
      return body.id as string;
    };
    const firstMeal = await save(eaten);
    await save(later);
    const history = async () => ((await (await historyGet(new Request(`http://x/api/meals/history?q=${encodeURIComponent(name)}`))).json()) as Json).items[0];
    const [photo] = await photoIds(firstMeal);
    expect((await history()).photoId).toBe(photo);

    const saved = (await (await itemImagePut(upload({ name }, "PUT"))).json()) as Json;
    expect((await history()).imageId).toBe(saved.imageId);
    expect((await history()).photoId).toBeUndefined();
    expect((await itemImageGet(new Request("http://x"), context(saved.imageId))).status).toBe(200);
    const again = (await (await itemImagePut(upload({ name }, "PUT"))).json()) as Json;
    expect((await itemImageGet(new Request("http://x"), context(saved.imageId))).status).toBe(404);
    expect(again.imageId).not.toBe(saved.imageId);
    expect(await photoIds(firstMeal)).toEqual([photo]);
  });
});
