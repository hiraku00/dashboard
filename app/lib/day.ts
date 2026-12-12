/** YYYY-MM-DD の日付を days 日ずらす(暦の上の計算だけで、時差は関係しない)。 */
export function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
