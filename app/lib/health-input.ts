/** iPhone のショートカットから届くヘルスケアのデータ(POST /api/health/daily、docs/health-shortcut.md)を読み、
 *  保存する形にする。D1 も cloudflare:workers も使わない(テストと画面から読める)。
 *
 *  ショートカットは値を文字列で送ってくることがある("8,123"・"6.1 km"・空文字)。数として読めない値と空は「届いていない」とし、
 *  保存済みの値を消さない。睡眠は、ヘルスケアの記録(区間と段階)をそのまま受け取り、ここで1晩の形にまとめる。 */

import { todoDate } from "./todo-date";

/** 1日1つの数値で持つ項目。key は D1 の health_daily.metric */
export const HEALTH_METRICS = [
  { key: "steps", field: "steps", label: "歩数", unit: "歩", digits: 0, min: 0, max: 200000, kind: "sum" },
  { key: "distance_km", field: "distanceKm", label: "距離", unit: "km", digits: 1, min: 0, max: 300, kind: "sum" },
  { key: "active_kcal", field: "activeKcal", label: "消費カロリー(活動)", unit: "kcal", digits: 0, min: 0, max: 20000, kind: "sum" },
  { key: "resting_hr", field: "restingHr", label: "安静時心拍", unit: "bpm", digits: 0, min: 20, max: 250, kind: "avg" },
  { key: "hrv", field: "hrv", label: "心拍変動(HRV)", unit: "ms", digits: 0, min: 1, max: 500, kind: "avg" },
] as const;

export type HealthMetricKey = (typeof HEALTH_METRICS)[number]["key"];

export type HealthDayInput = {
  day: string;
  metrics: Partial<Record<HealthMetricKey, number>>;
  weightKg: number | null;
  bodyFatPct: number | null;
};

export type SleepStage = "inBed" | "asleep" | "core" | "deep" | "rem" | "awake";

export type SleepSample = { start: string; end: string; startMs: number; endMs: number; stage: SleepStage };

export type SleepNight = {
  /** 起きた日(ローカル時刻の日付) */
  day: string;
  /** 寝ついた時刻・起きた時刻(ISO、ショートカットが送った時差のまま) */
  startAt: string;
  endAt: string;
  asleepMin: number;
  inBedMin: number | null;
  coreMin: number | null;
  deepMin: number | null;
  remMin: number | null;
  awakeMin: number | null;
};

export type HealthPayload = { days: HealthDayInput[]; nights: SleepNight[]; warnings: string[] };

export const MAX_HEALTH_DAYS = 120;
export const MAX_SLEEP_SAMPLES = 4000;
/** 眠りの区間の間がこれ以下なら、同じ1晩とみなす */
const SLEEP_GAP_MS = 90 * 60 * 1000;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isHealthDay(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DAY.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === value;
}

/** "8,123"・"6.1 km"・"18.2%" などから数を読む。読めない・空なら null */
export function readNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const match = /-?\d+(?:\.\d+)?/.exec(value.replace(/[,，\s]/g, ""));
  if (!match) return null;
  const number = Number(match[0]);
  return Number.isFinite(number) ? number : null;
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** 体脂肪率は、ショートカットが割合(0.182)で渡すことがある。1以下なら百分率に直す */
export function readBodyFat(value: unknown): number | null {
  const number = readNumber(value);
  if (number === null) return null;
  const pct = number > 0 && number <= 1 ? number * 100 : number;
  return pct >= 2 && pct <= 70 ? round(pct, 1) : null;
}

export function readWeight(value: unknown): number | null {
  const number = readNumber(value);
  return number !== null && number >= 20 && number <= 300 ? round(number, 1) : null;
}

/** 睡眠の段階の名前(英語・日本語のどちらの表示でも)を読む。分からなければ null */
export function readSleepStage(value: unknown): SleepStage | null {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return null;
  if (/in ?bed|inbed|ベッド|就寝/.test(text)) return "inBed";
  if (/awake|覚醒|起き/.test(text)) return "awake";
  if (/deep|深い/.test(text)) return "deep";
  if (/rem|レム/.test(text)) return "rem";
  if (/core|コア|浅い/.test(text)) return "core";
  if (/asleep|unspecified|睡眠/.test(text)) return "asleep";
  return null;
}

const OFFSET = /([+-])(\d{2}):?(\d{2})$/;

/** ISO の時刻を、時差つきのローカル表記にそろえる。時差の無い(Z の)時刻は Asia/Bangkok にする。読めなければ null */
export function normalizeLocalTime(value: unknown): { iso: string; ms: number } | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return null;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return null;
  if (OFFSET.test(text) && !/Z$/i.test(text)) {
    const offset = OFFSET.exec(text)!;
    return { iso: `${text.slice(0, 16)}${offset[1]}${offset[2]}:${offset[3]}`, ms };
  }
  // Asia/Bangkok は夏時間が無く、常に +07:00
  const local = new Date(ms + 7 * 60 * 60 * 1000).toISOString().slice(0, 16);
  return { iso: `${local}+07:00`, ms };
}

/** 区間の和(重なりは1回だけ数える)を分で */
export function unionMinutes(intervals: Array<[number, number]>): number {
  const sorted = intervals.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let current: [number, number] | null = null;
  for (const [start, end] of sorted) {
    if (current && start <= current[1]) current[1] = Math.max(current[1], end);
    else {
      if (current) total += current[1] - current[0];
      current = [start, end];
    }
  }
  if (current) total += current[1] - current[0];
  return Math.round(total / 60000);
}

const ASLEEP: SleepStage[] = ["asleep", "core", "deep", "rem"];

/** 睡眠の記録を、起きた日ごとの1晩にまとめる。眠りの区間を間が90分以内でつなぎ、起きた日ごとにいちばん長いまとまりを、その日の睡眠とする。
 *  段階ごとの分は、そのまとまりの中の区間の和(Apple Watch と iPhone の記録が重なっても二重に数えない)。 */
export function buildSleepNights(samples: SleepSample[]): SleepNight[] {
  const asleep = samples.filter((sample) => ASLEEP.includes(sample.stage)).sort((a, b) => a.startMs - b.startMs);
  const clusters: SleepSample[][] = [];
  for (const sample of asleep) {
    const last = clusters[clusters.length - 1];
    const lastEnd = last ? Math.max(...last.map((entry) => entry.endMs)) : -Infinity;
    if (last && sample.startMs - lastEnd <= SLEEP_GAP_MS) last.push(sample);
    else clusters.push([sample]);
  }
  const byDay = new Map<string, { cluster: SleepSample[]; startMs: number; endMs: number; minutes: number }>();
  for (const cluster of clusters) {
    const startMs = Math.min(...cluster.map((entry) => entry.startMs));
    const endSample = cluster.reduce((latest, entry) => (entry.endMs > latest.endMs ? entry : latest));
    const minutes = unionMinutes(cluster.map((entry) => [entry.startMs, entry.endMs]));
    const day = endSample.end.slice(0, 10);
    const current = byDay.get(day);
    if (!current || minutes > current.minutes) byDay.set(day, { cluster, startMs, endMs: endSample.endMs, minutes });
  }
  const nights: SleepNight[] = [];
  for (const [day, { cluster, startMs, endMs, minutes }] of byDay) {
    const startSample = cluster.find((entry) => entry.startMs === startMs)!;
    const endSample = cluster.find((entry) => entry.endMs === endMs)!;
    const stageMinutes = (stage: SleepStage) => {
      const parts = cluster.filter((entry) => entry.stage === stage);
      return parts.length ? unionMinutes(parts.map((entry) => [entry.startMs, entry.endMs])) : null;
    };
    const within = (stage: SleepStage) => {
      const parts = samples.filter((entry) => entry.stage === stage && entry.endMs > startMs && entry.startMs < endMs);
      return parts.length ? parts.map((entry): [number, number] => [entry.startMs, entry.endMs]) : null;
    };
    const awake = within("awake");
    const awakeClipped = awake?.map(([start, end]): [number, number] => [Math.max(start, startMs), Math.min(end, endMs)]);
    const inBed = samples.filter((entry) => entry.stage === "inBed" && entry.endMs > startMs && entry.startMs < endMs);
    nights.push({
      day,
      startAt: startSample.start,
      endAt: endSample.end,
      asleepMin: minutes,
      inBedMin: inBed.length ? unionMinutes(inBed.map((entry) => [entry.startMs, entry.endMs])) : null,
      coreMin: stageMinutes("core"),
      deepMin: stageMinutes("deep"),
      remMin: stageMinutes("rem"),
      awakeMin: awakeClipped ? unionMinutes(awakeClipped) : null,
    });
  }
  return nights.sort((a, b) => a.day.localeCompare(b.day));
}

type RawBody = { days?: unknown; series?: unknown; lines?: unknown; sleep?: unknown; sleepLines?: unknown; sleepFrom?: unknown };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** ショートカットが日付を文字にしたもの("2026/12/04 7:29"・"2026-12-4"・"2026年12月4日"・"Dec 4, 2026 at 7:29 AM")から、日(YYYY-MM-DD)を読む。読めなければ null */
export function readDayText(value: string): string | null {
  const numeric = /(\d{4})\s*[/.\-年]\s*(\d{1,2})\s*[/.\-月]\s*(\d{1,2})/.exec(value);
  let year: number, month: number, day: number;
  if (numeric) {
    [year, month, day] = [Number(numeric[1]), Number(numeric[2]), Number(numeric[3])];
  } else {
    const english = /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(value);
    const at = english ? MONTHS.indexOf(english[1].toLowerCase()) : -1;
    if (!english || at < 0) return null;
    [year, month, day] = [Number(english[3]), at + 1, Number(english[2])];
  }
  const text = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isHealthDay(text) ? text : null;
}

/** ショートカットが日時を文字にしたもの("Dec 4, 2026 at 7:29"・"2026/12/04 23:40"・"Dec 4, 2026 at 11:40 PM"・ISO)を、バンコク時間(+07:00)の ISO にする。読めなければ null */
export function readClockText(value: string): string | null {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return text;
  const day = readDayText(text);
  const time = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?/.exec(text.replace(/^.*?\d{4}/, ""));
  if (!day || !time) return null;
  let hour = Number(time[1]);
  const meridiem = time[3]?.toLowerCase();
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  if (hour > 23 || Number(time[2]) > 59) return null;
  return `${day}T${String(hour).padStart(2, "0")}:${time[2]}:00+07:00`;
}

/** 「開始|終了|段階」の行(ショートカットの睡眠のループが作る)を、sleep の記録にする */
function sleepFromLines(raw: unknown, warnings: string[]): Array<{ start: string; end: string; stage: string }> | { error: string } {
  if (raw === undefined || raw === null || raw === "") return [];
  const lines = toLines(raw);
  if (!lines) return { error: "sleepLinesは配列(または改行で区切った文字)にしてください。" };
  if (lines.length > MAX_SLEEP_SAMPLES) return { error: `sleepLinesは${MAX_SLEEP_SAMPLES}行までです。` };
  const out: Array<{ start: string; end: string; stage: string }> = [];
  for (const text of lines) {
    if (!text) continue;
    const parts = text.split("|");
    const start = parts.length === 3 ? readClockText(parts[0]) : null;
    const end = parts.length === 3 ? readClockText(parts[1]) : null;
    if (!start || !end) warnings.push(`sleepLinesの読めない行を飛ばしました: ${JSON.stringify(text)}`);
    else out.push({ start, end, stage: parts[2].trim() });
  }
  return out;
}

/** 「項目名|日付|値」の項目名(ヘルスケアの種類の英語名・日本語名・このAPIの項目名)から、項目名(field)を引く */
const TYPE_ALIASES: Record<string, string> = {
  steps: "steps", 歩数: "steps",
  distancekm: "distanceKm", distance: "distanceKm", "walking + running distance": "distanceKm", "walking+running distance": "distanceKm", 距離: "distanceKm", "ウォーキング + ランニングの距離": "distanceKm", "ウォーキング+ランニングの距離": "distanceKm",
  activekcal: "activeKcal", "active energy": "activeKcal", "active energy burned": "activeKcal", "active calories": "activeKcal", アクティブカロリー: "activeKcal", アクティブエネルギー: "activeKcal", 消費カロリー: "activeKcal",
  restinghr: "restingHr", "resting heart rate": "restingHr", 安静時心拍数: "restingHr", 安静時心拍: "restingHr",
  hrv: "hrv", "heart rate variability": "hrv", 心拍変動: "hrv",
  weightkg: "weightKg", weight: "weightKg", "body mass": "weightKg", 体重: "weightKg",
  bodyfatpct: "bodyFatPct", "body fat percentage": "bodyFatPct", "body fat": "bodyFatPct", 体脂肪率: "bodyFatPct",
};

export function readTypeName(value: string): string | null {
  return TYPE_ALIASES[value.trim().toLowerCase().replace(/\s+/g, " ")] ?? null;
}

/** "日付|値"(日付は readDayText が読める形)の1行を (日, 値) にする。読めなければ null */
function readDayValue(text: string): { day: string; value: number } | null {
  const cut = text.lastIndexOf("|");
  if (cut < 0) return null;
  const day = readDayText(text.slice(0, cut));
  const value = readNumber(text.slice(cut + 1));
  return day && value !== null ? { day, value } : null;
}

function toLines(raw: unknown): string[] | null {
  const lines = typeof raw === "string" ? raw.split(/\r?\n/) : raw;
  return Array.isArray(lines) ? lines.map((line) => (typeof line === "string" ? line.trim() : "")) : null;
}

/** ショートカットの「ヘルスケアサンプルを検索」(日ごとにグループ化)→「各項目を繰り返す」→「テキスト」で作る行を、日ごとの行にまとめる。
 *  series: 項目ごとの "日付|値"(例 {"steps": ["2026/12/04 7:29|13439"]})。lines: 全項目まとめた "項目名|日付|値"(例 "Steps|Dec 4, 2026 at 7:29 AM|13439")。
 *  同じ日が複数あれば後の行が勝つ。値が 0 の行は、記録の無い日(「欠けた日を埋める」)なので、届いていない扱いにする(保存済みの値を 0 で消さない)。 */
function seriesRows(series: unknown, lineList: unknown, warnings: string[]): { rows: Map<string, Record<string, unknown>> } | { error: string } {
  const rows = new Map<string, Record<string, unknown>>();
  const put = (field: string, parsed: { day: string; value: number }) => {
    if (parsed.value === 0) return;
    rows.set(parsed.day, { ...rows.get(parsed.day), day: parsed.day, [field]: parsed.value });
  };
  if (series !== undefined && series !== null && series !== "") {
    if (typeof series !== "object" || Array.isArray(series)) return { error: "seriesはオブジェクトにしてください。" };
    for (const [name, raw] of Object.entries(series as Record<string, unknown>)) {
      const field = readTypeName(name);
      if (!field) {
        warnings.push(`seriesの項目名「${name}」は分からないので飛ばしました。`);
        continue;
      }
      const lines = toLines(raw);
      if (!lines) return { error: `series.${name}は配列(または改行で区切った文字)にしてください。` };
      if (lines.length > MAX_HEALTH_DAYS + 1) return { error: `series.${name}は${MAX_HEALTH_DAYS}日分までです。` };
      for (const text of lines) {
        if (!text) continue;
        const parsed = readDayValue(text);
        if (!parsed) warnings.push(`series.${name}の読めない行を飛ばしました: ${JSON.stringify(text)}`);
        else put(field, parsed);
      }
    }
  }
  if (lineList !== undefined && lineList !== null && lineList !== "") {
    const lines = toLines(lineList);
    if (!lines) return { error: "linesは配列(または改行で区切った文字)にしてください。" };
    if (lines.length > MAX_HEALTH_DAYS * 8) return { error: `linesは${MAX_HEALTH_DAYS * 8}行までです。` };
    for (const text of lines) {
      if (!text) continue;
      const cut = text.indexOf("|");
      const field = cut < 0 ? null : readTypeName(text.slice(0, cut));
      const parsed = cut < 0 ? null : readDayValue(text.slice(cut + 1));
      if (!field || !parsed) warnings.push(`linesの読めない行を飛ばしました: ${JSON.stringify(text)}`);
      else put(field, parsed);
    }
  }
  return { rows };
}

/** 本文を読む。形が違えば error。1件の読めない値は warnings に書いて、その値だけ捨てる */
export function parseHealthPayload(body: unknown, now = new Date()): { ok: true; payload: HealthPayload } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "本文はJSONのオブジェクトにしてください。" };
  const raw = body as RawBody;
  const warnings: string[] = [];
  const rawDays = raw.days === undefined ? [] : raw.days;
  if (!Array.isArray(rawDays)) return { ok: false, error: "daysは配列にしてください。" };
  if (rawDays.length > MAX_HEALTH_DAYS) return { ok: false, error: `daysは${MAX_HEALTH_DAYS}日分までです。` };
  const fromSeries = seriesRows(raw.series, raw.lines, warnings);
  if ("error" in fromSeries) return { ok: false, error: fromSeries.error };
  // days の行と series の行を、同じ日どうしで1行に合わせる(同じ項目は series が勝つ)
  const mergedDays = new Map<string, Record<string, unknown>>();
  const loose: unknown[] = [];
  for (const entry of rawDays) {
    const row = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    if (typeof row.day === "string" && isHealthDay(row.day)) mergedDays.set(row.day, { ...mergedDays.get(row.day), ...row });
    else loose.push(row);
  }
  for (const [day, row] of fromSeries.rows) mergedDays.set(day, { ...mergedDays.get(day), ...row });
  if (mergedDays.size + loose.length > MAX_HEALTH_DAYS) return { ok: false, error: `日数は${MAX_HEALTH_DAYS}日分までです。` };
  const sleepBody = raw.sleep === undefined || raw.sleep === "" ? [] : raw.sleep;
  if (!Array.isArray(sleepBody)) return { ok: false, error: "sleepは配列にしてください。" };
  const fromLines = sleepFromLines(raw.sleepLines, warnings);
  if ("error" in fromLines) return { ok: false, error: fromLines.error };
  const rawSleep = [...sleepBody, ...fromLines];
  if (rawSleep.length > MAX_SLEEP_SAMPLES) return { ok: false, error: `sleepは${MAX_SLEEP_SAMPLES}件までです。` };
  const latest = shiftDay(todoDate(now), 1);

  const days: HealthDayInput[] = [];
  for (const entry of [...mergedDays.values(), ...loose]) {
    const row = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    if (!isHealthDay(row.day)) {
      warnings.push(`日付の読めない行を飛ばしました: ${JSON.stringify(row.day ?? null)}`);
      continue;
    }
    if (row.day > latest) {
      warnings.push(`${row.day} は先の日付なので飛ばしました。`);
      continue;
    }
    const metrics: HealthDayInput["metrics"] = {};
    for (const metric of HEALTH_METRICS) {
      const value = row[metric.field];
      if (value === undefined || value === null || value === "") continue;
      const number = readNumber(value);
      if (number === null || number < metric.min || number > metric.max) {
        warnings.push(`${row.day} の${metric.label}(${JSON.stringify(value)})は読めないか範囲外なので飛ばしました。`);
        continue;
      }
      metrics[metric.key] = round(number, metric.digits === 0 && metric.kind === "sum" ? 0 : 2);
    }
    const weightKg = row.weightKg === undefined || row.weightKg === "" ? null : readWeight(row.weightKg);
    if (row.weightKg !== undefined && row.weightKg !== "" && weightKg === null) warnings.push(`${row.day} の体重(${JSON.stringify(row.weightKg)})は読めないか範囲外なので飛ばしました。`);
    const bodyFatPct = row.bodyFatPct === undefined || row.bodyFatPct === "" ? null : readBodyFat(row.bodyFatPct);
    if (row.bodyFatPct !== undefined && row.bodyFatPct !== "" && bodyFatPct === null) warnings.push(`${row.day} の体脂肪率(${JSON.stringify(row.bodyFatPct)})は読めないか範囲外なので飛ばしました。`);
    days.push({ day: row.day, metrics, weightKg, bodyFatPct });
  }

  const samples: SleepSample[] = [];
  const unknownStages = new Set<string>();
  for (const entry of rawSleep) {
    const row = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const start = normalizeLocalTime(row.start);
    const end = normalizeLocalTime(row.end);
    const stage = readSleepStage(row.stage);
    if (!stage) {
      unknownStages.add(String(row.stage ?? ""));
      continue;
    }
    // 長さ0の記録はヘルスケアにときどきある。数える分が無いので、黙って飛ばす
    if (start && end && end.ms === start.ms) continue;
    if (!start || !end || end.ms < start.ms || end.ms - start.ms > 24 * 60 * 60 * 1000) {
      warnings.push(`睡眠の時刻の読めない記録を飛ばしました: ${JSON.stringify(row.start ?? null)}〜${JSON.stringify(row.end ?? null)}`);
      continue;
    }
    samples.push({ start: start.iso, end: end.iso, startMs: start.ms, endMs: end.ms, stage });
  }
  if (unknownStages.size) warnings.push(`睡眠の段階の名前が分からない記録を飛ばしました: ${[...unknownStages].map((name) => JSON.stringify(name)).join("、")}`);

  // 送った範囲の最初の晩は、寝ついた時刻が範囲の外にあって途中から始まっていることがある。sleepFrom(無ければ days の最初の日)より前に起きた晩は保存しない
  const sleepFrom = isHealthDay(raw.sleepFrom) ? raw.sleepFrom : days.length ? days.map((entry) => entry.day).sort()[0] : null;
  const nights = buildSleepNights(samples).filter((night) => night.day <= latest && (!sleepFrom || night.day >= sleepFrom));
  return { ok: true, payload: { days, nights, warnings } };
}

export function shiftDay(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function minutesLabel(minutes: number | null): string {
  if (minutes === null) return "—";
  return `${Math.floor(minutes / 60)}時間${String(minutes % 60).padStart(2, "0")}分`;
}
