"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef } from "react";
import { shiftDay } from "./lib/day";
import { useArrowKeys } from "./lib/use-arrow-keys";
import { weekdayOf } from "./lib/workout-format";

const dayHref = (day: string) => `/workouts?month=${day.slice(0, 7)}&date=${day}`;

/** 履歴の日送り。‹ › と左右キーで1日ずつ移る(カレンダーは選んだ日の月に付いてくる)。今日より先へは送らない。 */
export function WorkoutDayStepper({ day, today }: { day: string; today: string }) {
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);
  const prev = shiftDay(day, -1);
  const next = day < today ? shiftDay(day, 1) : null;
  // 画面の上端へは戻さない(記録を見ている位置のまま、日だけを変える)。
  const go = (target: string) => () => router.push(dayHref(target), { scroll: false });
  useArrowKeys(ref, go(prev), next ? go(next) : undefined);
  return (
    <>
      <div className="dr-datebox" ref={ref}>
        <Link className="dr-step" href={dayHref(prev)} prefetch={false} scroll={false} aria-label="前の日">‹</Link>
        <label className="ml-date">
          <span className="sr-only">日付</span>
          <input type="date" value={day} max={today} onChange={(event) => { if (event.target.value) router.push(dayHref(event.target.value), { scroll: false }); }} />
        </label>
        {next ? <Link className="dr-step" href={dayHref(next)} prefetch={false} scroll={false} aria-label="次の日">›</Link> : <span className="dr-step is-disabled" aria-label="次の日はありません">›</span>}
        <span className="mp-period-label">({weekdayOf(day)})</span>
      </div>
      {day !== today ? <Link className="dr-current" href={dayHref(today)} prefetch={false} scroll={false}>今日へ</Link> : null}
    </>
  );
}
