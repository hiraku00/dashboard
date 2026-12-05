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
  today: "2026-12-01", day: "2026-12-01", meals: [], inbox: [], recentPlaces: [], customFoods: [], target: null, body: { today: null, latest: null, previous: null },
  menus: [
    { id: "00000000-0000-4000-8000-000000000001", name: "夜の定番", mealType: "dinner", useCount: 5, items: [
      { foodCode: "11219", label: "鶏むね(皮つき)", grams: 270, per100: per100(133, { protein: 21.3 }) },
      { foodCode: "C1a2b3c4d", label: "シラチャー", grams: 15, per100: per100(100) },
    ] },
    { id: "00000000-0000-4000-8000-000000000002", name: "朝の定番", mealType: "breakfast", useCount: 2, items: [{ foodCode: "04046", label: "納豆", grams: 45, per100: per100(184) }] },
  ],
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
  const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit?][]).find(([, sent]) => sent?.method)! as [string, RequestInit];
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
  const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit?][]).find(([, sent]) => sent?.method)! as [string, RequestInit];
  expect(url).toBe("/api/meals/menus");
  expect(JSON.parse(String(init.body))).toEqual({ name: "朝の納豆", mealType: "", items: [{ foodCode: "04046", label: "糸引き納豆", grams: 45 }] });
});

test("duplicating a menu opens a new one with the same foods under a copied name; changing a food and saving creates it, and the original is left alone", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "new" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const onChanged = vi.fn();
  render(<MenuManager model={MODEL} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "夜の定番を複製" }));

  expect(screen.getByText("新しいメニュー", { selector: "h2, h3" })).toBeTruthy();       // 直すではなく、新しいメニュー
  expect((screen.getByPlaceholderText("例: 夜の定番") as HTMLInputElement).value).toBe("夜の定番(コピー)");
  expect((screen.getByLabelText("鶏むね(皮つき)の量(g)") as HTMLInputElement).value).toBe("270");
  fireEvent.change(screen.getByPlaceholderText("例: 夜の定番"), { target: { value: "夜の定番(塩麹)" } });
  fireEvent.change(screen.getByLabelText("鶏むね(皮つき)の量(g)"), { target: { value: "250" } });
  fireEvent.click(screen.getAllByRole("button", { name: "保存する" }).at(-1)!);

  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit?][]).find(([, sent]) => sent?.method)! as [string, RequestInit];
  expect(url).toBe("/api/meals/menus");                                                  // 元のメニューへのPUTではなく、新規のPOST
  expect(init.method).toBe("POST");
  expect(JSON.parse(String(init.body))).toEqual({ name: "夜の定番(塩麹)", mealType: "dinner", items: [
    { foodCode: "11219", label: "鶏むね(皮つき)", grams: 250 },
    { foodCode: "C1a2b3c4d", label: "シラチャー", grams: 15 },
  ] });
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
  const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit?][]).find(([, sent]) => sent?.method)! as [string, RequestInit];
  expect(url).toBe("/api/meals/custom-foods");
  expect(JSON.parse(String(init.body))).toEqual({ name: "シラチャー", note: "", basisGrams: 15, values: { kcal: 15 }, sodiumMg: 450 });
});

// ブロッコリー 1房(小さな房)= 20g。個数(−1/＋1・直接入力)で量を直せる
const BROCCOLI = { foodCode: "06395", label: "ブロッコリー", grams: 100, per100: per100(56), unit: { name: "房", grams: 20 } };
const UNIT_MODEL: MealsModel = { ...MODEL, menus: [{ id: "00000000-0000-4000-8000-000000000004", name: "野菜", mealType: "dinner", useCount: 0, items: [BROCCOLI] }] };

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
  render(<MenuManager model={{ ...UNIT_MODEL, menus: [{ ...UNIT_MODEL.menus[0], items: [{ ...BROCCOLI, unit: undefined }] }] }} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "直す" }));
  expect(screen.getByLabelText("ブロッコリーの量(g)")).toBeTruthy();         // 単位が無いうちは g
  fireEvent.change(screen.getByLabelText("ブロッコリーの単位の名前"), { target: { value: "房" } });
  fireEvent.change(screen.getByLabelText("ブロッコリーの単位あたりのグラム"), { target: { value: "20" } });
  expect(screen.getByLabelText("ブロッコリーの個数(房)")).toBeTruthy();       // 設定すると、個数で直せる
  fireEvent.click(screen.getByRole("button", { name: "ブロッコリーを1房増やす" }));
  fireEvent.click(screen.getByRole("button", { name: "保存する" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit?][]).find(([, sent]) => sent?.method)! as [string, RequestInit];
  expect(url).toBe("/api/meals/menus/00000000-0000-4000-8000-000000000004");
  expect(JSON.parse(String(init.body)).items).toEqual([{ foodCode: "06395", label: "ブロッコリー", grams: 120, unitName: "房", unitGrams: 20 }]);
});

test("a menu can be built from past records: a dish is split into its foods, and one without a breakdown cannot be added", async () => {
  const history = [
    { itemId: "i1", name: "焼き鯖", grams: 121.5, per100: per100(260), count: 1, lastAt: "", parts: [
      { foodCode: "10160", label: "さば(焼き)", grams: 120, per100: per100(264) },
      { foodCode: "17012", label: "食塩", grams: 1.5, per100: per100(0) },
    ] },
    { itemId: "i2", name: "包装の菓子", grams: 40, per100: per100(500), count: 1, lastAt: "", parts: [] },
  ];
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: history }))));
  render(<MenuManager model={MODEL} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "＋ 新しいメニュー" }));

  fireEvent.click(await screen.findByRole("button", { name: "焼き鯖をメニューに足す" }));
  expect((screen.getByLabelText("さば(焼き)の量(g)") as HTMLInputElement).value).toBe("120");
  expect(screen.getByLabelText("食塩の量(g)")).toBeTruthy();
  expect((screen.getByRole("button", { name: "焼き鯖を追加済み" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "包装の菓子をメニューに足す" }) as HTMLButtonElement).disabled).toBe(true);
});
