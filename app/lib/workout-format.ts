/** 筋トレ記録の表示の部品(docs/workout-log-design.md §8)。クライアントからも読めるよう、D1 は使わない。 */
import { shiftDay } from "./health-input";
import { bangkokDay } from "./workout-stats";

export { shiftDay, bangkokDay };

const LBS_PER_KG = 2.20462;
export type WeightUnit = "kg" | "lbs";

export const fromKg = (kg: number, unit: WeightUnit) => (unit === "lbs" ? kg * LBS_PER_KG : kg);
export const toKg = (value: number, unit: WeightUnit) => Math.round((unit === "lbs" ? value / LBS_PER_KG : value) * 1000) / 1000;

const trim = (value: number) => (Number.isInteger(Math.round(value * 10) / 10) && Math.abs(value - Math.round(value)) < 0.05 ? String(Math.round(value)) : value.toFixed(1));

/** 重量の表示。小数が要らなければ整数(アプリの weightString と同じ) */
export function weightLabel(kg: number | null, bodyweight: boolean, unit: WeightUnit): string {
  if (bodyweight || kg === null) return "自重";
  return `${trim(fromKg(kg, unit))} ${unit}`;
}

export const volumeLabel = (kg: number, unit: WeightUnit) => `${Math.round(fromKg(kg, unit)).toLocaleString("ja-JP")} ${unit}`;
export const e1rmLabel = (kg: number | null, unit: WeightUnit) => (kg === null ? "—" : trim(fromKg(kg, unit)));

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
export const weekdayOf = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
export const dayTitle = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}(${weekdayOf(day)})`;
export const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

/** UTC の時刻(ISO)を、バンコクの HH:MM で */
export function bangkokTime(iso: string | null): string {
  if (!iso) return "--:--";
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? "--:--" : new Date(ms + 7 * 3600_000).toISOString().slice(11, 16);
}

/** 日付と HH:MM(バンコク)から UTC の ISO を作る */
export function bangkokToIso(day: string, hhmm: string): string | null {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const ms = Date.parse(`${day}T${hhmm}:00+07:00`);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** 時間の表示。1時間に満たなければ「37分」、以上なら「1時間8分」 */
export function durationLabel(seconds: number | null): string {
  if (seconds === null) return "—";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes}分` : `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

export const monthOf = (day: string) => day.slice(0, 7);
export function shiftMonth(month: string, delta: number): string {
  const [year, mon] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, mon - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}
export const daysInMonth = (month: string) => {
  const [year, mon] = month.split("-").map(Number);
  return new Date(Date.UTC(year, mon, 0)).getUTCDate();
};
/** 月の1日の曜日(月曜始まりで 0〜6) */
export const firstWeekdayMonday = (month: string) => (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7;
/** 週の月曜(その日を含む週の頭) */
export function weekStart(day: string): string {
  const offset = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return shiftDay(day, -offset);
}
