"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PortalHeader } from "./portal-nav";
import { formatPostedAt } from "./lib/openchat-query.ts";
import { formatMinutes, weekdayLabel } from "./lib/daily-report-summary.ts";

type DashboardState = {
  watch: { total: number; completed: number };
  textTube: { total: number; latest: { id: string; title: string; channel_name: string } | null };
  assets: { totalUsd: number; totalJpy: number; latestAt: string | null; sourceCount: number };
  todo: { total: number; completed: number };
  openchat?: { total: number; latestPostedAt: string | null };
  dailyReport?: { total: number; latestDate: string | null; weekDays?: number; weekMinutes?: number };
  meals?: { todayCount: number; todayKcal: number; unconfirmed: number };
  morningPage?: { total: number; latestDate: string | null };
  workouts?: { weekCount: number; latestDate: string | null };
  health?: { stepsDay: string | null; steps: number | null; sleepDay: string | null; asleepMin: number | null };
};

/** `2026-10-21` → `10/21(水)`。日付の文字列だけで計算する(タイムゾーンの影響を受けない)。 */
const shortReportDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}(${weekdayLabel(date)})`;

/** ヘルスケアのカードの補足: 最後に届いた日と、睡眠。 */
function healthNote(health: NonNullable<DashboardState["health"]>) {
  const parts = [health.stepsDay ? shortReportDate(health.stepsDay) : null, health.asleepMin != null ? `睡眠 ${formatMinutes(health.asleepMin)}` : null].filter(Boolean);
  return parts.length ? parts.join("・") : "受け取り待ち";
}

const yen = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function PortalHome({
  initial = null,
}: {
  // Passed by app/page.tsx (a Server Component) after fetching this directly
  // from D1 -- see app/lib/queries/portal.ts. Optional so this component
  // still works exactly as before (client-side fetch on mount) if ever
  // rendered without it; that keeps a rollback to the old page.tsx a
  // one-line change, not a two-sided one.
  initial?: DashboardState | null;
} = {}) {
  const [state, setState] = useState<DashboardState | null>(initial);
  const [error, setError] = useState("");
  useEffect(() => {
    // The server already fetched this once for the initial render; only
    // fall back to a client-side fetch when it didn't produce anything --
    // either this component was rendered without server data at all (the
    // pre-RSC path), or the server-side fetch itself failed (see
    // app/page.tsx's catch). Either way the client attempts the exact same
    // fetch the pre-RSC page always made, so a transient SSR-side failure
    // gets a second, independent chance to succeed instead of being shown
    // to the user as a hard error.
    if (initial) return;
    fetch("/api/portal/summary").then(async (response) => { if (!response.ok) throw new Error("データを読み込めませんでした。"); setState(await response.json()); }).catch((reason) => setError(reason instanceof Error ? reason.message : "読み込みに失敗しました。"));
    // `initial` is intentionally omitted below: this effect only reads it
    // once to decide whether to fetch at all (a prop from the server that
    // cannot meaningfully change after the initial render), and this page
    // has no filters or params to react to, so there is nothing to re-fetch
    // on -- matching the pre-RSC behavior of fetching exactly once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <main className="portal-shell dashboard-shell">
    <PortalHeader title="Dashboard" active="/" />
    {error && <p className="notice" role="alert">{error}</p>}
    {/* prefetch={false}: see the comment in portal-nav.tsx -- these Links
        point at the same pages this dashboard is migrating to Server
        Components one at a time, and an unprefetched Link only fetches its
        target when actually clicked instead of for every card shown here on
        every portal visit. */}
    <section className="portal-cards" aria-label="機能一覧">
      <Link className="portal-card portal-card-watch" href="/watch-list" prefetch={false}><h2>Watch List</h2><strong>{state?.watch.total ?? "—"}<small> 件</small></strong><p>{state ? `${state.watch.completed}件完了` : "読み込み中"}</p></Link>
      <Link className="portal-card portal-card-openchat" href="/chikirin" prefetch={false}><h2>ちきりんオプチャ</h2><strong>{state?.openchat?.total ?? "—"}<small> 番組</small></strong><p>{state ? (state.openchat?.latestPostedAt ? `最新 ${formatPostedAt(state.openchat.latestPostedAt, "exact")}` : "同期待ち") : "読み込み中"}</p></Link>
      <Link className="portal-card portal-card-text" href="/text-tube" prefetch={false}><h2>TextTube</h2><strong>{state?.textTube.total ?? "—"}<small> 本</small></strong><p>{state?.textTube.latest?.title ?? (state ? "" : "読み込み中")}</p></Link>
      <Link className="portal-card portal-card-asset" href="/manage-asset" prefetch={false}><h2>Manage Asset</h2><strong>{state ? usd.format(state.assets.totalUsd) : "—"}</strong><p>{state ? `${yen.format(state.assets.totalJpy)}円` : "読み込み中"}</p></Link>
      <Link className="portal-card portal-card-todo" href="/todo" prefetch={false}><h2>To Do</h2><strong>{state?.todo.total ?? "—"}<small> 件</small></strong><p>{state ? `${state.todo.completed}件完了` : "読み込み中"}</p></Link>
      <Link className="portal-card portal-card-daily" href="/daily-report" prefetch={false}><h2>日報</h2><strong>{state?.dailyReport?.weekDays ? formatMinutes((state.dailyReport.weekMinutes ?? 0) / state.dailyReport.weekDays) : "—"}<small> /日</small></strong><p>{state ? (state.dailyReport?.latestDate ? `今週 ${state.dailyReport.weekDays ?? 0}日分の1日平均・最新 ${shortReportDate(state.dailyReport.latestDate)}` : "取り込み待ち") : "読み込み中"}</p></Link>
      <Link className="portal-card portal-card-morning" href="/morning-page" prefetch={false}><h2>モーニングページ</h2><strong>{state?.morningPage?.total ?? "—"}<small> ページ</small></strong><p>{state ? (state.morningPage?.latestDate ? `最新 ${shortReportDate(state.morningPage.latestDate)}` : "取り込み待ち") : "読み込み中"}</p></Link>
      <Link className="portal-card portal-card-meals" href="/meals" prefetch={false}><h2>食事</h2><strong>{state?.meals ? state.meals.todayKcal : "—"}<small> kcal</small></strong><p>{state ? (state.meals?.todayCount ? `今日 ${state.meals.todayCount}食${state.meals.unconfirmed ? `・確認待ち ${state.meals.unconfirmed}件` : ""}` : "今日はまだ記録なし") : "読み込み中"}</p></Link>
      <Link className="portal-card portal-card-workouts" href="/workouts" prefetch={false}><h2>筋トレ</h2><strong>{state?.workouts ? state.workouts.weekCount : "—"}<small> 回</small></strong><p>{state ? (state.workouts?.latestDate ? `今週・最新 ${shortReportDate(state.workouts.latestDate)}` : "同期待ち") : "読み込み中"}</p></Link>
      <Link className="portal-card portal-card-health" href="/health" prefetch={false}><h2>ヘルスケア</h2><strong>{state?.health?.steps != null ? yen.format(state.health.steps) : "—"}<small> 歩</small></strong><p>{state ? (state.health ? healthNote(state.health) : "受け取り待ち") : "読み込み中"}</p></Link>
      <Link className="portal-card" href="/settings/storage" prefetch={false}><h2>使用量</h2><strong>R2 / D1</strong><p>保存容量・DB利用量・TextTube字幕API</p></Link>
    </section>
  </main>;
}
