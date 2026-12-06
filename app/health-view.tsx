import { HEALTH_METRICS, minutesLabel, type HealthMetricKey } from "./lib/health-input";
import type { HealthDayView, HealthModel } from "./lib/queries/health";

/** ヘルスケアのタブ(/health)。サーバーで描くだけで、クライアントの JS は使わない。期間はリンク(?range=)で替える。
 *  記録の無い日は棒・点を描かず、平均にも入れない。 */

export const HEALTH_RANGES = [
  { value: "week", label: "1週", days: 7 },
  { value: "month", label: "1か月", days: 30 },
  { value: "quarter", label: "3か月", days: 91 },
] as const;
export type HealthRange = (typeof HEALTH_RANGES)[number]["value"];

const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const hm = (iso: string) => iso.slice(11, 16);
const W = 420;
const H = 200;
const PAD = { left: 44, right: 8, top: 12, bottom: 26 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

const meta = (key: HealthMetricKey) => HEALTH_METRICS.find((metric) => metric.key === key)!;
const fmt = (value: number, digits: number) => value.toLocaleString("ja-JP", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const average = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

export type Point = { day: string; value: number | null };

function tickLabel(value: number, digits: number) {
  return value >= 1000 ? `${fmt(value / 1000, value >= 10000 ? 0 : 1)}k` : fmt(value, digits);
}

function BarChart({ points, digits, unit, label, format, tick }: { points: Point[]; digits: number; unit: string; label: string; format?: (value: number) => string; tick?: (value: number) => string }) {
  const show = format ?? ((value: number) => `${fmt(value, digits)}${unit}`);
  const top = Math.max(1, ...points.map((point) => point.value ?? 0)) * 1.1;
  const slotW = PLOT_W / Math.max(1, points.length);
  const barW = Math.max(2, Math.min(22, slotW * 0.7));
  const y = (value: number) => PAD.top + PLOT_H - (value / top) * PLOT_H;
  const labelEvery = Math.ceil(points.length / 8);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}の推移`}>
      {[0, 0.5, 1].map((share) => (
        <g key={share}>
          <line className="ms-grid" x1={PAD.left} x2={W - PAD.right} y1={y(top * share)} y2={y(top * share)} />
          <text className="ms-tick" x={PAD.left - 6} y={y(top * share)} textAnchor="end" dominantBaseline="middle">{tick ? tick(top * share) : tickLabel(top * share, digits)}</text>
        </g>
      ))}
      {points.map((point, index) => (
        <g key={point.day}>
          {point.value !== null ? (
            <rect className="ms-bar" x={PAD.left + index * slotW + (slotW - barW) / 2} y={y(point.value)} width={barW} height={Math.max(1, PAD.top + PLOT_H - y(point.value))} rx={2}>
              <title>{`${md(point.day)} ${show(point.value)}`}</title>
            </rect>
          ) : null}
          {index % labelEvery === 0 ? <text className="ms-tick" x={PAD.left + index * slotW + slotW / 2} y={H - 8} textAnchor="middle">{md(point.day)}</text> : null}
        </g>
      ))}
    </svg>
  );
}

function LineChart({ points, digits, unit, label }: { points: Point[]; digits: number; unit: string; label: string }) {
  const known = points.filter((point): point is { day: string; value: number } => point.value !== null);
  const values = known.map((point) => point.value);
  const spread = Math.max(...values) - Math.min(...values);
  const margin = Math.max(spread * 0.15, digits ? 0.5 : 2);
  const lo = Math.min(...values) - margin;
  const hi = Math.max(...values) + margin;
  const index = new Map(points.map((point, at) => [point.day, at]));
  const x = (day: string) => PAD.left + ((index.get(day) ?? 0) / Math.max(1, points.length - 1)) * PLOT_W;
  const y = (value: number) => PAD.top + PLOT_H - ((value - lo) / Math.max(0.0001, hi - lo)) * PLOT_H;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}の推移`}>
      {[lo, (lo + hi) / 2, hi].map((tick) => (
        <g key={tick}>
          <line className="ms-grid" x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} />
          <text className="ms-tick" x={PAD.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">{fmt(tick, digits)}</text>
        </g>
      ))}
      {known.length > 1 ? <polyline className="ms-line" points={known.map((point) => `${x(point.day)},${y(point.value)}`).join(" ")} /> : null}
      {known.map((point) => (
        <circle key={point.day} className="ms-dot" cx={x(point.day)} cy={y(point.value)} r={3}>
          <title>{`${md(point.day)} ${fmt(point.value, digits)}${unit}`}</title>
        </circle>
      ))}
      <text className="ms-tick" x={PAD.left} y={H - 8}>{md(points[0].day)}</text>
      <text className="ms-tick" x={W - PAD.right} y={H - 8} textAnchor="end">{md(points[points.length - 1].day)}</text>
    </svg>
  );
}

export function ChartPanel({ title, note, points, digits, unit, kind, format, tick }: { title: string; note: string; points: Point[]; digits: number; unit: string; kind: "bar" | "line"; format?: (value: number) => string; tick?: (value: number) => string }) {
  const known = points.flatMap((point) => (point.value === null ? [] : [point.value]));
  const avg = average(known);
  const show = format ?? ((value: number) => `${fmt(value, digits)}${unit}`);
  return (
    <section className="asset-panel dr-panel hl-chart">
      <div className="panel-heading">
        <div><h2>{title}</h2><span>{note}</span></div>
        {avg !== null ? <strong className="hl-avg">平均 {show(avg)}</strong> : null}
      </div>
      <div className="dr-panel-body ms-chart">
        {known.length ? (kind === "bar" ? <BarChart points={points} digits={digits} unit={unit} label={title} format={format} tick={tick} /> : <LineChart points={points} digits={digits} unit={unit} label={title} />) : <p className="dr-note">この期間の記録がありません。</p>}
      </div>
    </section>
  );
}

function latestOf<T>(days: HealthDayView[], pick: (day: HealthDayView) => T | null): { day: string; value: T } | null {
  for (let at = days.length - 1; at >= 0; at -= 1) {
    const value = pick(days[at]);
    if (value !== null && value !== undefined) return { day: days[at].day, value };
  }
  return null;
}

function Latest({ days }: { days: HealthDayView[] }) {
  const sleep = latestOf(days, (day) => day.sleep);
  const cards: { label: string; value: string; sub: string }[] = [];
  for (const key of ["steps", "active_kcal", "resting_hr", "hrv"] as const) {
    const info = meta(key);
    const latest = latestOf(days, (day) => day.metrics[key] ?? null);
    cards.push({ label: info.label, value: latest ? `${fmt(latest.value, info.digits)}${info.unit}` : "—", sub: latest ? md(latest.day) : "記録なし" });
  }
  const weight = latestOf(days, (day) => day.weightKg);
  const fat = weight ? days.find((day) => day.day === weight.day)?.bodyFatPct ?? null : null;
  return (
    <section className="hl-latest" aria-label="最新の値">
      <div className="ms-stat hl-sleep">
        <span>睡眠</span>
        <strong>{sleep ? minutesLabel(sleep.value.asleepMin) : "—"}</strong>
        <small>{sleep ? `${md(sleep.day)} ${hm(sleep.value.startAt)}〜${hm(sleep.value.endAt)}` : "記録なし"}</small>
      </div>
      {cards.map((card) => (
        <div key={card.label} className="ms-stat"><span>{card.label}</span><strong>{card.value}</strong><small>{card.sub}</small></div>
      ))}
      <div className="ms-stat">
        <span>体重</span>
        <strong>{weight ? `${fmt(weight.value, 1)}kg` : "—"}</strong>
        <small>{weight ? `${md(weight.day)}${fat !== null ? ` 体脂肪 ${fmt(fat, 1)}%` : ""}` : "記録なし"}</small>
      </div>
    </section>
  );
}

function SleepTable({ days }: { days: HealthDayView[] }) {
  const nights = days.filter((day) => day.sleep).slice(-7).reverse();
  if (!nights.length) return null;
  const stage = (minutes: number | null) => (minutes === null ? "—" : minutesLabel(minutes));
  return (
    <section className="asset-panel dr-panel">
      <div className="panel-heading"><div><h2>最近の睡眠</h2><span>起きた日ごと。段階は Apple Watch の記録がある日だけ</span></div></div>
      <div className="table-scroll hl-table-scroll">
        <table className="asset-table hl-table">
          <thead><tr><th>起きた日</th><th>寝た〜起きた</th><th>睡眠</th><th>深い</th><th>コア</th><th>レム</th><th>覚醒</th></tr></thead>
          <tbody>
            {nights.map(({ day, sleep }) => (
              <tr key={day}>
                <td>{md(day)}</td>
                <td>{hm(sleep!.startAt)}〜{hm(sleep!.endAt)}</td>
                <td><strong>{minutesLabel(sleep!.asleepMin)}</strong></td>
                <td>{stage(sleep!.deepMin)}</td>
                <td>{stage(sleep!.coreMin)}</td>
                <td>{stage(sleep!.remMin)}</td>
                <td>{stage(sleep!.awakeMin)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function HealthView({ model, range }: { model: HealthModel; range: HealthRange }) {
  const { days } = model;
  const empty = days.every((day) => !day.sleep && day.weightKg === null && !Object.keys(day.metrics).length);
  const series = (pick: (day: HealthDayView) => number | null | undefined): Point[] => days.map((day) => ({ day: day.day, value: pick(day) ?? null }));
  const metricPanel = (key: HealthMetricKey, kind: "bar" | "line", note: string) => {
    const info = meta(key);
    return <ChartPanel key={key} title={info.label} note={note} points={series((day) => day.metrics[key])} digits={info.digits} unit={info.unit} kind={kind} />;
  };
  return (
    <div className="dr-stack">
      <div className="page-toolbar dr-toolbar">
        <nav className="mb-segment hl-range" aria-label="期間">
          {HEALTH_RANGES.map((entry) => (
            <a key={entry.value} href={entry.value === "month" ? "/health" : `/health?range=${entry.value}`} className={entry.value === range ? "is-current" : undefined} aria-current={entry.value === range ? "page" : undefined}>{entry.label}</a>
          ))}
        </nav>
        <p className="hl-received">{md(model.from)}〜{md(model.to)}{model.lastReceivedAt ? ` ・ 最後に届いた ${new Date(model.lastReceivedAt).toLocaleString("ja-JP", { timeZone: "Asia/Bangkok", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}</p>
      </div>
      {empty ? (
        <section className="asset-panel dr-panel">
          <p className="dr-empty">この期間のヘルスケアの記録がありません。iPhone のショートカットから1日1回送ると、ここに出ます(設定の手順は docs/health-shortcut.md)。</p>
        </section>
      ) : (
        <>
          <Latest days={days} />
          <div className="hl-grid">
            <ChartPanel title="睡眠" note="起きた日ごとの、眠っていた時間" points={series((day) => (day.sleep ? day.sleep.asleepMin / 60 : null))} digits={1} unit="時間" kind="bar" format={(hours) => minutesLabel(Math.round(hours * 60))} tick={(hours) => `${fmt(hours, hours > 0 && hours < 10 ? 1 : 0)}h`} />
            {metricPanel("steps", "bar", "1日の合計")}
            {metricPanel("active_kcal", "bar", "1日の合計(安静時の分は含まない)")}
            {metricPanel("distance_km", "bar", "歩いた・走った距離の合計")}
            {metricPanel("resting_hr", "line", "1日の値")}
            {metricPanel("hrv", "line", "1日の平均")}
            <ChartPanel title="体重" note="ヘルスケアの値(食事の体重と共通)" points={series((day) => day.weightKg)} digits={1} unit="kg" kind="line" />
            <ChartPanel title="体脂肪率" note="ヘルスケアの値" points={series((day) => day.bodyFatPct)} digits={1} unit="%" kind="line" />
          </div>
          <SleepTable days={days} />
        </>
      )}
    </div>
  );
}
