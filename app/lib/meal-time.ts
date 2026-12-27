/** 食事記録(/meals)の時刻と日付。普段は Asia/Bangkok、日本に滞在している期間だけ Asia/Tokyo で扱う。
 *  保存している eaten_at は UTC なので、期間を直すだけで表示が変わる(day は保存時に決まるので、過去の期間を直したら食事の day も要確認)。
 *  I/O の無い純関数(ブラウザとサーバーの両方が使う)。To Do など他の画面の日付は todo-date.ts のまま。 */

export type JapanStay = {
  /** 日本時間にする最初の日(YYYY-MM-DD) */
  from: string;
  /** 日本時間にする最後の日。帰る日が決まるまでは null(ずっと日本時間) */
  to: string | null;
};

/** 日本に滞在している期間。帰ったら to を埋め、次の滞在は行を足す */
export const JAPAN_STAYS: JapanStay[] = [{ from: "2026-12-26", to: null }];

type Zone = { timeZone: string; offset: string; label: string };
const BANGKOK: Zone = { timeZone: "Asia/Bangkok", offset: "+07:00", label: "バンコク時間" };
const JAPAN: Zone = { timeZone: "Asia/Tokyo", offset: "+09:00", label: "日本時間" };

const formatter = (timeZone: string) => new Intl.DateTimeFormat("en-CA", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const FORMATTERS = { [BANGKOK.timeZone]: formatter(BANGKOK.timeZone), [JAPAN.timeZone]: formatter(JAPAN.timeZone) };

function localIn(zone: Zone, date: Date): string {
  const parts = FORMATTERS[zone.timeZone].formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${value("year")}-${value("month")}-${value("day")}T${value("hour")}:${value("minute")}`;
}

/** その瞬間に使う時間帯。始まりはバンコクの0時(前日の深夜の食事を、滞在の初日へ動かさない)、終わりは日本の24時 */
function zoneAt(date: Date, stays: JapanStay[]): Zone {
  const bangkokDay = localIn(BANGKOK, date).slice(0, 10);
  const japanDay = localIn(JAPAN, date).slice(0, 10);
  return stays.some((stay) => bangkokDay >= stay.from && (stay.to === null || japanDay <= stay.to)) ? JAPAN : BANGKOK;
}

/** フォームの日付("YYYY-MM-DD…")に使う時間帯 */
function zoneOfLocal(local: string, stays: JapanStay[]): Zone {
  const day = local.slice(0, 10);
  return stays.some((stay) => day >= stay.from && (stay.to === null || day <= stay.to)) ? JAPAN : BANGKOK;
}

/** 時刻を、その時の滞在先の "YYYY-MM-DDTHH:mm" にする(フォームの「食べた時刻」) */
export function mealLocal(date: Date, stays = JAPAN_STAYS): string {
  return localIn(zoneAt(date, stays), date);
}

/** "YYYY-MM-DDTHH:mm"(その日の滞在先の時刻)をタイムゾーン付きの ISO にする */
export function mealLocalToIso(local: string, stays = JAPAN_STAYS): string {
  return `${local.length === 16 ? `${local}:00` : local}${zoneOfLocal(local, stays).offset}`;
}

/** フォームの日付に使っている時間帯の名前(「バンコク時間」「日本時間」) */
export function mealZoneLabel(local: string, stays = JAPAN_STAYS): string {
  return zoneOfLocal(local, stays).label;
}

/** 保存した時刻(ISO)の "HH:mm" */
export function timeLabel(eatenAt: string, stays = JAPAN_STAYS): string {
  return mealLocal(new Date(eatenAt), stays).slice(11);
}

/** 食事の「日」(滞在先の0時が境目) */
export function mealDay(eatenAt: string, stays = JAPAN_STAYS): string {
  return mealLocal(new Date(eatenAt), stays).slice(0, 10);
}

/** 食事の画面の「今日」 */
export function mealToday(now = new Date()): string {
  return mealLocal(now).slice(0, 10);
}

/** 解析(Mac)のプロンプトに書く時刻。例 "2026-12-26 12:10(日本時間)" */
export function mealPromptTime(eatenAt: string): string {
  const date = new Date(eatenAt);
  return `${mealLocal(date).replace("T", " ")}(${zoneAt(date, JAPAN_STAYS).label})`;
}
