import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { emptyNutrients } from "@/app/lib/meal-nutrients";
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
  today: "2026-12-01", day: "2026-12-01", meals: [], inbox: [], recentPlaces: [], customFoods: [],
  menus: [{ id: "00000000-0000-4000-8000-000000000001", name: "夜の定番", mealType: "dinner", useCount: 1, items: [{ foodCode: "04046", label: "納豆", grams: 45, per100: per100(184) }] }],
};

const visible = (name: string) => Boolean(screen.queryByRole("button", { name: new RegExp(name) }));
// 記録のしかたの2択のボタン(「写真を足すと記録できます」など、名前に「写真」を含む別のボタンと区別する)
const mode = (label: string) => within(screen.getByRole("group", { name: "記録のしかた" })).getByRole("button", { name: new RegExp(`^${label}`) });

test("the log tab first asks for one of two ways, and shows only that way's form", () => {
  render(<LogTab model={MODEL} onChanged={vi.fn()} onOpenManager={vi.fn()} />);
  const modes = screen.getByRole("group", { name: "記録のしかた" });
  expect(within(modes).getAllByRole("button").map((button) => button.querySelector("strong")?.textContent)).toEqual(["マイメニュー", "写真"]);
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
  expect(details.length).toBe(1);                                                    // 写真側の1つ(マイメニュー側は、メニューを選ぶまで出ない)
  const photoForm = screen.getByText("写真を撮る・選ぶ").closest("section")!;
  const more = photoForm.querySelector("details.ml-more") as HTMLDetailsElement;
  expect(more.open).toBe(false);
  expect(more.querySelector("summary small")?.textContent).toMatch(/^\d+\/\d+ \d\d:\d\d・[^・]+・(家|外食)$/);
  // メモは、畳んでいない側に出ている
  expect(photoForm.querySelector(".ml-memo-line")?.closest("details")).toBeNull();
});

const MEAL = (patch: Partial<MealView> = {}): MealView => ({
  id: "00000000-0000-4000-8000-0000000000a1", eatenAt: "2026-12-01T05:10:00.000Z", day: "2026-12-01", mealType: "lunch", placeKind: "out", placeName: "ร้านป้า", placeUrl: "",
  status: "confirmed", error: "", note: "", photoIds: ["00000000-0000-4000-8000-0000000000b1", "00000000-0000-4000-8000-0000000000b2"],
  items: [{ id: "i1", name: "ガパオライス", nameTh: "", grams: 300, source: "estimate", confidence: 0.8, portionNote: "", per100: { ...per100(150), protein: 6, salt: 1 }, ingredients: [], detail: { observations: "", portionBasis: "", alternatives: [], dishRef: "", eatenRatio: 1, cooking: "", flags: [] } }],
  totals: { ...per100(450), protein: 18, salt: 3 }, notes: { memoApplied: [], assumptions: [], questions: [] }, ...patch,
});

test("the day tab shows a radar of five axes with each share of the day's target, above the numbers", () => {
  render(<DayTab model={{ ...MODEL, meals: [MEAL()] }} onChanged={vi.fn()} />);
  const chart = screen.getByRole("img", { name: /450キロカロリー\(1日の目安の20%\)/ });
  expect(chart.getAttribute("aria-label")).toContain("たんぱく質 28%");            // 18 ÷ 65
  expect(chart.getAttribute("aria-label")).toContain("塩分 40%");                  // 3 ÷ 7.5
  expect(chart.querySelectorAll("polygon.ml-radar-value")).toHaveLength(1);
  expect(chart.querySelectorAll("line.ml-radar-axis")).toHaveLength(5);
  expect(screen.getByText("目安 2200kcal の 20%")).toBeTruthy();
  expect(screen.getByLabelText("1日の目安に対する割合").querySelectorAll("li")).toHaveLength(5);
});

test("a salt amount over the target turns red (and only salt: more of the others is not bad)", () => {
  const totals = { ...emptyNutrients(), kcal: 2000, salt: 10, protein: 100 };
  render(<NutrientRadar totals={totals} />);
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
