import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { emptyNutrients } from "@/app/lib/meal-nutrients";
import { dailyTargets } from "@/app/lib/meal-targets";
import type { MealView, MealsModel } from "@/app/lib/meal-model";
import { DayTab, LogTab, MealCard } from "@/app/meals-app";
import { NutrientRadar } from "@/app/meals-radar";

// 記録タブの2択(マイメニュー / 写真)、畳んだ「詳細」、日別の五角形、カードの「この1枚だけ残す」。

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const per100 = (kcal: number) => ({ ...emptyNutrients(), kcal });
const MODEL: MealsModel = {
  today: "2026-12-01", day: "2026-12-01", meals: [], inbox: [], recentPlaces: [], customFoods: [], target: null, body: { today: null, latest: null, previous: null },
  menus: [{ id: "00000000-0000-4000-8000-000000000001", name: "夜の定番", mealType: "dinner", useCount: 1, items: [{ foodCode: "04046", label: "納豆", grams: 45, per100: per100(184) }] }],
};

const visible = (name: string) => Boolean(screen.queryByRole("button", { name: new RegExp(name) }));
// 記録のしかたの2択のボタン(「写真を足すと記録できます」など、名前に「写真」を含む別のボタンと区別する)
const mode = (label: string) => within(screen.getByRole("group", { name: "記録のしかた" })).getByRole("button", { name: new RegExp(`^${label}`) });

test("the log tab first asks for one of three ways, and shows only that way's form", () => {
  render(<LogTab model={MODEL} onChanged={vi.fn()} onOpenManager={vi.fn()} />);
  const modes = screen.getByRole("group", { name: "記録のしかた" });
  expect(within(modes).getAllByRole("button").map((button) => button.querySelector("strong")?.textContent)).toEqual(["マイメニュー", "履歴・検索", "写真"]);
  // メニューがあるときは、マイメニューが先。写真の入力は隠れている
  expect(within(modes).getByRole("button", { name: /マイメニュー/ }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("写真を撮る・選ぶ").closest("[hidden]")).not.toBeNull();
  expect(screen.getByRole("button", { name: /夜の定番/ }).closest("[hidden]")).toBeNull();

  fireEvent.click(within(modes).getByRole("button", { name: /写真/ }));
  expect(within(modes).getByRole("button", { name: /写真/ }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("写真を撮る・選ぶ").closest("[hidden]")).toBeNull();
  expect(screen.getByRole("button", { name: /夜の定番/, hidden: true }).closest("[hidden]")).not.toBeNull();
});

test("the way chosen last time is remembered; with no menu the photo form comes first", async () => {
  window.localStorage.setItem("meals-log-mode", "photo");
  const first = render(<LogTab model={MODEL} onChanged={vi.fn()} onOpenManager={vi.fn()} />);
  await waitFor(() => expect(mode("写真").getAttribute("aria-pressed")).toBe("true"));
  first.unmount();
  window.localStorage.clear();
  render(<LogTab model={{ ...MODEL, menus: [] }} onChanged={vi.fn()} onOpenManager={vi.fn()} />);
  expect(mode("写真").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(mode("マイメニュー"));
  expect(window.localStorage.getItem("meals-log-mode")).toBe("menu");
});

test("time, place and the like are folded into one details line that still shows the current values", () => {
  render(<LogTab model={MODEL} onChanged={vi.fn()} onOpenManager={vi.fn()} />);
  fireEvent.click(mode("写真"));
  const details = document.querySelectorAll("details.ml-more");
  expect(details.length).toBe(2);                                                    // 写真側の1つ(マイメニュー側は、メニューを選ぶまで出ない)
  const photoForm = screen.getByText("写真を撮る・選ぶ").closest("section")!;
  const more = photoForm.querySelector("details.ml-more") as HTMLDetailsElement;
  expect(more.open).toBe(false);
  expect(more.querySelector("summary small")?.textContent).toMatch(/^\d+\/\d+ \d\d:\d\d・[^・]+・(家|外食)$/);
  // メモは、畳んでいない側に出ている
  expect(photoForm.querySelector(".ml-memo-line")?.closest("details")).toBeNull();
});

const MEAL = (patch: Partial<MealView> = {}): MealView => ({
  id: "00000000-0000-4000-8000-0000000000a1", eatenAt: "2026-12-01T05:10:00.000Z", day: "2026-12-01", mealType: "lunch", placeKind: "out", placeName: "ร้านป้า", placeUrl: "",
  status: "confirmed", error: "", note: "", updatedAt: "2026-12-01T05:20:00.000Z", photoIds: ["00000000-0000-4000-8000-0000000000b1", "00000000-0000-4000-8000-0000000000b2"],
  items: [{ id: "i1", name: "ガパオライス", nameTh: "", grams: 300, source: "estimate", confidence: 0.8, portionNote: "", per100: { ...per100(150), protein: 6, salt: 1 }, hasExtra: true, ingredients: [], detail: { observations: "", portionBasis: "", alternatives: [], dishRef: "", eatenRatio: 1, cooking: "", flags: [] } }],
  totals: { ...per100(450), protein: 18, salt: 3 }, notes: { memoApplied: [], assumptions: [], questions: [] }, answers: [], ...patch,
});

test("the day tab shows a radar of five axes with each share of the day's target (the default target when none is set)", () => {
  render(<DayTab model={{ ...MODEL, meals: [MEAL()] }} onChanged={vi.fn()} onRecord={vi.fn()} />);
  const chart = screen.getByRole("img", { name: /450キロカロリー\(1日の目安の20%\)/ });
  expect(chart.getAttribute("aria-label")).toContain("たんぱく質 16%");            // 18 ÷ 110(2,200kcal × 20% ÷ 4)
  expect(chart.getAttribute("aria-label")).toContain("塩分 40%");                  // 3 ÷ 7.5
  expect(chart.querySelectorAll("polygon.ml-radar-value")).toHaveLength(1);
  expect(chart.querySelectorAll("line.ml-radar-axis")).toHaveLength(5);
  expect(screen.getByText("目安 2200kcal の 20%")).toBeTruthy();
  expect(screen.getByLabelText("1日の目安に対する割合").querySelectorAll("li")).toHaveLength(5);
});

test("a salt amount over the target turns red (and only salt: more of the others is not bad)", () => {
  const totals = { ...emptyNutrients(), kcal: 2000, salt: 10, protein: 100 };
  render(<NutrientRadar totals={totals} targets={dailyTargets(null, "2026-12-01")} />);
  const items = screen.getByLabelText("1日の目安に対する割合").querySelectorAll("li");
  expect([...items].filter((item) => item.classList.contains("is-over")).map((item) => item.querySelector("span")?.textContent)).toEqual(["塩分"]);
  expect(document.querySelector(".ml-radar-dot.is-over")).not.toBeNull();
});

test("a meal with several photos offers to keep one: it asks first, then posts the chosen photo", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const onChanged = vi.fn();
  render(<MealCard meal={MEAL({ status: "ready" })} recent={[]} onChanged={onChanged} />);
  const keepButtons = screen.getAllByRole("button", { name: "この1枚だけ残す" });
  expect(keepButtons).toHaveLength(2);
  fireEvent.click(keepButtons[1]);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("写真2だけを残して、ほかの1枚を消します"));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/meals/00000000-0000-4000-8000-0000000000a1");
  expect(JSON.parse(String(init.body))).toEqual({ action: "keep_photo", photoId: "00000000-0000-4000-8000-0000000000b2" });
});

test("declining the question changes nothing, and a meal with one photo has no such button", () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "confirm").mockReturnValue(false);
  const { unmount } = render(<MealCard meal={MEAL({ status: "ready" })} recent={[]} onChanged={vi.fn()} />);
  fireEvent.click(screen.getAllByRole("button", { name: "この1枚だけ残す" })[0]);
  expect(fetchMock).not.toHaveBeenCalled();
  unmount();
  render(<MealCard meal={MEAL({ status: "ready", photoIds: ["00000000-0000-4000-8000-0000000000b1"] })} recent={[]} onChanged={vi.fn()} />);
  expect(visible("この1枚だけ残す")).toBe(false);
});

test("the day tab shows remaining / excess bars and switches the scope by meal type", () => {
  const lunch = MEAL({ mealType: "lunch" });
  const dinner = MEAL({ id: "00000000-0000-4000-8000-0000000000a2", mealType: "dinner", totals: { ...per100(1000), salt: 12 }, items: [] });
  render(<DayTab model={{ ...MODEL, meals: [lunch, dinner] }} onChanged={vi.fn()} onRecord={vi.fn()} />);
  // 1日全体: 塩分 15g(3 + 12) は目安 7.5g の2倍 → 超過
  const saltRow = () => screen.getAllByText("塩分").map((node) => node.closest(".mb-row")!).find((row) => row.querySelector(".mb-track"))!;
  expect(saltRow().textContent).toContain("+7.5g");
  expect(saltRow().classList.contains("is-danger")).toBe(true);
  // 昼だけ: 塩分 3g は、昼の目安(7.5 × 35% = 2.6g)を少し超える
  fireEvent.click(within(screen.getByRole("group", { name: "集計の範囲" })).getByRole("button", { name: "昼" }));
  expect(screen.getByText("昼食の目安は、1日の目安の35%です。")).toBeTruthy();
  expect(saltRow().textContent).toContain("+0.4g");
});

test("the day tab groups meals under breakfast / lunch / dinner / snack, each with a record button", () => {
  const onRecord = vi.fn();
  render(<DayTab model={{ ...MODEL, meals: [MEAL({ mealType: "lunch" })] }} onChanged={vi.fn()} onRecord={onRecord} />);
  for (const label of ["朝", "昼", "夜", "間食"]) expect(screen.getByRole("region", { name: `${label}の食事` })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "＋ 夜を記録" }));
  expect(onRecord).toHaveBeenCalledWith("dinner");
  // 閉じていても品目が1行で見える
  const lunch = screen.getByRole("region", { name: "昼の食事" });
  expect(within(lunch).getByLabelText("品目").textContent).toContain("ガパオライス");
});

test("an old item (no extra nutrients saved) shows the extra nutrients as partly unknown, not as 0", () => {
  const old = MEAL({ items: [{ ...MEAL().items[0], hasExtra: false }] });
  render(<DayTab model={{ ...MODEL, meals: [old] }} onChanged={vi.fn()} onRecord={vi.fn()} />);
  expect(screen.getAllByText(/1品中0品の値です/).length).toBeGreaterThan(0);
});

test("copying a confirmed meal posts the copy action with the chosen time and type", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  render(<MealCard meal={MEAL({ status: "confirmed" })} recent={[]} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /内容を見る・直す/ }));
  fireEvent.click(screen.getByRole("button", { name: "複製" }));
  fireEvent.click(screen.getByRole("button", { name: "この内容で複製する" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe("/api/meals/00000000-0000-4000-8000-0000000000a1");
  expect(JSON.parse(String(init.body))).toMatchObject({ action: "copy" });
});

test("searching a my-menu's name in the history tab offers the menu, and tapping it adds all its foods once", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200 })));
  render(<LogTab model={{ ...MODEL, menus: [{ ...MODEL.menus[0], items: [...MODEL.menus[0].items, { foodCode: "01088", label: "ご飯", grams: 200, per100: per100(156) }] }] }} onChanged={vi.fn()} onOpenManager={vi.fn()} />);
  fireEvent.click(mode("履歴・検索"));
  fireEvent.change(screen.getByLabelText("履歴を探す"), { target: { value: "夜の定番" } });
  const add = await screen.findByRole("button", { name: "夜の定番の2品をまとめて足す" });
  fireEvent.click(add);
  fireEvent.click(add);                                                              // 二度押しても、同じ食材は重ねない
  expect(screen.getByLabelText("選んだ物").querySelectorAll("li")).toHaveLength(2);
});

test("saving sends the time the card was opened, and a newer meal from elsewhere replaces an unedited card", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const opened = MEAL({ status: "ready", updatedAt: "2026-12-01T05:00:00.000Z" });
  const { rerender } = render(<MealCard meal={opened} recent={[]} onChanged={vi.fn()} />);
  // ほかの画面で直された(直していないカードは新しい内容に揃い、その時刻を送る)
  rerender(<MealCard meal={{ ...opened, updatedAt: "2026-12-01T06:00:00.000Z" }} recent={[]} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "確定する" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(JSON.parse(String(init.body))).toMatchObject({ confirm: true, baseUpdatedAt: "2026-12-01T06:00:00.000Z" });
});

test("the questions are answered right on the card with yes / no and a word, and the memo is not in the list", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const meal = MEAL({ status: "ready", note: "カレーの汁は1/4ほど残した。オムレツは卵2個分", notes: { memoApplied: [], assumptions: [], questions: ["ご飯は全部食べましたか?", "肉は鶏肉でしたか?", "ソースは使いましたか?"] } });
  render(<MealCard meal={meal} recent={[]} onChanged={vi.fn()} />);
  // 一覧の見出しには、メモの長い文を出さない
  expect(document.querySelector(".ml-card-title")?.textContent).not.toContain("オムレツ");
  const panel = screen.getByRole("region", { name: "確かめたいこと" });
  const send = within(panel).getByRole("button", { name: "答えて解析し直す" }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);                                                  // まだ1問も答えていない
  const [first, second] = within(panel).getAllByRole("group");
  fireEvent.click(within(first).getByRole("button", { name: "はい" }));
  fireEvent.click(within(second).getByRole("button", { name: "いいえ" }));
  fireEvent.change(within(second).getByLabelText("ひとことで答える"), { target: { value: "豚" } });
  fireEvent.change(within(panel).getByLabelText(/ほかに伝えること/), { target: { value: "ソースは小皿1杯" } });
  expect(within(first).getByRole("button", { name: "はい" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(send);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/meals/${meal.id}`);
  // 答えた問いだけ送る。ほかに伝えることは、メモの終わりに足す
  expect(JSON.parse(String(init.body))).toEqual({
    action: "reanalyze",
    answers: [{ question: "ご飯は全部食べましたか?", answer: "はい" }, { question: "肉は鶏肉でしたか?", answer: "いいえ、豚" }],
    note: "カレーの汁は1/4ほど残した。オムレツは卵2個分。ソースは小皿1杯",
  });
});
