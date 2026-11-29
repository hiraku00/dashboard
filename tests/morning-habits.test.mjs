import { describe, expect, test } from "vitest";
import { buildHabitStats, drinkingState, habitCellState, monthlyOnCounts, withManualDrinking, yearCalendarLayout } from "../app/lib/morning-habits.ts";

const h = (date, habit, total) => ({ date, habit, total, streak: null });
const PERIOD = { from: "2026-11-01", to: "2026-11-30", today: "2026-11-27", firstDate: "2026-10-01" };
const find = (stats, key) => stats.habits.find((habit) => habit.key === key);

describe("buildHabitStats", () => {
  // 10/31(期間の前のページ)が100、11/1が100(やっていない)、11/2が101(11/1は…)
  const rows = [
    h("2026-10-31", "reading", 100),
    h("2026-11-01", "reading", 101), // 10/31 にやった(月の外)
    h("2026-11-02", "reading", 101), // 11/1 はやっていない
    h("2026-11-03", "reading", 103), // 11/2 にやった(差2でも1日)
    // 11/4 のページが無い → 11/3 は判定できない
    h("2026-11-05", "reading", 103),
    h("2026-12-01", "reading", 110),
  ];
  const stats = buildHabitStats(rows, [], PERIOD);
  const reading = find(stats, "reading");

  test("回数は期間の直前のページ〜次のページの累計の差", () => {
    expect(reading.count).toBe(10);
  });

  test("日ごとは翌日のページとの差で決め、翌日のページが無い日は判定できない", () => {
    expect(reading.days).toEqual({ "2026-11-01": "none", "2026-11-02": "done", "2026-11-03": "unknown", "2026-11-05": "unknown" });
    expect(reading.doneDays).toBe(1);
    expect(reading.judgedDays).toBe(2);
    expect(reading.rate).toBe(0.5);
    expect(reading.total).toBe(103);
  });

  test("累計が減った区間は0として数える", () => {
    const reset = buildHabitStats([h("2026-10-31", "news", 50), h("2026-11-01", "news", 3), h("2026-11-02", "news", 5), h("2026-12-01", "news", 5)], [], PERIOD);
    expect(find(reset, "news").count).toBe(2);
    expect(find(reset, "news").days["2026-11-01"]).toBe("done");
  });

  test("直前のページが無い期間は期間内の最初のページから、次のページが無い期間は最後のページまで", () => {
    const only = buildHabitStats([h("2026-11-02", "workout", 10), h("2026-11-03", "workout", 11), h("2026-11-04", "workout", 15)], [], PERIOD);
    expect(find(only, "workout").count).toBe(5);
  });

  test("morning_page はページのある日をやった日、無い過去の日をやっていない日にする", () => {
    const pages = ["2026-11-02", "2026-11-03"].map((date) => h(date, "morning_page", 1));
    const mp = find(buildHabitStats(pages, [], { ...PERIOD, firstDate: "2026-11-01" }), "morning_page");
    expect(mp.count).toBe(2);
    expect(mp.days["2026-11-01"]).toBe("none");
    expect(mp.days["2026-11-02"]).toBe("done");
    expect(mp.days["2026-11-27"]).toBe("none");
    expect(mp.days["2026-11-28"]).toBeUndefined();
    expect(mp.judgedDays).toBe(27);
    expect(mp.doneDays).toBe(2);
  });

  test("習慣の行が無くてもエラーにならず空の集計を返す", () => {
    const empty = buildHabitStats([], [], PERIOD);
    expect(empty.hasData).toBe(false);
    expect(empty.habits).toHaveLength(7);
    expect(empty.habits.every((habit) => habit.count === 0 && habit.doneDays === 0 && habit.total === null)).toBe(true);
  });

  test("飲酒は status のある日だけ判定できた日に数え、期間外は数えない", () => {
    const drinking = [
      { date: "2026-10-31", status: "yes", note: "" },
      { date: "2026-11-01", status: "yes", note: "ビール2缶" },
      { date: "2026-11-02", status: "no", note: "" },
      { date: "2026-11-03", status: "no", note: "" },
    ];
    const result = buildHabitStats([], drinking, PERIOD).drinking;
    expect(result.yes).toBe(1);
    expect(result.judged).toBe(3);
    expect(result.days["2026-11-01"]).toEqual({ status: "yes", note: "ビール2缶", page: "2026-11-02", manual: false, auto: { status: "yes", note: "ビール2缶" } });
  });
});

describe("飲酒のカレンダー", () => {
  const drinks = [{ date: "2026-11-01", status: "yes", note: "ビール2缶" }, { date: "2026-11-02", status: "no", note: "" }];
  const stats = buildHabitStats([], drinks, PERIOD);

  test("判定に使ったページは翌日の日付", () => {
    expect(stats.drinking.days["2026-11-01"]).toEqual({ status: "yes", note: "ビール2缶", page: "2026-11-02", manual: false, auto: { status: "yes", note: "ビール2缶" } });
  });

  test("状態は 飲んだ・飲んでいない・判定できない(範囲内)・範囲外(null)", () => {
    expect(drinkingState(stats, "2026-11-01")).toBe("on");
    expect(drinkingState(stats, "2026-11-02")).toBe("off");
    expect(drinkingState(stats, "2026-11-10")).toBe("unknown");
    expect(drinkingState(stats, "2026-11-28")).toBeNull(); // 今日より後
    expect(drinkingState(stats, "2026-09-30")).toBeNull(); // 最初のページより前
    expect(habitCellState("done")).toBe("on");
    expect(habitCellState("none")).toBe("off");
    expect(habitCellState(undefined)).toBeNull();
  });

  test("年のカレンダーは月曜始まりで、全日が1回ずつ並ぶ", () => {
    // 2026-01-01 は木曜(行3)
    const { columns, monthStarts } = yearCalendarLayout("2026");
    expect(columns).toHaveLength(53);
    expect(columns[0].slice(0, 4)).toEqual([null, null, null, "2026-01-01"]);
    const dates = columns.flat().filter(Boolean);
    expect(dates).toHaveLength(365);
    expect(new Set(dates).size).toBe(365);
    expect(columns.at(-1)[3]).toBe("2026-12-31");
    expect(monthStarts[0]).toEqual({ month: "2026-01", column: 0 });
    expect(monthStarts[1]).toEqual({ month: "2026-02", column: 4 }); // 2/1 は日曜、1/26 の週の次
  });

  test("日曜始まりの年・うるう年でも列数が足りる(2023: 日曜、2028: うるう年で土曜)", () => {
    expect(yearCalendarLayout("2023").columns[0].slice(0, 7)).toEqual([null, null, null, null, null, null, "2023-01-01"]);
    const leap = yearCalendarLayout("2028");
    expect(leap.columns.flat().filter(Boolean)).toHaveLength(366);
  });

  test("月ごとの日数は on の日だけ数える", () => {
    const counts = monthlyOnCounts("2026", (date) => drinkingState(stats, date));
    expect(counts).toHaveLength(12);
    expect(counts.find((entry) => entry.month === "2026-11").count).toBe(1);
    expect(counts.filter((entry) => entry.count).length).toBe(1);
  });
});

describe("手で直した飲酒", () => {
  const drinks = [
    { date: "2026-11-01", status: "yes", note: "ビール2缶" },
    { date: "2026-11-02", status: "no", note: "" },
    // 手動で自動の判定を置き換えた日(auto はその自動の判定)、自動の判定が無く手動だけの日
    { date: "2026-11-03", status: "no", note: "誤判定だった", manual: true, auto: { status: "yes", note: "ワインの話" } },
    { date: "2026-11-04", status: "yes", note: "外食", manual: true, auto: null },
  ];
  const stats = buildHabitStats([], drinks, PERIOD);

  test("手動の日は手動の値で数え、自動の判定は auto に残す。自動の判定が無い日も判定できた日に数える", () => {
    expect(stats.drinking).toMatchObject({ yes: 2, judged: 4 });
    expect(stats.drinking.days["2026-11-03"]).toEqual({ status: "no", note: "誤判定だった", page: "2026-11-04", manual: true, auto: { status: "yes", note: "ワインの話" } });
    expect(stats.drinking.days["2026-11-04"]).toMatchObject({ manual: true, auto: null });
    expect(drinkingState(stats, "2026-11-03")).toBe("off");
    expect(drinkingState(stats, "2026-11-04")).toBe("on");
  });

  test("withManualDrinking: 判定できなかった日を手で決めると、判定できた日に数える", () => {
    const next = withManualDrinking(stats, "2026-11-10", { status: "yes", note: "" });
    expect(next.drinking).toMatchObject({ yes: 3, judged: 5 });
    expect(next.drinking.days["2026-11-10"]).toMatchObject({ status: "yes", manual: true, auto: null });
    expect(drinkingState(next, "2026-11-10")).toBe("on");
    // 元の集計は変えない
    expect(stats.drinking.judged).toBe(4);
  });

  test("withManualDrinking: 自動の判定のある日を手で直すと置き換え、取り消すと自動の判定に戻る", () => {
    const fixed = withManualDrinking(stats, "2026-11-01", { status: "no", note: "勘違い" });
    expect(fixed.drinking).toMatchObject({ yes: 1, judged: 4 });
    expect(fixed.drinking.days["2026-11-01"]).toMatchObject({ status: "no", manual: true, auto: { status: "yes", note: "ビール2缶" } });
    const back = withManualDrinking(fixed, "2026-11-01", null);
    expect(back.drinking).toEqual(stats.drinking);
  });

  test("withManualDrinking: 自動の判定が無い日の手動を取り消すと、判定できない日に戻る", () => {
    const back = withManualDrinking(stats, "2026-11-04", null);
    expect(back.drinking.days["2026-11-04"]).toBeUndefined();
    expect(back.drinking).toMatchObject({ yes: 1, judged: 3 });
    expect(drinkingState(back, "2026-11-04")).toBe("unknown");
  });
});
