"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PortalHeader } from "./portal-nav";
import { MORNING_RANGES, MORNING_TABS, type CalendarDay, type MorningDay, type MorningPageModel, type MorningRange, type MorningTab, type OutfitItemCount, type TrendPoint } from "./lib/morning-page-model";
import { OUTFIT_LAYERS, emptyOutfit, type OutfitLayer } from "./lib/outfit";
import { drinkingState, habitCellState, monthlyOnCounts, withManualDrinking, yearCalendarLayout, type CellState, type DrinkingDay, type HabitStats } from "./lib/morning-habits";
import type { HabitKey } from "./lib/morning-page-input";
import { PLACE_GROUPS, classifyPlace, placeGroupLabel, type PlaceGroup } from "./lib/morning-page-places";
import { weekdayLabel } from "./lib/daily-report-summary";
import { OutfitTable } from "./outfit-table";
import { OutfitDialog } from "./morning-outfit-dialog";
import { useArrowKeys } from "./lib/use-arrow-keys";

/** /morning-page のワークスペース(docs/morning-page-design.md)。日報の画面と同じ作法で、
 *  ヘッダーの下のタブ(概要・内容・場所)で切り口を、ツールバー(月次・年次・全期間と前後)で期間を替える。
 *  期間はURLで持ちサーバーが読み直す(リンクで移動)。タブは全タブを描いて `hidden` で隠し、URLは tab だけ書き換える。 */


type Kind = "yesterday" | "plan" | "notes";
const KIND_LABEL: Record<Kind, string> = { yesterday: "昨日のこと", plan: "今日の予定", notes: "気がかり" };
const KINDS: Kind[] = ["yesterday", "plan", "notes"];

export function morningHref(range: MorningRange, anchor: string | null, tab: MorningTab, dayId?: string) {
  const query = new URLSearchParams();
  query.set("range", range);
  if (anchor && range !== "all") query.set("date", anchor);
  if (tab !== "summary") query.set("tab", tab);
  return `/morning-page?${query.toString()}${dayId ? `#${dayId}` : ""}`;
}
const dayId = (date: string) => `d-${date}`;
const minutesText = (minutes: number | null) => (minutes === null ? "—" : minutes < 60 ? `${minutes}分` : `${Math.floor(minutes / 60)}時間${String(minutes % 60).padStart(2, "0")}分`);
const shortDate = (date: string, weekday?: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}${weekday ? `(${weekday})` : ""}`;
const groupClass = (group: PlaceGroup | null) => (group ? ` is-${group}` : "");
const PERIOD_NOUN: Record<MorningRange, string> = { month: "この月", year: "この年", all: "全期間" };

function Panel({ title, sub, actions, children }: { title: string; sub?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="asset-panel dr-panel">
      <div className="panel-heading">
        <div>
          <h2>{title}</h2>
          {sub ? <span>{sub}</span> : null}
        </div>
        {actions}
      </div>
      <div className="dr-panel-body">{children}</div>
    </section>
  );
}

/** 1つを選ぶ、丸いボタンの列 */
function Chips<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; label: string }) {
  return (
    <div className="mp-chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" className={option.value === value ? "is-current" : undefined} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>{option.label}</button>
      ))}
    </div>
  );
}

export function MorningPageApp({ model, initialTab }: { model: MorningPageModel; initialTab: MorningTab }) {
  const [tab, setTab] = useState<MorningTab>(initialTab);
  /** 概要のカレンダーで押した日(内容タブでその日へ送る) */
  const [focus, setFocus] = useState<string | null>(null);
  /** 飲酒の集計。編集画面で手で直したら、サーバーを読み直さずにここを更新する(月次のカレンダーの印も、ここから作り直す) */
  const [stats, setStats] = useState(model.habitStats);
  /** 飲酒の編集画面を開いている日 */
  const [editing, setEditing] = useState<string | null>(null);
  /** 服装の編集画面を開いている日。保存したら、集計も変わるのでサーバーを読み直す */
  const [outfitEditing, setOutfitEditing] = useState<string | null>(null);
  const router = useRouter();
  const outfitDay = model.days.find((day) => day.date === outfitEditing);
  const live = useMemo<MorningPageModel>(() => ({
    ...model,
    habitStats: stats,
    calendar: { ...model.calendar, days: model.calendar.days.map((day) => ({ ...day, drinking: stats.drinking.days[day.date] ?? null })) },
  }), [model, stats]);

  const selectTab = (next: MorningTab, hash?: string) => {
    setTab(next);
    try {
      window.history.replaceState(null, "", morningHref(model.range, model.anchor, next, hash));
    } catch {
      // history が使えない環境でも、タブの切り替え自体は動く
    }
  };
  const openDay = (date: string) => {
    setFocus(date);
    selectTab("content", dayId(date));
  };

  const empty = (
    <section className="asset-panel dr-panel">
      <p className="dr-empty">
        {PERIOD_NOUN[model.range]}のページはありません。
        {model.nav.latest ? <> <Link className="text-link" href={morningHref(model.range, model.nav.latest, tab)} prefetch={false}>最新の{model.range === "year" ? "年" : "月"}へ</Link></> : null}
      </p>
    </section>
  );
  const hasPages = model.figures.pages > 0;

  return (
    <main className="portal-shell asset-workspace daily-report-workspace">
      <PortalHeader title="モーニングページ" active="/morning-page">
        <nav className="asset-tabs" aria-label="モーニングページ メニュー">
          {MORNING_TABS.map(([id, label]) => (
            <button key={id} type="button" className={tab === id ? "active" : ""} aria-current={tab === id ? "page" : undefined} onClick={() => selectTab(id)}>
              {label}
            </button>
          ))}
        </nav>
      </PortalHeader>

      {model.empty ? (
        <section className="asset-panel dr-panel"><p className="dr-empty">モーニングページはまだありません。auto-daily-report の morning_pages.py で送ると表示されます。</p></section>
      ) : (
        <>
          <MorningToolbar model={model} tab={tab} />
          <div hidden={tab !== "summary"}>{hasPages ? <SummaryTab model={live} onOpenDay={openDay} onEditDrinking={setEditing} /> : empty}</div>
          <div hidden={tab !== "content"}><ContentTab model={model} onEditOutfit={setOutfitEditing} focus={focus} active={tab === "content"} hasPages={hasPages} empty={empty} /></div>
          <div hidden={tab !== "place"}>{hasPages ? <PlaceTab model={model} /> : empty}</div>
          <div hidden={tab !== "outfit"}>{hasPages ? <OutfitTab model={model} onOpenDay={openDay} onEditOutfit={setOutfitEditing} /> : empty}</div>
          <div hidden={tab !== "habits"}>{hasPages ? <HabitsTab model={live} onEditDrinking={setEditing} /> : empty}</div>
        </>
      )}
      {outfitDay ? (
        <OutfitDialog key={outfitDay.date} date={outfitDay.date} title={`${outfitDay.date.slice(0, 4)}/${shortDate(outfitDay.date, outfitDay.weekday)}`}
          outfit={outfitDay.outfit} manual={Boolean(outfitDay.outfitManual)}
          itemNames={[...new Set(model.outfit.items.map((item) => item.item).filter(Boolean))]} brandNames={model.outfit.brands.map((item) => item.brand)}
          onClose={() => setOutfitEditing(null)} onSaved={() => router.refresh()} />
      ) : null}
      {editing ? <DrinkingDialog key={editing} date={editing} day={stats.drinking.days[editing] ?? null} onClose={() => setEditing(null)} onSaved={(date, manual) => setStats((current) => withManualDrinking(current, date, manual))} /> : null}
    </main>
  );
}

/* ───────── ツールバー ───────── */

const STEP_LABEL: Record<MorningRange, string> = { month: "月", year: "年", all: "" };

/** 期間の単位(プルダウン)・前後の移動・期間(押すと月や年を選ぶ)・最新へ。日報のツールバー(app/daily-report-toolbar.tsx)と同じ形 */
function MorningToolbar({ model, tab }: { model: MorningPageModel; tab: MorningTab }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { range, anchor, nav } = model;

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    const onClick = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  const go = (target: string | null) => (range !== "all" && target ? () => router.push(morningHref(range, target, tab)) : undefined);
  useArrowKeys(box, go(nav.prev), go(nav.next));

  const arrow = (target: string | null, direction: "prev" | "next") => {
    const label = `${direction === "prev" ? "前" : "次"}の${STEP_LABEL[range]}`;
    return target ? (
      <Link className="dr-step" href={morningHref(range, target, tab)} prefetch={false} aria-label={label} title={label}>{direction === "prev" ? "‹" : "›"}</Link>
    ) : (
      <span className="dr-step is-disabled" aria-label={`${label}はありません`}>{direction === "prev" ? "‹" : "›"}</span>
    );
  };

  return (
    <div className="page-toolbar dr-toolbar">
      <label className="dr-range">
        <span className="sr-only">期間の単位</span>
        <select value={range} onChange={(event) => { const next = event.target.value as MorningRange; router.push(morningHref(next, model.switchTo[next], tab)); }}>
          {MORNING_RANGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {range === "all" ? (
        <span className="mp-period-label">{model.label}</span>
      ) : (
        <div className="dr-datebox" ref={box}>
          {arrow(nav.prev, "prev")}
          <button type="button" className="dr-date-button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            <svg className="dr-cal-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>{model.label}<span aria-hidden="true" className="dr-caret">▾</span>
          </button>
          {arrow(nav.next, "next")}
          {open ? <PeriodPicker model={model} tab={tab} onPick={() => setOpen(false)} /> : null}
        </div>
      )}
      {range !== "all" && nav.latest && nav.latest !== anchor ? (
        <Link className="text-link dr-current" href={morningHref(range, nav.latest, tab)} prefetch={false}>最新の{STEP_LABEL[range]}へ</Link>
      ) : null}
    </div>
  );
}

/** 月次は年を送って12か月から、年次は年の一覧から選ぶ(ページのある月・年だけ押せる) */
function PeriodPicker({ model, tab, onPick }: { model: MorningPageModel; tab: MorningTab; onPick: () => void }) {
  const years = model.years.map((group) => group.year);
  const [year, setYear] = useState(model.anchor?.slice(0, 4) ?? years.at(-1) ?? "");
  if (model.range === "year") {
    return (
      <div className="dr-calendar" role="dialog" aria-label="年を選ぶ">
        <div className="dr-cal-months">
          {years.map((value) => (
            <Link key={value} href={morningHref("year", value, tab)} prefetch={false} onClick={onPick} className={value === model.anchor ? "is-selected" : ""} aria-current={value === model.anchor ? "date" : undefined}>{value}年</Link>
          ))}
        </div>
      </div>
    );
  }
  const index = years.indexOf(year);
  const months = new Map((model.years.find((group) => group.year === year)?.months ?? []).map((item) => [item.month, item.pages]));
  return (
    <div className="dr-calendar" role="dialog" aria-label="月を選ぶ">
      <div className="dr-cal-head">
        <button type="button" disabled={index <= 0} onClick={() => setYear(years[index - 1])} aria-label="前の年">‹</button>
        <strong>{year}年</strong>
        <button type="button" disabled={index < 0 || index >= years.length - 1} onClick={() => setYear(years[index + 1])} aria-label="次の年">›</button>
      </div>
      <div className="dr-cal-months">
        {Array.from({ length: 12 }, (_, i) => {
          const month = `${year}-${String(i + 1).padStart(2, "0")}`;
          const pages = months.get(month);
          return pages === undefined ? (
            <span key={month} className="is-empty">{i + 1}月</span>
          ) : (
            <Link key={month} href={morningHref("month", month, tab)} prefetch={false} onClick={onPick} className={month === model.anchor ? "is-selected" : ""} aria-current={month === model.anchor ? "date" : undefined} title={`${pages}日分`}>{i + 1}月</Link>
          );
        })}
      </div>
      <p className="dr-note">ページのある月だけ選べます</p>
    </div>
  );
}

/* ───────── 共通 ───────── */

function Figure({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="dr-rf-figure">
      <p>{label}</p>
      <strong>{value}</strong>
      {sub ? <span>{sub}</span> : null}
    </div>
  );
}

function Figures({ model }: { model: MorningPageModel }) {
  const { figures } = model;
  return (
    <section className="asset-panel dr-panel">
      <div className="dr-rf-figures mp-figures">
        <Figure label="書いた日" value={<>{figures.pages.toLocaleString("ja-JP")}<small>/{figures.days.toLocaleString("ja-JP")}日</small></>} sub={figures.days ? `${Math.round((figures.pages / figures.days) * 100)}%` : undefined} />
        <Figure label="平均の所要時間" value={minutesText(figures.avgMinutes)} sub={figures.longest ? `最長 ${minutesText(figures.longest.minutes)}（${shortDate(figures.longest.date)}）` : undefined} />
        <Figure label="平均の文字数" value={figures.avgChars === null ? "—" : <>{figures.avgChars.toLocaleString("ja-JP")}<small>字</small></>} />
      </div>
    </section>
  );
}

function PlaceLegend({ groups }: { groups: PlaceGroup[] }) {
  if (!groups.length) return null;
  return (
    <ul className="mp-legend" aria-label="場所の色">
      {groups.map((group) => <li key={group}><i className={`mp-swatch${groupClass(group)}`} />{placeGroupLabel(group)}</li>)}
    </ul>
  );
}

/** 月ごとの縦棒(CSS grid)。目盛りは左、月の数字は下(1月と先頭の月には年も)。棒はその月へのリンク */
function ColumnChart({ points, max, ticks, tickLabel, ariaLabel, render, title, tab }: {
  points: TrendPoint[];
  max: number;
  ticks: number[];
  tickLabel: (value: number) => string;
  ariaLabel: string;
  render: (point: TrendPoint) => ReactNode;
  title: (point: TrendPoint) => string;
  tab: MorningTab;
}) {
  return (
    <div className="mp-chart" role="group" aria-label={ariaLabel}>
      <div className="mp-chart-axis" aria-hidden="true">
        {ticks.map((tick) => <span key={tick} style={{ bottom: `${(tick / max) * 100}%` }}>{tickLabel(tick)}</span>)}
      </div>
      <div className="mp-chart-scroll">
        <div className="mp-chart-plot" style={{ ["--n" as string]: points.length }}>
          {ticks.map((tick) => <i key={tick} className="mp-chart-grid" style={{ bottom: `${(tick / max) * 100}%` }} aria-hidden="true" />)}
          {points.map((point, index) => {
            const monthNumber = Number(point.month.slice(5, 7));
            const showYear = index === 0 || monthNumber === 1;
            return (
              <Link key={point.month} href={morningHref("month", point.month, tab)} prefetch={false} className="mp-col" title={title(point)} aria-label={title(point).replace(/\n/g, "、")}>
                <span className="mp-col-bar">{render(point)}</span>
                <span className="mp-col-label">{monthNumber}{showYear ? <b>{point.month.slice(0, 4)}</b> : null}</span>
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ───────── 概要 ───────── */

function SummaryTab({ model, onOpenDay, onEditDrinking }: { model: MorningPageModel; onOpenDay: (date: string) => void; onEditDrinking: (date: string) => void }) {
  return (
    <div className="dr-stack">
      <Figures model={model} />
      {model.range === "month" ? <MonthCalendar model={model} onOpenDay={onOpenDay} onEditDrinking={onEditDrinking} /> : <TrendCharts model={model} />}
    </div>
  );
}

/** 月次: 月曜始まりのカレンダー。色は書いた場所、数字は所要時間。日を押すと内容タブのその日へ。
 *  日の右上の印(◆飲んだ・◇飲んでいない・・判定できない、手で直した日は「手」付き)を押すと、その日の飲酒の編集画面 */
function MonthCalendar({ model, onOpenDay, onEditDrinking }: { model: MorningPageModel; onOpenDay: (date: string) => void; onEditDrinking: (date: string) => void }) {
  const { calendar } = model;
  const [showDrinking, setShowDrinking] = useState(true);
  const usedGroups = PLACE_GROUPS.map((entry) => entry.group).filter((group) => calendar.days.some((day) => day.group === group));
  const drinkText = (day: CalendarDay) => (showDrinking && day.drinking ? `・${drinkingText(day.drinking)}` : "");
  const label = (day: CalendarDay) => (day.written ? `${shortDate(day.date)} ${minutesText(day.minutes)}${day.chars !== null ? `・${day.chars.toLocaleString("ja-JP")}字` : ""}${day.place ? `・${day.place}` : ""}` : `${shortDate(day.date)} 書かなかった日`) + drinkText(day);
  const edit = (day: CalendarDay) => <DrinkEditButton date={day.date} day={day.drinking} onClick={() => onEditDrinking(day.date)} />;
  return (
    <Panel
      title="日ごと"
      sub="色は書いた場所、数字は書いていた時間。日を押すと、その日の内容を開きます。右上の飲酒の印を押すと、飲酒を直せます"
      actions={<label className="mp-toggle"><input type="checkbox" checked={showDrinking} onChange={(event) => setShowDrinking(event.target.checked)} />飲酒を重ねる</label>}
    >
      <div className="mp-calendar">
        <div className="mp-cal-row mp-cal-weekdays" aria-hidden="true">{["月", "火", "水", "木", "金", "土", "日"].map((name) => <span key={name}>{name}</span>)}</div>
        <div className="mp-cal-grid" role="group" aria-label={`${model.label}の日ごと`}>
          {Array.from({ length: calendar.lead }, (_, index) => <span key={`lead-${index}`} className="mp-cal-day is-blank" aria-hidden="true" />)}
          {calendar.days.map((day) => (
            <div key={day.date} className="mp-cal-cell">
              {day.written ? (
                <button type="button" className={`mp-cal-day is-written${groupClass(day.group)}`} title={label(day)} aria-label={label(day)} onClick={() => onOpenDay(day.date)}>
                  <b>{day.day}</b>
                  {day.minutes === null ? <span>—</span> : <><span className="mp-cal-long">{minutesText(day.minutes)}</span><span className="mp-cal-short">{day.minutes}分</span></>}
                  <i />
                </button>
              ) : (
                <span className={`mp-cal-day ${day.future ? "is-future" : "is-off"}`} title={day.future ? undefined : label(day)}><b>{day.day}</b></span>
              )}
              {showDrinking && !day.future ? edit(day) : null}
            </div>
          ))}
        </div>
      </div>
      <PlaceLegend groups={usedGroups} />
      {showDrinking ? <p className="mp-cal-note"><em className="mp-drink-mark" aria-hidden="true">◆</em> 飲んだ日、◇ 飲んでいない日、・ 判定できない日(自動判定は翌朝のページの記述から)。<b className="mp-manual-badge">手</b> は手で直した日。印を押すと、飲んだ・飲んでいないを手で決められます</p> : null}
    </Panel>
  );
}

/** 飲酒の判定の文(ツールチップ用) */
function drinkingText(day: DrinkingDay): string {
  return `${day.status === "yes" ? `飲んだ${day.note ? `(${day.note})` : ""}` : "飲んでいない"}${day.manual ? "・手動" : `・判定に使ったページ ${shortDate(day.page)}`}`;
}

/** 日の飲酒の印。押すと編集画面を開く(判定が無い日は ・)。手で直した日は「手」のバッジが付く */
function DrinkEditButton({ date, day, onClick }: { date: string; day: DrinkingDay | null; onClick: () => void }) {
  const text = `${shortDate(date)} 飲酒: ${day ? drinkingText(day) : "判定できない"}(押すと編集)`;
  return (
    <button type="button" className={`mp-drink-edit${day ? ` is-${day.status}` : ""}`} title={text} aria-label={text} onClick={onClick}>
      <span aria-hidden="true">{day ? (day.status === "yes" ? "◆" : "◇") : "・"}</span>
      {day?.manual ? <b className="mp-manual-badge" aria-hidden="true">手</b> : null}
    </button>
  );
}

type Metric = "minutes" | "chars";

/** 年次・全期間: 月ごとの書いた日数と、平均の所要時間か文字数 */
function TrendCharts({ model }: { model: MorningPageModel }) {
  const [metric, setMetric] = useState<Metric>("minutes");
  const points = model.trend;
  const value = (point: TrendPoint) => (metric === "minutes" ? point.avgMinutes : point.avgChars);
  const step = metric === "minutes" ? 15 : 1000;
  const max = Math.max(step, Math.ceil(Math.max(0, ...points.map((point) => value(point) ?? 0)) / step) * step);
  const tickStep = max / step > 6 ? step * Math.ceil(max / step / 4) : step;
  const ticks = Array.from({ length: Math.floor(max / tickStep) + 1 }, (_, index) => index * tickStep);
  const metricLabel = (amount: number) => (metric === "minutes" ? (amount ? minutesText(amount) : "0") : amount ? `${(amount / 1000).toLocaleString("ja-JP")}千字` : "0");
  return (
    <>
      <Panel title="書いた日数" sub="月ごと。棒を押すとその月へ">
        <ColumnChart
          points={points}
          max={31}
          ticks={[0, 10, 20, 30]}
          tickLabel={(tick) => `${tick}日`}
          ariaLabel={`${model.label}の月ごとの書いた日数`}
          render={(point) => <i className="mp-seg is-metric" style={{ height: `${(point.pages / 31) * 100}%` }} />}
          title={(point) => `${point.label} ${point.pages}/${point.daysInMonth}日`}
          tab="summary"
        />
      </Panel>
      <Panel
        title={metric === "minutes" ? "平均の所要時間" : "平均の文字数"}
        sub="月ごと。書いた日だけの平均"
        actions={<Chips label="出す数字" value={metric} onChange={setMetric} options={[{ value: "minutes", label: "所要時間" }, { value: "chars", label: "文字数" }]} />}
      >
        <ColumnChart
          points={points}
          max={max}
          ticks={ticks}
          tickLabel={metricLabel}
          ariaLabel={`${model.label}の月ごとの${metric === "minutes" ? "平均の所要時間" : "平均の文字数"}`}
          render={(point) => (value(point) === null ? null : <i className="mp-seg is-metric" style={{ height: `${((value(point) ?? 0) / max) * 100}%` }} />)}
          title={(point) => `${point.label} ${metric === "minutes" ? minutesText(point.avgMinutes) : point.avgChars === null ? "—" : `${point.avgChars.toLocaleString("ja-JP")}字`}`}
          tab="summary"
        />
      </Panel>
    </>
  );
}

/* ───────── 内容 ───────── */

function SearchForm({ model }: { model: MorningPageModel }) {
  return (
    <section className="asset-panel dr-panel">
      <form className="mp-search" action="/morning-page" method="get">
        <input type="hidden" name="range" value={model.range} />
        {model.anchor ? <input type="hidden" name="date" value={model.anchor} /> : null}
        <input type="hidden" name="tab" value="content" />
        <label className="dr-search">
          <span className="sr-only">全期間から検索</span>
          <input type="search" name="q" defaultValue={model.search?.q ?? ""} placeholder="全期間の昨日のこと・予定・気がかりから検索" maxLength={100} />
        </label>
        <button type="submit" className="secondary-button">検索</button>
        {model.search ? <Link className="text-link" href={morningHref(model.range, model.anchor, "content")} prefetch={false}>検索をやめる</Link> : null}
      </form>
    </section>
  );
}

function ContentTab({ model, focus, active, hasPages, empty, onEditOutfit }: { onEditOutfit: (date: string) => void; model: MorningPageModel; focus: string | null; active: boolean; hasPages: boolean; empty: ReactNode }) {
  return (
    <div className="dr-stack">
      <SearchForm model={model} />
      {model.search ? <SearchResults model={model} /> : !hasPages ? empty : model.range === "month" ? <MonthDays key={focus ?? ""} onEditOutfit={onEditOutfit} model={model} focus={focus} active={active} /> : <MonthIndex model={model} />}
    </div>
  );
}

function SearchResults({ model }: { model: MorningPageModel }) {
  const search = model.search!;
  return (
    <Panel title={`「${search.q}」の検索結果`} sub={search.hits.length ? `${search.hits.length}件（全期間、新しい日から）` : undefined}>
      {search.hits.length ? (
        <div className="dr-table-scroll">
          <table className="asset-table dr-notes-table">
            <thead><tr><th scope="col">日付</th><th scope="col">種類</th><th scope="col">内容</th></tr></thead>
            <tbody>
              {search.hits.map((hit, index) => {
                const firstOfDay = index === 0 || search.hits[index - 1].date !== hit.date;
                return (
                  <tr key={`${hit.date}-${index}`} className={firstOfDay && index > 0 ? "is-new-day" : undefined}>
                    <th scope="row">{firstOfDay ? <Link href={morningHref("month", hit.date.slice(0, 7), "content", dayId(hit.date))} prefetch={false}>{hit.date}</Link> : null}</th>
                    <td><span className={`mp-kind is-${hit.kind}`}>{KIND_LABEL[hit.kind]}</span></td>
                    <td className="dr-note-text">{hit.text}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <p className="dr-empty">見つかりませんでした。</p>}
    </Panel>
  );
}

/** 月次: その月のページを新しい日から。種類で絞れる(カレンダーで日を押すと key が変わり、絞り込みを「すべて」に戻す) */
function MonthDays({ model, focus, active, onEditOutfit }: { onEditOutfit: (date: string) => void; model: MorningPageModel; focus: string | null; active: boolean }) {
  const [kind, setKind] = useState<Kind | "all">("all");
  const pageDays = useMemo(() => model.days.filter((day) => !day.outfitOnly), [model.days]);
  const days = useMemo(() => [...pageDays].reverse(), [pageDays]);
  const counts = Object.fromEntries(KINDS.map((key) => [key, pageDays.reduce((sum, day) => sum + day[key].length, 0)])) as Record<Kind, number>;
  const shown = kind === "all" ? days : days.filter((day) => day[kind].length > 0);

  // カレンダーで押した日・URLの #d-YYYY-MM-DD で来た日へ送る(押した日は色を付け、URLで来た日は :target で色が付く)
  useEffect(() => {
    if (!active) return;
    const target = focus ?? (window.location.hash.startsWith("#d-") ? window.location.hash.slice(3) : null);
    if (target) document.getElementById(dayId(target))?.scrollIntoView({ block: "start" });
  }, [focus, active]);

  return (
    <Panel
      title={`${model.label}の内容`}
      sub="新しい日から。2025年12月23日以降は、日報の「予定と振り返り」から補っています"
      actions={<Chips label="種類で絞る" value={kind} onChange={setKind} options={[{ value: "all", label: "すべて" }, ...KINDS.map((key) => ({ value: key, label: `${KIND_LABEL[key]} ${counts[key]}` }))]} />}
    >
      {shown.length ? (
        <div className="mp-days">
          {shown.map((day) => <DayEntry key={day.date} day={day} kind={kind} highlighted={day.date === focus} onEditOutfit={onEditOutfit} />)}
        </div>
      ) : <p className="dr-empty">この月には、{kind === "all" ? "ページ" : KIND_LABEL[kind]}がありません。</p>}
    </Panel>
  );
}

function Items({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="mp-items">
      <h3>{title}</h3>
      <ul>{items.map((text, index) => <li key={index}>{text}</li>)}</ul>
    </div>
  );
}

/** 1日分: 時刻・所要時間・文字数・場所、服装、昨日のこと・今日の予定・気がかり */
function DayEntry({ day, kind, highlighted, onEditOutfit }: { day: MorningDay; kind: Kind | "all"; highlighted: boolean; onEditOutfit: (date: string) => void }) {
  const hasText = day.yesterday.length + day.plan.length + day.notes.length > 0;
  const show = (key: Kind) => kind === "all" || kind === key;
  return (
    <article id={dayId(day.date)} className={`mp-day${highlighted ? " is-highlighted" : ""}`}>
      <div className="mp-day-head">
        <b>{shortDate(day.date, day.weekday)}</b>
        <span>{day.startedAt ? `${day.startedAt}〜${day.endedAt ?? ""}` : "時刻なし"}</span>
        <span>{minutesText(day.minutes)}</span>
        {day.chars !== null ? <span>{day.chars.toLocaleString("ja-JP")}字</span> : null}
        <em><i className={`mp-swatch${groupClass(classifyPlace(day.place))}`} />{day.place || "場所なし"}</em>
      </div>
      {kind === "all" ? (
        <div className="mp-day-outfit">
          {day.outfit ? <OutfitTable outfit={day.outfit} className="" /> : null}
          <OutfitEditButton day={day} onClick={onEditOutfit} />
        </div>
      ) : null}
      <div className="mp-day-body">
        {show("yesterday") ? <Items title={day.source === "report" ? "昨日のこと（PCの外の活動）" : "昨日のこと"} items={day.yesterday} /> : null}
        {show("plan") ? <Items title="今日の予定" items={day.plan} /> : null}
        {show("notes") ? <Items title="気がかり" items={day.notes} /> : null}
        {!hasText ? <p className="mp-source">{day.source === "header" ? "この日は、書いた時間と場所だけです。" : "この日のページには、取り出せる内容がありませんでした。"}</p> : null}
        {day.reportLink && kind === "all" ? <p className="mp-link"><Link className="text-link" href={day.reportLink} prefetch={false}>この日の予定と実績を、日報の振り返りで見る →</Link></p> : null}
      </div>
    </article>
  );
}

/** 年次・全期間: 1年分を並べると長すぎるので、一覧は出さず、月を選んで月次の内容へ */
function MonthIndex({ model }: { model: MorningPageModel }) {
  const years = model.range === "year" ? model.years.filter((group) => group.year === model.anchor) : [...model.years].reverse();
  return (
    <Panel title="月を選ぶ" sub="内容は月ごとに読みます。数字はその月に書いた日数">
      <div className="mp-month-index">
        {years.map((group) => {
          const pages = new Map(group.months.map((item) => [item.month, item.pages]));
          return (
            <div key={group.year} className="mp-month-year">
              <h3>{group.year}年</h3>
              <div className="mp-months">
                {Array.from({ length: 12 }, (_, i) => {
                  const month = `${group.year}-${String(i + 1).padStart(2, "0")}`;
                  const count = pages.get(month);
                  return count === undefined ? (
                    <span key={month} className="is-empty">{i + 1}月</span>
                  ) : (
                    <Link key={month} href={morningHref("month", month, "content")} prefetch={false}>{i + 1}月<small>{count}日</small></Link>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

/* ───────── 場所 ───────── */

function PlaceTab({ model }: { model: MorningPageModel }) {
  const points = model.trend;
  const usedGroups = PLACE_GROUPS.map((entry) => entry.group).filter((group) => points.some((point) => point.places[group] > 0));
  return (
    <div className="dr-stack">
      {model.range !== "month" ? (
        <Panel title="書いた場所" sub="月ごとの書いた日数を、場所で積み上げています。棒を押すとその月へ">
          <ColumnChart
            points={points}
            max={31}
            ticks={[0, 10, 20, 30]}
            tickLabel={(tick) => `${tick}日`}
            ariaLabel={`${model.label}の月ごとの書いた場所`}
            render={(point) => usedGroups.map((group) => (point.places[group] > 0 ? <i key={group} className={`mp-seg${groupClass(group)}`} style={{ height: `${(point.places[group] / 31) * 100}%` }} /> : null))}
            title={(point) => [`${point.label} ${point.pages}/${point.daysInMonth}日`, ...usedGroups.filter((group) => point.places[group] > 0).map((group) => `${placeGroupLabel(group)} ${point.places[group]}日`)].join("\n")}
            tab="place"
          />
          <PlaceLegend groups={usedGroups} />
        </Panel>
      ) : null}
      <Panel title="場所の内訳" sub="書いた日数。書いた場所を、自宅・共用スペースなどにまとめ、書いたままの名前を添えています">
        {model.places.length ? (
          <ul className="mp-places">
            {model.places.map((item) => (
              <li key={item.group}>
                <div className="mp-place-row">
                  <span><i className={`mp-swatch${groupClass(item.group)}`} />{item.label}</span>
                  <div className="mp-place-track"><i className={`mp-seg${groupClass(item.group)}`} style={{ width: `${(item.count / Math.max(1, model.figures.pages)) * 100}%` }} /></div>
                  <b>{item.count}日</b>
                </div>
                <small>{item.raw.map((raw) => `${raw.place} ${raw.count}`).join("・")}</small>
              </li>
            ))}
          </ul>
        ) : <p className="dr-empty">{PERIOD_NOUN[model.range]}のページはありません。</p>}
      </Panel>
    </div>
  );
}

/* ───────── 服装 ───────── */

const LAYER_LABEL: Record<OutfitItemCount["layer"], string> = Object.fromEntries(OUTFIT_LAYERS.map(({ key, label }) => [key, label])) as Record<OutfitItemCount["layer"], string>;

/** 品名とブランド(ブランドは後ろに薄く)。書いていない段は「—」 */
function Garment({ layer }: { layer: OutfitLayer }) {
  if (!layer.item && !layer.brand) return <span className="mp-faint">—</span>;
  return <>{layer.item || "—"}{layer.brand ? <small className="mp-brand">{layer.brand}</small> : null}</>;
}

function OutfitEditButton({ day, onClick }: { day: MorningDay; onClick: (date: string) => void }) {
  return (
    <button type="button" className="mp-outfit-edit" aria-label={`${shortDate(day.date, day.weekday)}の服装を直す`} onClick={() => onClick(day.date)}>
      直す{day.outfitManual ? <b className="mp-manual-badge">手</b> : null}
    </button>
  );
}

/** 服装: 月次は日ごとの表、どの期間も段・品名ごと・ブランドごとの着た日数(多い順) */
function OutfitTab({ model, onOpenDay, onEditOutfit }: { model: MorningPageModel; onOpenDay: (date: string) => void; onEditOutfit: (date: string) => void }) {
  const { outfit } = model;
  const since = outfit.firstDate ? `服装は${Number(outfit.firstDate.slice(0, 4))}年${Number(outfit.firstDate.slice(5, 7))}月${Number(outfit.firstDate.slice(8, 10))}日から書いています。` : "服装を書いたページはまだありません。";
  const days = [...model.days].reverse().filter((day) => day.outfit || day.outfitManual);
  if (!outfit.days && !days.length) {
    return (
      <div className="dr-stack">
        <section className="asset-panel dr-panel">
          <p className="dr-empty">
            {PERIOD_NOUN[model.range]}に服装を書いたページはありません。{since}
            {outfit.firstDate ? <> <Link className="text-link" href={morningHref("month", outfit.firstDate.slice(0, 7), "outfit")} prefetch={false}>書き始めた月へ</Link></> : null}
          </p>
        </section>
      </div>
    );
  }
  const items = OUTFIT_LAYERS.flatMap(({ key }) => outfit.items.filter((item) => item.layer === key));
  return (
    <div className="dr-stack">
      {model.range === "month" ? (
        <Panel title="日ごとの服装" sub={`${days.length}日分。新しい日から。日付を押すと、その日の内容へ(服装のみの日は押せません)`}>
          <div className="dr-table-scroll">
            <table className="asset-table mp-outfit-table">
              <thead><tr><th scope="col">日付</th>{OUTFIT_LAYERS.map(({ key, label }) => <th key={key} scope="col">{label}</th>)}<th scope="col">編集</th></tr></thead>
              <tbody>
                {days.map((day) => (
                  <tr key={day.date}>
                    <th scope="row">
                      {/* 同じページへの移動ではタブ(useState)が変わらないので、ふつうのクリックは概要のカレンダーと同じくその場でタブを切り替える。新しいタブで開くときは href のまま。服装だけの日は内容に無いのでリンクにしない */}
                      {day.outfitOnly ? <>{shortDate(day.date, day.weekday)}<small>(服装のみ)</small></> : (
                      <a
                        href={morningHref("month", day.date.slice(0, 7), "content", dayId(day.date))}
                        onClick={(event) => {
                          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                          event.preventDefault();
                          onOpenDay(day.date);
                        }}
                      >
                        {shortDate(day.date, day.weekday)}
                      </a>
                      )}
                    </th>
                    {OUTFIT_LAYERS.map(({ key }) => <td key={key}><Garment layer={(day.outfit ?? emptyOutfit())[key]} /></td>)}
                    <td><OutfitEditButton day={day} onClick={onEditOutfit} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}
      <Panel title="よく着た服" sub={`${outfit.days}日分のうち、段・品名ごとの着た日数。${since}`}>
        <div className="dr-table-scroll">
          <table className="asset-table mp-outfit-table">
            <thead><tr><th scope="col">段</th><th scope="col">品名</th><th scope="col">ブランド</th><th scope="col" className="is-num">日数</th><th scope="col">最後に着た日</th></tr></thead>
            <tbody>
              {items.map((item, index) => (
                <tr key={`${item.layer}-${item.item}-${item.brand}`} className={index > 0 && items[index - 1].layer !== item.layer ? "is-new-day" : undefined}>
                  <th scope="row">{LAYER_LABEL[item.layer]}</th>
                  <td>{item.item || <span className="mp-faint">—</span>}</td>
                  <td className="mp-brand-cell">{item.brand}</td>
                  <td className="is-num">{item.days}日</td>
                  <td>{shortDate(item.last)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title="ブランド" sub="上・中・下のどれかで着た日数。大文字・小文字の違いはまとめています">
        {outfit.brands.length ? (
          <div className="dr-table-scroll">
            <table className="asset-table mp-outfit-table">
              <thead><tr><th scope="col">ブランド</th><th scope="col" className="is-num">日数</th><th scope="col">最後に着た日</th></tr></thead>
              <tbody>
                {outfit.brands.map((brand) => (
                  <tr key={brand.brand}>
                    <th scope="row">{brand.brand}</th>
                    <td className="is-num">{brand.days}日</td>
                    <td>{shortDate(brand.last)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="dr-empty">ブランドを書いた服はありません。</p>}
      </Panel>
    </div>
  );
}

/* ───────── 習慣 ───────── */

const percent = (rate: number | null) => (rate === null ? "—" : `${Math.round(rate * 100)}%`);
const DAY_MARK = { done: "○", none: "–", unknown: "" } as const;
const DAY_NAME = { done: "やった", none: "やっていない", unknown: "判定できない(翌日のページが無い)" } as const;

/** 習慣: 期間ごとの回数・実施率・累計、月次は日ごとの ○/–(判定できない日は空欄)、飲酒は「飲酒 N日 / 判定できた M日」 */
function HabitsTab({ model, onEditDrinking }: { model: MorningPageModel; onEditDrinking: (date: string) => void }) {
  const { habitStats: stats } = model;
  if (!stats.hasData) {
    return (
      <div className="dr-stack">
        <section className="asset-panel dr-panel"><p className="dr-empty">{PERIOD_NOUN[model.range]}に習慣の記録はありません。auto-daily-report の morning_pages.py が送ると表示されます。</p></section>
      </div>
    );
  }
  const { drinking } = stats;
  const monthDays = model.calendar.days;
  const drinkLabel = (date: string) => {
    const entry = drinking.days[date];
    return entry ? `${shortDate(date)} ${entry.status === "yes" ? "飲んだ" : "飲んでいない"}${entry.note ? `(${entry.note})` : ""}${entry.manual ? "・手動" : ""}(押すと編集)` : `${shortDate(date)} 判定できない(押すと編集)`;
  };
  return (
    <div className="dr-stack">
      <Panel title="習慣" sub="回数は累計の増え分。実施率は、やった日÷判定できた日(翌日のページが無い日は判定できないので、数えません)">
        <div className="dr-table-scroll">
          <table className="asset-table mp-outfit-table">
            <thead><tr><th scope="col">習慣</th><th scope="col" className="is-num">回数</th><th scope="col" className="is-num">実施率</th><th scope="col" className="is-num">累計</th></tr></thead>
            <tbody>
              {stats.habits.map((habit) => (
                <tr key={habit.key}>
                  <th scope="row">{habit.label}</th>
                  <td className="is-num">{habit.count.toLocaleString("ja-JP")}回</td>
                  <td className="is-num" title={habit.judgedDays ? `${habit.doneDays}日 / 判定できた${habit.judgedDays}日` : undefined}>{percent(habit.rate)}</td>
                  <td className="is-num">{habit.total === null ? "—" : `${habit.total.toLocaleString("ja-JP")}日目`}</td>
                </tr>
              ))}
              <tr className="is-new-day">
                <th scope="row">飲酒</th>
                <td className="is-num" colSpan={3}>{drinking.yes}日 / 判定できた{drinking.judged}日{drinking.judged ? `(${percent(drinking.yes / drinking.judged)})` : ""}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>
      {model.range === "year" && model.anchor ? <YearCalendars years={[model.anchor]} stats={stats} onEditDrinking={onEditDrinking} /> : null}
      {model.range === "all" ? <YearCalendars years={calendarYears(stats)} stats={stats} onEditDrinking={onEditDrinking} /> : null}
      {model.range === "all" ? <DrinkingList stats={stats} onEditDrinking={onEditDrinking} /> : null}
      {model.range === "month" ? (
        <Panel title="日ごと" sub="○ やった、– やっていない、空欄 判定できない。飲酒は ○ が飲んだ日(「手」は手で直した日)。飲酒の日を押すと、飲酒を直せます">
          <div className="dr-table-scroll">
            <table className="asset-table mp-habit-grid">
              <thead>
                <tr><th scope="col">習慣</th>{monthDays.map((day) => <th key={day.date} scope="col" className="is-num">{day.day}</th>)}</tr>
              </thead>
              <tbody>
                {stats.habits.map((habit) => (
                  <tr key={habit.key}>
                    <th scope="row">{habit.label}</th>
                    {monthDays.map((day) => {
                      const state = habit.days[day.date];
                      return <td key={day.date} className={`is-num${state ? ` is-${state}` : ""}`} title={state ? `${shortDate(day.date)} ${DAY_NAME[state]}` : undefined}>{state ? DAY_MARK[state] : ""}</td>;
                    })}
                  </tr>
                ))}
                <tr className="is-new-day">
                  <th scope="row">飲酒</th>
                  {monthDays.map((day) => {
                    const entry = drinking.days[day.date];
                    return (
                      <td key={day.date} className={`is-num${entry ? (entry.status === "yes" ? " is-drink" : " is-none") : ""}`} title={drinkLabel(day.date)}>
                        <button type="button" className="mp-cell-btn" aria-label={drinkLabel(day.date)} onClick={() => onEditDrinking(day.date)}>
                          {entry ? (entry.status === "yes" ? "○" : "–") : "·"}{entry?.manual ? <b className="mp-manual-badge" aria-hidden="true">手</b> : null}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}
    </div>
  );
}

const SERIES: { value: "drinking" | HabitKey; label: string }[] = [
  { value: "drinking", label: "飲酒" },
  { value: "workout", label: "筋トレ" },
  { value: "reading", label: "読書" },
  { value: "electric", label: "電気学習" },
  { value: "english", label: "英語学習" },
  { value: "github_push", label: "GitHub Push" },
  { value: "news", label: "News検索" },
  { value: "morning_page", label: "モーニングページ" },
];

/** 全期間: 記録のある最初の年から今日の年まで */
function calendarYears(stats: HabitStats): string[] {
  const last = Number(stats.coverage.to.slice(0, 4));
  const first = Number((stats.coverage.from ?? stats.coverage.to).slice(0, 4));
  return Array.from({ length: Math.max(1, last - first + 1) }, (_, index) => String(first + index));
}

const STATE_NAME: Record<CellState, string> = { on: "やった", off: "やっていない", unknown: "判定できない" };

/** 年のカレンダー(縦が曜日、横が週)。色は3つ(やった・飲んだ=濃い色、やっていない=薄い灰色、判定できない=枠だけ)。マスを押すと、その月の月次へ。
 *  年次は1年、全期間は年ごとに縦に並べる。表示する記録(飲酒・各習慣)は選べる */
function YearCalendars({ years, stats, onEditDrinking }: { years: string[]; stats: HabitStats; onEditDrinking: (date: string) => void }) {
  const [series, setSeries] = useState<"drinking" | HabitKey>("drinking");
  const isDrinking = series === "drinking";
  const seriesLabel = SERIES.find((entry) => entry.value === series)!.label;
  const onWord = isDrinking ? "飲んだ" : "やった";
  const habit = isDrinking ? null : stats.habits.find((entry) => entry.key === series)!;
  const stateOf = (date: string): CellState | null => (isDrinking ? drinkingState(stats, date) : habitCellState(habit!.days[date]));
  const name = (state: CellState) => (isDrinking ? (state === "on" ? "飲んだ" : state === "off" ? "飲んでいない" : "判定できない") : STATE_NAME[state]);
  return (
    <Panel title="年のカレンダー" sub={isDrinking
      ? "飲酒。濃い色は飲んだ日、薄い灰色は飲んでいない日、枠だけは判定できない日(翌朝のページが無い)、白い点は手で直した日。マスを押すと、その日の飲酒を直せます。月の名前を押すと、その月へ"
      : `${seriesLabel}。濃い色は${onWord}日、薄い灰色は違う日、枠だけは判定できない日(翌朝のページが無い)。マスを押すと、その月へ`}>
      <Chips label="表示する記録" value={series} options={SERIES} onChange={setSeries} />
      {years.map((year) => <YearCalendar key={year} year={year} stateOf={stateOf} describe={(date, state) => `${shortDate(date)} ${name(state)}${isDrinking && stats.drinking.days[date]?.note ? `(${stats.drinking.days[date].note})` : ""}${isDrinking && stats.drinking.days[date]?.manual ? "・手動" : ""}${isDrinking ? "(押すと編集)" : ""}`} drinking={isDrinking} manualOf={(date) => isDrinking && Boolean(stats.drinking.days[date]?.manual)} onPick={isDrinking ? onEditDrinking : undefined} />)}
    </Panel>
  );
}

function YearCalendar({ year, stateOf, describe, drinking, manualOf, onPick }: { year: string; stateOf: (date: string) => CellState | null; describe: (date: string, state: CellState) => string; drinking: boolean; manualOf: (date: string) => boolean; onPick?: (date: string) => void }) {
  const { columns, monthStarts } = yearCalendarLayout(year);
  const counts = monthlyOnCounts(year, stateOf);
  const total = counts.reduce((sum, entry) => sum + entry.count, 0);
  const max = Math.max(1, ...counts.map((entry) => entry.count));
  const style = { ["--cols" as string]: columns.length };
  return (
    <div className="mp-yc">
      <p className="mp-yc-title"><b>{year}年</b> {total}日</p>
      <div className="mp-yc-main">
        <div className="mp-yc-scroll">
          <div className="mp-yc-months" style={style}>
            {monthStarts.map(({ month, column }) => <Link key={month} href={morningHref("month", month, "summary")} prefetch={false} className="mp-yc-month" style={{ gridColumn: column + 1 }}>{Number(month.slice(5, 7))}月</Link>)}
          </div>
          <div className="mp-yc-body">
            <div className="mp-yc-weekdays" aria-hidden="true">{["月", "", "水", "", "金", "", "日"].map((label, index) => <span key={index}>{label}</span>)}</div>
            <div className={`mp-yc-grid${drinking ? "" : " is-habit"}`} style={style} role="group" aria-label={`${year}年のカレンダー`}>
              {columns.flatMap((week, column) => week.map((date, row) => {
                const state = date ? stateOf(date) : null;
                if (!date) return <span key={`${column}-${row}`} className="mp-yc-cell is-void" aria-hidden="true" />;
                if (!state) return <span key={date} className="mp-yc-cell is-out" aria-hidden="true" />;
                const text = describe(date, state);
                const className = `mp-yc-cell is-${state}${manualOf(date) ? " is-manual" : ""}`;
                // 飲酒は、マスを押すと編集画面(月へは月の名前から)。ほかの習慣は、マスを押すとその月へ
                if (onPick) return <button key={date} type="button" className={className} title={text} aria-label={text} onClick={() => onPick(date)} />;
                return <Link key={date} href={morningHref("month", date.slice(0, 7), "summary")} prefetch={false} className={className} title={text} aria-label={text} />;
              }))}
            </div>
          </div>
        </div>
        <ol className="mp-yc-bars" aria-label="月ごとの日数">
          {counts.map((entry) => (
            <li key={entry.month}>
              <span>{Number(entry.month.slice(5, 7))}月</span>
              <i style={{ width: `${(entry.count / max) * 100}%` }} className={entry.count ? undefined : "is-zero"} />
              <b>{entry.count}</b>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** 全期間: 飲酒日の一覧(新しい日が上)。日付を押すと、その日の内容を開く */
function DrinkingList({ stats, onEditDrinking }: { stats: HabitStats; onEditDrinking: (date: string) => void }) {
  const rows = Object.entries(stats.drinking.days).filter(([, day]) => day.status === "yes").sort(([a], [b]) => (a < b ? 1 : -1));
  return (
    <Panel title="飲酒日の一覧" sub={`${rows.length}日。新しい日から。日付を押すと、その日の内容を開きます。「編集」を押すと、飲酒を直せます`}>
      {rows.length ? (
        <div className="dr-table-scroll">
          <table className="asset-table mp-outfit-table">
            <thead><tr><th scope="col">日付</th><th scope="col">曜日</th><th scope="col">メモ</th><th scope="col">判定</th><th scope="col"><span className="mp-sr">操作</span></th></tr></thead>
            <tbody>
              {rows.map(([date, day]) => (
                <tr key={date}>
                  <th scope="row"><Link href={morningHref("month", date.slice(0, 7), "content", dayId(date))} prefetch={false}>{`${date.slice(0, 4)}/${shortDate(date)}`}</Link></th>
                  <td>{weekdayLabel(date)}</td>
                  <td className="mp-wrap">{day.note || <span className="mp-faint">—</span>}</td>
                  <td>{day.manual ? <><b className="mp-manual-badge">手</b> 手動</> : `ページ ${shortDate(day.page)}`}</td>
                  <td><button type="button" className="mp-edit-link" aria-label={`${shortDate(date)}の飲酒を編集`} onClick={() => onEditDrinking(date)}>編集</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="dr-empty">飲酒日はありません。</p>}
    </Panel>
  );
}

/* ───────── 飲酒の編集画面 ───────── */

type Manual = { status: "yes" | "no"; note: string };

/** 1日の飲酒を手で直す小さな画面。現在の判定(自動/手動)と自動判定の根拠を見せ、「飲んだ」「飲んでいない」で手動の値を保存、
 *  「自動判定に戻す」で手動の値を消す。自動の判定(auto-daily-report が送る値)は書き換えない。保存・取り消しが済んだら onSaved で画面の集計を更新する */
function DrinkingDialog({ date, day, onClose, onSaved }: { date: string; day: DrinkingDay | null; onClose: () => void; onSaved: (date: string, manual: Manual | null) => void }) {
  const [note, setNote] = useState(day?.manual ? day.note : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const url = `/api/morning-pages/drinking/${date}`;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  async function send(init: RequestInit, next: Manual | null) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, init);
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        setError(body?.error ?? "保存できませんでした。時間をおいてもう一度試してください。");
        return;
      }
      onSaved(date, next);
      onClose();
    } catch {
      setError("保存できませんでした。通信を確かめてください。");
    } finally {
      setBusy(false);
    }
  }
  const save = (status: "yes" | "no") => { const value = { status, note: note.trim() }; return send({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(value) }, value); };

  const word = (value: { status: "yes" | "no" }) => (value.status === "yes" ? "飲んだ" : "飲んでいない");
  const auto = day?.auto ?? null;
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div className="editor mp-drink-dialog" role="dialog" aria-modal="true" aria-labelledby="mp-drink-title">
        <div className="editor-heading">
          <h2 id="mp-drink-title">{date.slice(0, 4)}/{shortDate(date)}({weekdayLabel(date)})の飲酒</h2>
          <button type="button" className="close-button" aria-label="閉じる" disabled={busy} onClick={onClose}>×</button>
        </div>
        <dl className="mp-drink-facts">
          <dt>現在の判定</dt>
          <dd>{day ? <><b>{word(day)}</b>{day.manual ? <> <b className="mp-manual-badge">手</b> 手動</> : "(自動)"}{day.manual && day.note ? <span className="mp-faint">・メモ: {day.note}</span> : null}</> : "判定できない(自動の判定がありません)"}</dd>
          <dt>自動判定</dt>
          <dd>{auto ? <>{word(auto)}{auto.note ? <span className="mp-faint">・根拠: {auto.note}</span> : null}<span className="mp-faint">・判定に使ったページ {shortDate(day?.page ?? date)}</span></> : "なし(翌朝のページが無い・判定できなかった日)"}</dd>
        </dl>
        <label className="mp-drink-note">メモ(手で直した理由など。400字まで)
          <textarea value={note} maxLength={400} rows={3} disabled={busy} onChange={(event) => setNote(event.target.value)} />
        </label>
        {error ? <p className="notice" role="alert">{error}</p> : null}
        <div className="mp-drink-actions">
          <button type="button" className="mp-drink-yes" disabled={busy} onClick={() => save("yes")}>飲んだ</button>
          <button type="button" className="mp-drink-no" disabled={busy} onClick={() => save("no")}>飲んでいない</button>
          <button type="button" className="cancel-button" disabled={busy || !day?.manual} title={day?.manual ? undefined : "手で直した値がある日だけ戻せます"} onClick={() => send({ method: "DELETE" }, null)}>自動判定に戻す</button>
        </div>
        <p className="mp-faint">手で直した値は、自動判定とは別に保存します。auto-daily-report から送り直しても消えません。</p>
      </div>
    </div>
  );
}
