import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { MenuManager, MenuRecorder } from "@/app/meals-menu";
import { emptyNutrients } from "@/app/lib/meal-nutrients";
import type { MealsModel } from "@/app/lib/meal-model";

// マイメニュー(夜の定番など)を選び、その日のグラムだけ直して記録する画面。選ぶ → −10/＋10 や直接入力で量を直す → kcal がその場で変わる →
// 記録(menuItems を、直した量で送る)。メニューの作り方と、自分の食品の追加は MenuManager。

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const per100 = (kcal: number, extra: Record<string, number> = {}) => ({ ...emptyNutrients(), kcal, ...extra });

const MODEL: MealsModel = {
  today: "2026-12-01", day: "2026-12-01", meals: [], inbox: [], recentPlaces: [], customFoods: [], dishes: [],
  menus: [
    { id: "00000000-0000-4000-8000-000000000001", name: "夜の定番", mealType: "dinner", useCount: 5, parts: [
      { kind: "food", foodCode: "11219", label: "鶏むね(皮つき)", grams: 270, per100: per100(133, { protein: 21.3 }) },
      { kind: "food", foodCode: "C1a2b3c4d", label: "シラチャー", grams: 15, per100: per100(100) },
    ] },
    { id: "00000000-0000-4000-8000-000000000002", name: "朝の定番", mealType: "breakfast", useCount: 2, parts: [{ kind: "food", foodCode: "04046", label: "納豆", grams: 45, per100: per100(184) }] },
  ],
};

// 料理「鶏むねの調理」= 作り方が2つ(塩+料理酒 / 塩麹のみ)。セット「夜の定番(料理入り)」= 鶏むねの調理 + ブロッコリー
const DISH_ID = "00000000-0000-4000-8000-0000000000d1";
const CHICKEN = { foodCode: "11219", label: "鶏むね(皮つき)", grams: 270, per100: per100(133) };
const DISH_MODEL: MealsModel = {
  ...MODEL,
  dishes: [{
    id: DISH_ID, name: "鶏むねの調理", variants: [
      { id: "salt-sake", name: "塩+料理酒", items: [CHICKEN, { foodCode: "17012", label: "塩", grams: 1.5, per100: per100(0) }, { foodCode: "16001", label: "料理酒", grams: 15, per100: per100(107) }] },
      { id: "shio-koji", name: "塩麹のみ", items: [CHICKEN, { foodCode: "C-KOJI", label: "塩麹", grams: 30, per100: per100(100) }] },
    ],
  }],
  menus: [{ id: "00000000-0000-4000-8000-000000000003", name: "夜の定番(料理入り)", mealType: "dinner", useCount: 1, parts: [
    { kind: "dish", dishId: DISH_ID, variantId: "salt-sake" },
    { kind: "food", foodCode: "06395", label: "ブロッコリー", grams: 100, per100: per100(56) },
  ] }],
};

test("choosing a menu lists its foods; the day's grams change with the buttons and the typed amount, and the kcal follows", async () => {
  render(<MenuRecorder model={MODEL} onSaved={vi.fn()} onOpenManager={vi.fn()} />);
  expect(screen.queryByLabelText("鶏むね(皮つき)の量(g)")).toBeNull();           // 選ぶまでは出ない
  fireEvent.click(screen.getByRole("button", { name: /夜の定番/ }));

  const chicken = screen.getByLabelText("鶏むね(皮つき)の量(g)") as HTMLInputElement;
  expect(chicken.value).toBe("270");
  // 133kcal/100g × 270g + 100kcal/100g × 15g = 359 + 15 = 374
  expect(screen.getByRole("button", { name: /この内容で記録する\(374kcal\)/ })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "鶏むね(皮つき)を10g減らす" }));
  expect(chicken.value).toBe("260");
  fireEvent.change(chicken, { target: { value: "250" } });
  expect(screen.getByRole("button", { name: /この内容で記録する\(348kcal\)/ })).toBeTruthy();    // 133 × 2.5 + 15 = 347.5

  fireEvent.click(screen.getByRole("button", { name: "シラチャーを外す" }));
  expect(screen.queryByLabelText("シラチャーの量(g)")).toBeNull();
  expect(screen.getByRole("button", { name: /この内容で記録する\(333kcal\)/ })).toBeTruthy();
});

test("the menu for the current time of day comes first", () => {
  // 時刻を夜にした画面と、朝にした画面で、並び順が変わる(夜の定番が先)
  render(<MenuRecorder model={{ ...MODEL, menus: [MODEL.menus[1], MODEL.menus[0]] }} onSaved={vi.fn()} onOpenManager={vi.fn()} />);
  const group = screen.getByRole("group", { name: "マイメニュー" });
  const names = within(group).getAllByRole("button").map((button) => button.textContent);
  // いまの時間帯(テストを動かす時刻)に合うメニューが先頭。どちらの時間帯でも、2つのメニューと「メニューを作る」が並ぶ
  expect(names).toHaveLength(3);
  expect(names.at(-1)).toContain("メニューを作る");
});

test("recording sends the day's foods and grams as menuItems, with the menu's id, and no photo is needed", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "m1", status: "confirmed" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const onSaved = vi.fn();
  render(<MenuRecorder model={MODEL} onSaved={onSaved} onOpenManager={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /夜の定番/ }));
  fireEvent.change(screen.getByLabelText("鶏むね(皮つき)の量(g)"), { target: { value: "250" } });
  fireEvent.click(screen.getByRole("button", { name: /この内容で記録する/ }));

  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/meals");
  const form = init.body as FormData;
  expect(form.get("menuId")).toBe("00000000-0000-4000-8000-000000000001");
  expect(JSON.parse(String(form.get("menuItems")))).toEqual([
    { foodCode: "11219", label: "鶏むね(皮つき)", grams: 250 },
    { foodCode: "C1a2b3c4d", label: "シラチャー", grams: 15 },
  ]);
  expect(form.getAll("photo")).toHaveLength(0);
  expect(form.get("mealType")).toBe("dinner");                  // メニューの食事の種類
  expect(form.get("placeKind")).toBe("home");                    // 夜は家が既定
  // 記録したあとは、メニューの選択が外れ、記録した旨が出る
  expect(await screen.findByText(/「夜の定番」を 348kcal で記録しました/)).toBeTruthy();
  expect(screen.queryByLabelText("鶏むね(皮つき)の量(g)")).toBeNull();
});

test("a failed recording keeps what was entered and says why", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "成分表に無い食品です: C1a2b3c4d" }), { status: 400 })));
  const onSaved = vi.fn();
  render(<MenuRecorder model={MODEL} onSaved={onSaved} onOpenManager={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /夜の定番/ }));
  fireEvent.click(screen.getByRole("button", { name: /この内容で記録する/ }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "成分表に無い食品です: C1a2b3c4d");
  expect(onSaved).not.toHaveBeenCalled();
  expect((screen.getByLabelText("鶏むね(皮つき)の量(g)") as HTMLInputElement).value).toBe("270");
});

test("with no menu yet, the recorder points to where to make one", () => {
  const onOpenManager = vi.fn();
  render(<MenuRecorder model={{ ...MODEL, menus: [] }} onSaved={vi.fn()} onOpenManager={onOpenManager} />);
  fireEvent.click(screen.getByRole("button", { name: "メニューを作る" }));
  expect(onOpenManager).toHaveBeenCalled();
});

test("the manager lists menus with their total kcal, and a new menu needs a name and a food before it can be saved", async () => {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith("/api/meals/foods")) return new Response(JSON.stringify({ foods: [{ foodCode: "04046", name: "糸引き納豆", per100: per100(184), custom: false }] }), { status: 200 });
    return new Response(JSON.stringify({ id: "new" }), { status: 201 });
  });
  vi.stubGlobal("fetch", fetchMock);
  const onChanged = vi.fn();
  render(<MenuManager model={MODEL} onChanged={onChanged} />);
  expect(screen.getByText(/夜の定番/, { selector: "strong" })).toBeTruthy();
  expect(screen.getByText(/夜.*2品・374kcal・5回/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "＋ 新しいメニュー" }));
  const save = screen.getByRole("button", { name: "保存する" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByPlaceholderText("例: 夜の定番"), { target: { value: "朝の納豆" } });
  expect(save.disabled).toBe(true);                                     // 食材がまだ

  fireEvent.change(screen.getByLabelText("食品を探す"), { target: { value: "納豆" } });
  fireEvent.click(screen.getByRole("button", { name: "探す" }));
  fireEvent.click(await screen.findByRole("button", { name: /糸引き納豆/ }));
  expect(screen.getByLabelText("糸引き納豆の量(g)")).toBeTruthy();
  expect(save.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("糸引き納豆の量(g)"), { target: { value: "45" } });
  fireEvent.click(save);

  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
  expect(url).toBe("/api/meals/menus");
  expect(JSON.parse(String(init.body))).toEqual({ name: "朝の納豆", mealType: "", items: [{ foodCode: "04046", label: "糸引き納豆", grams: 45 }] });
});

test("a custom food is made from a label: it needs a name and an energy, and sends per-serving values with the basis", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ foodCode: "Cabcdef12", per100: per100(100) }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const onChanged = vi.fn();
  render(<MenuManager model={MODEL} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "＋ 自分の食品を足す" }));
  const add = screen.getByRole("button", { name: "自分の食品として足す" }) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  fireEvent.change(screen.getByPlaceholderText("例: シラチャーソース(クライングタイガー)"), { target: { value: "シラチャー" } });
  fireEvent.change(screen.getByLabelText(/栄養表示の基準量/), { target: { value: "15" } });
  fireEvent.change(screen.getByLabelText(/エネルギー/), { target: { value: "15" } });
  fireEvent.change(screen.getByLabelText(/ナトリウム/), { target: { value: "450" } });
  expect(add.disabled).toBe(false);
  fireEvent.click(add);
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/meals/custom-foods");
  expect(JSON.parse(String(init.body))).toEqual({ name: "シラチャー", note: "", basisGrams: 15, values: { kcal: 15 }, sodiumMg: 450 });
});

test("a menu with a dish shows the dish's cooking methods; switching swaps only that dish's foods, and the payload keeps the dish and method", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "m1", status: "confirmed" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const onSaved = vi.fn();
  render(<MenuRecorder model={DISH_MODEL} onSaved={onSaved} onOpenManager={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /夜の定番\(料理入り\)/ }));

  // 料理の見出しと、作り方のチップ(既定は「塩+料理酒」)
  expect(screen.getByText("鶏むねの調理", { selector: "strong" })).toBeTruthy();
  const methods = screen.getByRole("group", { name: "鶏むねの調理の作り方" });
  expect(within(methods).getByRole("button", { name: "塩+料理酒" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByLabelText("塩の量(g)")).toBeTruthy();
  expect(screen.queryByLabelText("塩麹の量(g)")).toBeNull();
  // 133×2.7 + 0 + 107×0.15 + 56 = 359.1 + 16.05 + 56 = 431
  expect(screen.getByRole("button", { name: /この内容で記録する\(431kcal\)/ })).toBeTruthy();

  // 鶏むねを250gに直してから、作り方を「塩麹のみ」に替える: 料理の食材が入れ替わり(鶏むねは270gに戻る)、ブロッコリーはそのまま
  fireEvent.change(screen.getByLabelText("鶏むね(皮つき)の量(g)"), { target: { value: "250" } });
  fireEvent.change(screen.getByLabelText("ブロッコリーの量(g)"), { target: { value: "80" } });
  fireEvent.click(within(methods).getByRole("button", { name: "塩麹のみ" }));
  expect(screen.queryByLabelText("塩の量(g)")).toBeNull();
  expect(screen.queryByLabelText("料理酒の量(g)")).toBeNull();
  expect((screen.getByLabelText("鶏むね(皮つき)の量(g)") as HTMLInputElement).value).toBe("270");
  expect((screen.getByLabelText("塩麹の量(g)") as HTMLInputElement).value).toBe("30");
  expect((screen.getByLabelText("ブロッコリーの量(g)") as HTMLInputElement).value).toBe("80");
  // 見出しは作り直されるので、チップの組は取り直す
  expect(within(screen.getByRole("group", { name: "鶏むねの調理の作り方" })).getByRole("button", { name: "塩麹のみ" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: /この内容で記録する/ }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const form = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
  expect(JSON.parse(String(form.get("menuItems")))).toEqual([
    { foodCode: "11219", label: "鶏むね(皮つき)", grams: 270, group: "鶏むねの調理", variant: "塩麹のみ" },
    { foodCode: "C-KOJI", label: "塩麹", grams: 30, group: "鶏むねの調理", variant: "塩麹のみ" },
    { foodCode: "06395", label: "ブロッコリー", grams: 80 },
  ]);
});

test("the manager lists dishes with each method's kcal, and a new dish needs a name and, for every method, a name and a food", async () => {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith("/api/meals/foods")) return new Response(JSON.stringify({ foods: [{ foodCode: "11219", name: "鶏むね(皮つき)", per100: per100(133), custom: false }] }), { status: 200 });
    return new Response(JSON.stringify({ id: "new" }), { status: 201 });
  });
  vi.stubGlobal("fetch", fetchMock);
  const onChanged = vi.fn();
  render(<MenuManager model={DISH_MODEL} onChanged={onChanged} />);
  expect(screen.getByText("鶏むねの調理", { selector: "strong" })).toBeTruthy();
  expect(screen.getByText(/塩\+料理酒\(375kcal\)/, { selector: "small" }).textContent).toContain("塩麹のみ(389kcal)");
  expect(screen.getByText(/【鶏むねの調理】/)).toBeTruthy();            // メニューの中身には、料理が【】で出る

  fireEvent.click(screen.getByRole("button", { name: "＋ 新しい料理" }));
  const save = () => screen.getAllByRole("button", { name: "保存する" }).at(-1) as HTMLButtonElement;
  expect(save().disabled).toBe(true);
  fireEvent.change(screen.getByPlaceholderText("例: 鶏むねの調理"), { target: { value: "鶏むねの調理2" } });
  fireEvent.change(screen.getByPlaceholderText("例: 塩+料理酒"), { target: { value: "塩だけ" } });
  expect(save().disabled).toBe(true);                                  // 食材がまだ
  fireEvent.change(screen.getByLabelText("食品を探す"), { target: { value: "鶏むね" } });
  fireEvent.click(screen.getByRole("button", { name: "探す" }));
  fireEvent.click(await screen.findByRole("button", { name: /鶏むね\(皮つき\)/ }));
  fireEvent.change(screen.getByLabelText("鶏むね(皮つき)の量(g)"), { target: { value: "270" } });
  expect(save().disabled).toBe(false);

  // 作り方を足すと、いまのをコピーして、名前が空になる → 名前を入れるまで保存できない
  fireEvent.click(screen.getByRole("button", { name: /作り方を足す/ }));
  expect(save().disabled).toBe(true);
  fireEvent.change(screen.getByPlaceholderText("例: 塩+料理酒"), { target: { value: "塩麹" } });
  expect(save().disabled).toBe(false);
  fireEvent.click(save());

  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
  expect(url).toBe("/api/meals/dishes");
  const body = JSON.parse(String(init.body));
  expect(body.name).toBe("鶏むねの調理2");
  expect(body.variants.map((variant: { name: string }) => variant.name)).toEqual(["塩だけ", "塩麹"]);
  expect(body.variants[1].items).toEqual([{ foodCode: "11219", label: "鶏むね(皮つき)", grams: 270 }]);
  expect(new Set(body.variants.map((variant: { id: string }) => variant.id)).size).toBe(2);
});

test("a menu is built from a dish and foods: the dish is added with its first method, and saved as a reference", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "new" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const onChanged = vi.fn();
  render(<MenuManager model={DISH_MODEL} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "＋ 新しいメニュー" }));
  fireEvent.change(screen.getByPlaceholderText("例: 夜の定番"), { target: { value: "鶏の日" } });
  fireEvent.click(within(screen.getByRole("group", { name: "料理を足す" })).getByRole("button", { name: "＋ 鶏むねの調理" }));
  fireEvent.click(within(screen.getByRole("group", { name: "鶏むねの調理の作り方" })).getByRole("button", { name: "塩麹のみ" }));   // 既定の作り方を「塩麹のみ」に
  fireEvent.click(screen.getAllByRole("button", { name: "保存する" }).at(-1)!);
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
  expect(url).toBe("/api/meals/menus");
  expect(JSON.parse(String(init.body))).toEqual({ name: "鶏の日", mealType: "", items: [{ kind: "dish", dishId: DISH_ID, variantId: "shio-koji" }] });
});

// ブロッコリー 1房(小さな房)= 20g。個数(−1/＋1・直接入力)で量を直せる
const BROCCOLI = { foodCode: "06395", label: "ブロッコリー", grams: 100, per100: per100(56), unit: { name: "房", grams: 20 } };
const UNIT_MODEL: MealsModel = { ...MODEL, menus: [{ id: "00000000-0000-4000-8000-000000000004", name: "野菜", mealType: "dinner", useCount: 0, parts: [{ kind: "food", ...BROCCOLI }] }] };

test("a food with a unit is adjusted by count: the stepper moves by one unit, the typed count sets the grams, and the kcal follows", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "m1", status: "confirmed" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const onSaved = vi.fn();
  render(<MenuRecorder model={UNIT_MODEL} onSaved={onSaved} onOpenManager={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /野菜/ }));

  const count = screen.getByLabelText("ブロッコリーの個数(房)") as HTMLInputElement;
  expect(count.value).toBe("5");                                              // 100g ÷ 20g
  expect(screen.queryByLabelText("ブロッコリーの量(g)")).toBeNull();           // gの欄は出ない
  expect(screen.getByText("(100g)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "ブロッコリーを1房増やす" }));
  expect(count.value).toBe("6");
  expect(screen.getByText("(120g)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "ブロッコリーを1房減らす" }));
  fireEvent.click(screen.getByRole("button", { name: "ブロッコリーを1房減らす" }));
  expect(count.value).toBe("4");
  fireEvent.change(count, { target: { value: "7.5" } });                       // 半分の房も入れられる
  expect(screen.getByText("(150g)")).toBeTruthy();
  expect(screen.getByRole("button", { name: /この内容で記録する\(84kcal\)/ })).toBeTruthy();   // 56 × 1.5

  fireEvent.click(screen.getByRole("button", { name: /この内容で記録する/ }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const form = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
  expect(JSON.parse(String(form.get("menuItems")))).toEqual([{ foodCode: "06395", label: "ブロッコリー", grams: 150 }]);
});

test("the stepper does not go below half a unit", () => {
  render(<MenuRecorder model={UNIT_MODEL} onSaved={vi.fn()} onOpenManager={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /野菜/ }));
  fireEvent.change(screen.getByLabelText("ブロッコリーの個数(房)"), { target: { value: "0.5" } });
  expect((screen.getByRole("button", { name: "ブロッコリーを1房減らす" }) as HTMLButtonElement).disabled).toBe(true);
});

test("in the menu editor a unit is set on a food (name and grams per unit) and sent with the menu; clearing it goes back to grams", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "x" }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const onChanged = vi.fn();
  render(<MenuManager model={{ ...UNIT_MODEL, menus: [{ ...UNIT_MODEL.menus[0], parts: [{ kind: "food", ...BROCCOLI, unit: undefined }] }] }} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "直す" }));
  expect(screen.getByLabelText("ブロッコリーの量(g)")).toBeTruthy();         // 単位が無いうちは g
  fireEvent.change(screen.getByLabelText("ブロッコリーの単位の名前"), { target: { value: "房" } });
  fireEvent.change(screen.getByLabelText("ブロッコリーの単位あたりのグラム"), { target: { value: "20" } });
  expect(screen.getByLabelText("ブロッコリーの個数(房)")).toBeTruthy();       // 設定すると、個数で直せる
  fireEvent.click(screen.getByRole("button", { name: "ブロッコリーを1房増やす" }));
  fireEvent.click(screen.getByRole("button", { name: "保存する" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
  expect(url).toBe("/api/meals/menus/00000000-0000-4000-8000-000000000004");
  expect(JSON.parse(String(init.body)).items).toEqual([{ foodCode: "06395", label: "ブロッコリー", grams: 120, unitName: "房", unitGrams: 20 }]);
});
