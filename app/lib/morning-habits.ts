/** モーニングページの習慣(ヘッダーの累計「◯日目」)と飲酒日の集計。D1 にも cloudflare:workers にも触れない純粋なロジック。
 *
 *  - 期間の回数 = 期間の始めの直前のページから、期間の終わりの次のページまでの累計の増え分(累計が減った区間は0として足す)。
 *    直前のページが無い期間(いちばん古い期間)は、期間内の最初のページから数える。次のページが無い(最新の)期間は、期間内の最後のページまで。
 *  - 日ごとのやった日: ページ D と D+1 の累計の差が1以上なら D 日にやった。D+1 のページが無い日・最新日は「判定できない」で、やっていない日に数えない。
 *    ただし morning_page だけは、そのページ自体の日付で数える(ページがある日 = やった日、ページが無い過去の日 = やっていない日)。
 *  - 飲酒: status が入っている日が「判定できた日」、そのうち yes が飲んだ日。画面で手で直した日(manual)は、自動の判定の代わりにその値を使う
 *    (ページの無い日・翌朝のページが無くて判定できなかった日も、手で決めれば「判定できた日」に数える)。 */

import { addDays, daysBetween, weekdayIndex } from "./daily-report-summary.ts";
import { HABIT_KEYS, type HabitKey } from "./morning-page-input.ts";

export const HABIT_LABELS: Record<HabitKey, string> = {
  github_push: "GitHub Push",
  news: "News検索",
  english: "英語学習",
  reading: "読書",
  electric: "電気学習",
  workout: "筋トレ",
  morning_page: "モーニングページ",
};

/** D1 の morning_page_habits の1行 */
export type HabitRow = { date: string; habit: HabitKey; total: number; streak: number | null };
/** 飲酒を判定できた日(drinking_status が入っているページ)。date はその日の飲酒を指す。
 *  manual: true は手で直した値(status・note がそれ)。auto はそのとき置き換えられた自動の判定(無ければ null)。manual の無い行は自動の判定 */
export type DrinkingRow = { date: string; status: "yes" | "no"; note: string; manual?: boolean; auto?: { status: "yes" | "no"; note: string } | null };

/** done: やった日、none: やっていない日、unknown: 判定できない日(D+1 のページが無い) */
export type HabitDayState = "done" | "none" | "unknown";

export type HabitStat = {
  key: HabitKey;
  label: string;
  /** 期間の回数(累計の増え分。morning_page はページのある日数) */
  count: number;
  /** やった日と、やっていない日(判定できない日を含まない)。実施率 = doneDays / judgedDays */
  doneDays: number;
  judgedDays: number;
  rate: number | null;
  /** 期間の最後のページの累計(期間にページが無ければ null) */
  total: number | null;
  /** 日ごとの状態(その日のページが無く判定の根拠が無い日は載せない) */
  days: Record<string, HabitDayState>;
};

/** 飲酒の日ごとの判定。page は自動の判定に使ったページの日付(判定は翌朝のページ D+1 の記述から)。
 *  manual は手で直した値かどうか。auto は手で直す前の自動の判定(手で直していない日は、その日自身の判定。自動の判定が無い日は null) */
export type DrinkingDay = { status: "yes" | "no"; note: string; page: string; manual: boolean; auto: { status: "yes" | "no"; note: string } | null };
export type DrinkingStat = { yes: number; judged: number; days: Record<string, DrinkingDay> };

/** coverage: 記録のある範囲(最初のページの日〜今日)。この範囲で飲酒が判定できていない日が「判定できない」 */
export type HabitStats = { habits: HabitStat[]; drinking: DrinkingStat; hasData: boolean; coverage: { from: string | null; to: string } };

/** 累計の並び(日付順)の、隣り合うページの増え分の合計。減ったところは0 */
function totalGain(points: { date: string; total: number }[]): number {
  let gain = 0;
  for (let index = 1; index < points.length; index += 1) gain += Math.max(0, points[index].total - points[index - 1].total);
  return gain;
}

/** rows は期間の前後のページまで含む(app/lib/queries/morning-page.ts)。from・to は期間の最初と最後の日(YYYY-MM-DD)。
 *  morning_page の「やっていない日」は、最初のページの日と from の遅いほう〜今日と to の早いほうの間の、ページの無い日 */
export function buildHabitStats(rows: HabitRow[], drinks: DrinkingRow[], period: { from: string; to: string; today: string; firstDate: string | null }): HabitStats {
  const { from, to } = period;
  const byHabit = new Map<HabitKey, Map<string, HabitRow>>();
  const pageDates = new Set<string>();
  for (const row of rows) {
    const map = byHabit.get(row.habit) ?? new Map<string, HabitRow>();
    map.set(row.date, row);
    byHabit.set(row.habit, map);
    pageDates.add(row.date);
  }

  const habits = HABIT_KEYS.map((key): HabitStat => {
    const map = byHabit.get(key) ?? new Map<string, HabitRow>();
    const dates = [...map.keys()].sort();
    const inPeriod = dates.filter((date) => date >= from && date <= to);
    const days: Record<string, HabitDayState> = {};
    let count: number;
    let doneDays = 0;
    let judgedDays = 0;

    if (key === "morning_page") {
      // ページのある日 = やった日。ページの無い過去の日(最初のページの日以降、今日まで)はやっていない日
      const start = period.firstDate && period.firstDate > from ? period.firstDate : from;
      const end = period.today < to ? period.today : to;
      for (let date = start; date <= end; date = addDays(date, 1)) {
        const done = pageDates.has(date);
        days[date] = done ? "done" : "none";
        judgedDays += 1;
        if (done) doneDays += 1;
      }
      count = inPeriod.length;
    } else {
      for (const date of inPeriod) {
        const next = map.get(addDays(date, 1));
        if (!next) {
          days[date] = "unknown";
          continue;
        }
        const done = next.total - map.get(date)!.total >= 1;
        days[date] = done ? "done" : "none";
        judgedDays += 1;
        if (done) doneDays += 1;
      }
      // 期間の始めの直前のページ〜期間の終わりの次のページ(どちらも無ければ期間内の端のページ)
      const before = dates.filter((date) => date < from).at(-1);
      const after = dates.find((date) => date > to);
      const span = dates.filter((date) => (before ? date >= before : date >= from) && (after ? date <= after : date <= to));
      count = totalGain(span.map((date) => ({ date, total: map.get(date)!.total })));
    }
    const last = inPeriod.at(-1);
    return {
      key,
      label: HABIT_LABELS[key],
      count,
      doneDays,
      judgedDays,
      rate: judgedDays ? doneDays / judgedDays : null,
      total: last ? map.get(last)!.total : null,
      days,
    };
  });

  const drinking: DrinkingStat = { yes: 0, judged: 0, days: {} };
  for (const drink of drinks) {
    if (drink.date < from || drink.date > to) continue;
    drinking.judged += 1;
    if (drink.status === "yes") drinking.yes += 1;
    const manual = drink.manual === true;
    drinking.days[drink.date] = { status: drink.status, note: drink.note, page: addDays(drink.date, 1), manual, auto: manual ? drink.auto ?? null : { status: drink.status, note: drink.note } };
  }
  return { habits, drinking, hasData: rows.some((row) => row.date >= from && row.date <= to) || drinking.judged > 0, coverage: { from: period.firstDate, to: period.today } };
}

/** 画面で飲酒日を手で直した(manual: 手で決めた値、null なら手動を消して自動の判定に戻す)あとの集計。サーバーを読み直さずに画面を更新する。
 *  date は期間の中の日(集計の対象)であること */
export function withManualDrinking(stats: HabitStats, date: string, manual: { status: "yes" | "no"; note: string } | null): HabitStats {
  const existing = stats.drinking.days[date];
  const days = { ...stats.drinking.days };
  const auto = existing ? (existing.manual ? existing.auto : { status: existing.status, note: existing.note }) : null;
  if (manual) days[date] = { ...manual, page: addDays(date, 1), manual: true, auto };
  else if (auto) days[date] = { ...auto, page: addDays(date, 1), manual: false, auto };
  else delete days[date];
  const entries = Object.values(days);
  const judged = entries.length;
  return { ...stats, drinking: { yes: entries.filter((day) => day.status === "yes").length, judged, days }, hasData: stats.hasData || judged > 0 };
}

/** 年のカレンダーの1マスの状態: on(やった・飲んだ)、off(やっていない・飲んでいない)、unknown(判定できない)、null(記録の範囲の外) */
export type CellState = "on" | "off" | "unknown";

/** 飲酒の日ごとの状態。判定のある日は yes/no、無い日は記録の範囲(最初のページの日〜今日)なら unknown、範囲の外は null */
export function drinkingState(stats: HabitStats, date: string): CellState | null {
  const day = stats.drinking.days[date];
  if (day) return day.status === "yes" ? "on" : "off";
  const { from, to } = stats.coverage;
  return from && date >= from && date <= to ? "unknown" : null;
}

/** 習慣の日ごとの状態(habit.days にある日だけ。無い日は null) */
export function habitCellState(state: HabitDayState | undefined): CellState | null {
  return state === "done" ? "on" : state === "none" ? "off" : state === "unknown" ? "unknown" : null;
}

/** 年のカレンダー(GitHub の草と同じ形)の並び。縦が曜日(月〜日)、横が週。columns[週][曜日] は日付(年の外・範囲外の空きは null)。
 *  monthStarts は各月の1日がある週の位置(月の目盛り用) */
export function yearCalendarLayout(year: string): { columns: (string | null)[][]; monthStarts: { month: string; column: number }[] } {
  const first = `${year}-01-01`;
  const lead = weekdayIndex(first);
  const total = daysBetween(first, `${year}-12-31`) + 1;
  const columns: (string | null)[][] = Array.from({ length: Math.ceil((lead + total) / 7) }, () => Array<string | null>(7).fill(null));
  for (let offset = 0; offset < total; offset += 1) {
    const index = lead + offset;
    columns[Math.floor(index / 7)][index % 7] = addDays(first, offset);
  }
  const monthStarts = Array.from({ length: 12 }, (_, month) => {
    const key = `${year}-${String(month + 1).padStart(2, "0")}`;
    return { month: key, column: Math.floor((lead + daysBetween(first, `${key}-01`)) / 7) };
  });
  return { columns, monthStarts };
}

/** 年の12か月それぞれの「on の日数」(カレンダーの横の棒) */
export function monthlyOnCounts(year: string, stateOf: (date: string) => CellState | null): { month: string; count: number }[] {
  const counts = new Map<string, number>();
  const { columns } = yearCalendarLayout(year);
  for (const date of columns.flat()) {
    if (date && stateOf(date) === "on") counts.set(date.slice(0, 7), (counts.get(date.slice(0, 7)) ?? 0) + 1);
  }
  return Array.from({ length: 12 }, (_, index) => {
    const month = `${year}-${String(index + 1).padStart(2, "0")}`;
    return { month, count: counts.get(month) ?? 0 };
  });
}
