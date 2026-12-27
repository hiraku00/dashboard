"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PortalHeader } from "./portal-nav";
import { pickTakenAt, readExif, type TakenAtSource } from "./lib/exif";
import { resizeToJpeg } from "./lib/image-resize";
import { EMPTY_DETAIL, ITEM_SOURCE_LABEL, MAX_PHOTOS, MEAL_TYPES, MEAL_TYPE_LABEL, defaultMealType, defaultPlaceKind, type MealType, type PlaceKind, type QuestionAnswer } from "./lib/meal-input";
import { STATUS_LABEL, countsInTotals, extraCoverage, itemNutrients, itemTotals, totalsByType, type MealItemView, type MealView, type MealsModel, type RecentPlace } from "./lib/meal-model";
import { mealLocal, mealLocalToIso, mealZoneLabel, timeLabel } from "./lib/meal-time";
import { shiftDay } from "./lib/day";
import { NUTRIENTS, NUTRIENT_GROUP_LABEL, formatNutrient, type NutrientGroup, type Nutrients } from "./lib/meal-nutrients";
import { MEAL_SHARE, dailyTargets, mealShareTargets } from "./lib/meal-targets";
import { weekdayLabel } from "./lib/daily-report-summary";
import { Chips, FoodPicker, MoreDetails, Panel, PlaceFields, TAKEN_AT_NOTE, errorOf, whenSummary, type FoodHit, type PlaceValue } from "./meals-parts";
import { NutrientRadar } from "./meals-radar";
import { MenuManager, MenuRecorder } from "./meals-menu";
import { NutrientBars, ScopeSegment, type Scope } from "./meals-bars";
import { PickRecorder } from "./meals-pick";
import { StatsTab } from "./meals-stats";
import { TargetSheet } from "./meals-targets";
import { useArrowKeys } from "./lib/use-arrow-keys";

/** /meals のワークスペース(docs/meal-log-design.md)。タブは「記録」(写真を足す・確認が要る食事)と「日別」(その日の食事と合計)。
 *  写真はここで縮小して JPEG にして送り(Worker は画像を扱わない)、解析は Mac が後から進める。解析待ち・解析中がある間は、画面を読み直し続ける。
 *  食べた時刻は、写真の撮影時刻(EXIF)→ファイルの日時→いま、の順に入れる。外食はお店の名前と地図リンク(Google マップの共有リンクを貼る)を残せる。 */

type Tab = "log" | "day" | "stats" | "menu";
const TABS: [Tab, string][] = [["log", "記録"], ["day", "日別"], ["stats", "推移"], ["menu", "メニュー"]];
const POLL_MS = 20_000;
const GROUPS: NutrientGroup[] = ["main", "vitamin", "mineral", "other"];

const mealsHref = (day: string, tab: Tab) => `/meals?date=${day}${tab === "day" || tab === "stats" ? `&tab=${tab}` : ""}`;
const dayLabel = (day: string) => `${day.slice(0, 4)}/${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}(${weekdayLabel(day)})`;
const hourOf = (local: string) => Number(local.slice(11, 13));

export function MealsApp({ model, initialTab }: { model: MealsModel; initialTab: Tab }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(initialTab);
  // 日別の「＋ 夕食を記録」から記録タブを開くとき、食事の種類と日付を引き継ぐ(押すたびに作り直すため key を足す)
  const [preset, setPreset] = useState<{ type: MealType; day: string; key: number } | null>(null);

  // 解析待ち・解析中の食事がある間は、Mac の解析が終わるのを待って読み直す
  const waiting = [...model.meals, ...model.inbox].some((meal) => meal.status === "pending" || meal.status === "analyzing");
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, router]);

  function selectTab(next: Tab) {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === "log") url.searchParams.delete("tab"); else url.searchParams.set("tab", next);
    window.history.replaceState(null, "", url);
  }

  return (
    <main className="portal-shell asset-workspace daily-report-workspace">
      <PortalHeader title="食事" active="/meals" tabsSticky>
        <nav className="asset-tabs" aria-label="食事 メニュー">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" className={tab === id ? "active" : ""} aria-current={tab === id ? "page" : undefined} onClick={() => selectTab(id)}>{label}</button>
          ))}
        </nav>
      </PortalHeader>
      <div hidden={tab !== "log"}>
        <LogTab key={preset?.key ?? 0} model={model} preset={preset} onChanged={() => router.refresh()} onOpenManager={() => selectTab("menu")} />
      </div>
      <div hidden={tab !== "day"}>
        <DayTab model={model} onChanged={() => router.refresh()} onRecord={(type) => { setPreset({ type, day: model.day, key: Date.now() }); selectTab("log"); }} />
      </div>
      <div hidden={tab !== "stats"}>
        {tab === "stats" ? <StatsTab today={model.today} /> : null}
      </div>
      <div hidden={tab !== "menu"}>
        <MenuManager model={model} onChanged={() => router.refresh()} />
      </div>
    </main>
  );
}

/* ───────── 記録タブ ───────── */

type LogMode = "menu" | "pick" | "photo";
const LOG_MODES: { id: LogMode; label: string; hint: string }[] = [
  { id: "menu", label: "マイメニュー", hint: "いつもの食事を選ぶ" },
  { id: "pick", label: "履歴・検索", hint: "前に食べた物から選ぶ" },
  { id: "photo", label: "写真", hint: "撮って、AIが読み取る" },
];
const LOG_MODE_KEY = "meals-log-mode";
/** 前回選んだ方(保存できない環境・サーバー側の描画では null) */
const readLogMode = (): LogMode | null => {
  try {
    const saved = window.localStorage.getItem(LOG_MODE_KEY);
    return saved === "menu" || saved === "pick" || saved === "photo" ? saved : null;
  } catch {
    return null;
  }
};
const subscribeLogMode = (notify: () => void) => {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
};

/** 記録のしかたを、まず2択から選ぶ(マイメニュー か 写真)。選んだ方の入力だけを出す。前回選んだ方を覚える */
export function LogTab({ model, preset, onChanged, onOpenManager }: { model: MealsModel; preset?: { type: MealType; day: string; key: number } | null; onChanged: () => void; onOpenManager: () => void }) {
  const remembered = useSyncExternalStore(subscribeLogMode, readLogMode, () => null);
  const [chosen, setChosen] = useState<LogMode | null>(null);
  const mode: LogMode = preset && chosen === null ? "pick" : chosen ?? remembered ?? (model.menus.length ? "menu" : "photo");
  function choose(next: LogMode) {
    setChosen(next);
    try { window.localStorage.setItem(LOG_MODE_KEY, next); } catch { /* 覚えられなくても、そのまま使える */ }
  }
  return (
    <div className="dr-stack">
      <div className="ml-mode is-three" role="group" aria-label="記録のしかた">
        {LOG_MODES.map((entry) => (
          <button key={entry.id} type="button" className={mode === entry.id ? "is-current" : undefined} aria-pressed={mode === entry.id} onClick={() => choose(entry.id)}>
            <strong>{entry.label}</strong><small>{entry.hint}</small>
          </button>
        ))}
      </div>
      <div hidden={mode !== "menu"}><MenuRecorder model={model} onSaved={onChanged} onOpenManager={onOpenManager} /></div>
      <div hidden={mode !== "pick"}><PickRecorder key={preset?.key ?? 0} model={model} onSaved={onChanged} presetType={preset?.type} presetDay={preset?.day} /></div>
      <div hidden={mode !== "photo"}><AddMealForm model={model} onSaved={onChanged} /></div>
      <Panel title="確認が要る食事" sub={model.inbox.length ? `${model.inbox.length}件` : undefined}>
        {model.inbox.length ? (
          <div className="ml-cards">{model.inbox.map((meal) => <MealCard key={cardKey(meal)} meal={meal} recent={model.recentPlaces} showDay onChanged={onChanged} />)}</div>
        ) : <p className="dr-note">確認が要る食事はありません。写真を足すと、Mac が解析して、ここに出ます。</p>}
      </Panel>
    </div>
  );
}

type Picked = { blob: Blob; previewUrl: string; takenAt: Date; source: TakenAtSource; lat: number | null; lng: number | null };

const EMPTY_PLACE = (kind: PlaceKind): PlaceValue => ({ kind, name: "", url: "", lat: null, lng: null });

function AddMealForm({ model, onSaved }: { model: MealsModel; onSaved: () => void }) {
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [eatenAt, setEatenAt] = useState(() => mealLocal(new Date()));
  const [timeSource, setTimeSource] = useState<TakenAtSource | null>(null);
  const [mealType, setMealType] = useState<MealType>(() => defaultMealType(hourOf(mealLocal(new Date()))));
  const [place, setPlace] = useState<PlaceValue>(() => EMPTY_PLACE(defaultPlaceKind(defaultMealType(hourOf(mealLocal(new Date()))))));
  const [placeKey, setPlaceKey] = useState(0);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // 食事の種類・場所を自分で選んだあとは、時刻からの既定で上書きしない
  const typeTouched = useRef(false);
  const placeTouched = useRef(false);

  function applyTime(at: Date, source: TakenAtSource) {
    const local = mealLocal(at);
    setEatenAt(local);
    setTimeSource(source);
    const type = defaultMealType(hourOf(local));
    if (!typeTouched.current) setMealType(type);
    if (!placeTouched.current) setPlace((current) => ({ ...current, kind: defaultPlaceKind(typeTouched.current ? mealType : type) }));
  }

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setMessage(null);
    const room = MAX_PHOTOS - photos.length;
    if (files.length > room) setMessage({ kind: "error", text: `写真は${MAX_PHOTOS}枚までです。` });
    setReading(true);
    const next: Picked[] = [];
    const now = new Date();
    for (const file of [...files].slice(0, Math.max(0, room))) {
      try {
        const exif = readExif(await file.arrayBuffer());
        const taken = pickTakenAt(exif.takenAt, file.lastModified || null, now);
        const blob = await resizeToJpeg(file);
        next.push({ blob, previewUrl: URL.createObjectURL(blob), takenAt: taken.at, source: taken.source, lat: exif.lat, lng: exif.lng });
      } catch (error) {
        setMessage({ kind: "error", text: error instanceof Error ? error.message : "写真を読み込めませんでした。" });
      }
    }
    setReading(false);
    if (input.current) input.current.value = "";
    if (!next.length) return;
    const all = [...photos, ...next];
    // 食べた時刻は、いちばん早く撮った写真の時刻(撮影時刻があればそれを優先)
    const best = [...all].sort((a, b) => (a.source === "exif" ? 0 : a.source === "file" ? 1 : 2) - (b.source === "exif" ? 0 : b.source === "file" ? 1 : 2) || a.takenAt.getTime() - b.takenAt.getTime())[0];
    applyTime(best.takenAt, best.source);
    const located = all.find((photo) => photo.lat !== null && photo.lng !== null);
    if (located && place.lat === null) setPlace((current) => ({ ...current, lat: located.lat, lng: located.lng }));
    setPhotos(all);
  }

  function removePhoto(index: number) {
    setPhotos((current) => {
      URL.revokeObjectURL(current[index].previewUrl);
      return current.filter((_, at) => at !== index);
    });
  }

  function reset() {
    photos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
    setPhotos([]);
    setNote("");
    typeTouched.current = false;
    placeTouched.current = false;
    const local = mealLocal(new Date());
    const type = defaultMealType(hourOf(local));
    setEatenAt(local);
    setTimeSource(null);
    setMealType(type);
    setPlace(EMPTY_PLACE(defaultPlaceKind(type)));
    setPlaceKey((key) => key + 1);
  }

  async function submit() {
    if (!photos.length || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const form = new FormData();
      form.set("eatenAt", mealLocalToIso(eatenAt));
      form.set("mealType", mealType);
      form.set("placeKind", place.kind);
      form.set("placeName", place.kind === "out" ? place.name : "");
      form.set("placeUrl", place.kind === "out" ? place.url : "");
      form.set("note", note);
      if (place.lat !== null && place.lng !== null) {
        form.set("placeLat", String(place.lat));
        form.set("placeLng", String(place.lng));
      }
      photos.forEach((photo, index) => {
        form.append("photo", photo.blob, `meal-${index + 1}.jpg`);
        form.append("photoTakenAt", photo.source === "exif" ? photo.takenAt.toISOString() : "");
      });
      const response = await fetch("/api/meals", { method: "POST", body: form });
      if (!response.ok) {
        setMessage({ kind: "error", text: await errorOf(response, "保存できませんでした。時間をおいてもう一度試してください。") });
        return;
      }
      reset();
      setMessage({ kind: "ok", text: "記録しました。Mac が解析すると、下の「確認が要る食事」に出ます。" });
      onSaved();
    } catch {
      setMessage({ kind: "error", text: "保存できませんでした。通信を確かめてください。" });
    } finally {
      setBusy(false);
    }
  }

  const photoInput = <input ref={input} type="file" accept="image/*" multiple disabled={busy || reading} onChange={(event) => void pick(event.target.files)} />;
  return (
    <Panel title="写真で記録" sub="写真から料理と量を読み取って、栄養を計算します">
      <div className="ml-form">
        {photos.length ? (
          <div className="ml-photos">
            {photos.map((photo, index) => (
              <div key={photo.previewUrl} className="ml-photo">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo.previewUrl} alt={`写真${index + 1}`} />
                <button type="button" aria-label={`写真${index + 1}を外す`} disabled={busy} onClick={() => removePhoto(index)}>×</button>
              </div>
            ))}
            {photos.length < MAX_PHOTOS ? <label className="ml-add-photo"><span aria-hidden="true">＋</span>足す{photoInput}</label> : null}
          </div>
        ) : (
          <label className="ml-dropzone">
            <span className="ml-dropzone-icon" aria-hidden="true">📷</span>
            <strong>{reading ? "写真を読み込み中…" : "写真を撮る・選ぶ"}</strong>
            <span>真上と斜めの2枚あると正確です(包装の栄養表示も)</span>
            {photoInput}
          </label>
        )}

        <input type="text" className="ml-memo-line" aria-label="メモ" value={note} maxLength={300} placeholder="メモ(任意・解析のヒント): ご飯大盛り、半分残した など" disabled={busy} onChange={(event) => setNote(event.target.value)} />

        <MoreDetails summary={whenSummary(eatenAt, mealType, place)}>
          <section className="ml-section" aria-label="いつ">
            <h3>いつ</h3>
            <div className="ml-when">
              <input type="datetime-local" aria-label={`食べた時刻(${mealZoneLabel(eatenAt)})`} value={eatenAt} disabled={busy}
                onChange={(event) => { setEatenAt(event.target.value); setTimeSource(null); }} />
              <span className="ml-tz">{mealZoneLabel(eatenAt)}</span>
            </div>
            {timeSource ? <p className={`ml-time-note is-${timeSource}`}>{TAKEN_AT_NOTE[timeSource]}</p> : null}
            <Chips label="食事の種類" value={mealType} disabled={busy} options={MEAL_TYPES.map((type) => ({ value: type, label: MEAL_TYPE_LABEL[type] }))}
              onChange={(type) => { typeTouched.current = true; setMealType(type); if (!placeTouched.current) setPlace((current) => ({ ...current, kind: defaultPlaceKind(type) })); }} />
          </section>

          <section className="ml-section" aria-label="どこで">
            <h3>どこで</h3>
            <PlaceFields key={placeKey} idPrefix="new" value={place} recent={model.recentPlaces} disabled={busy}
              onChange={(next) => { placeTouched.current = true; setPlace(next); }} />
          </section>

          <section className="ml-section" aria-label="メモの書き方">
            <h3>メモの書き方</h3>
            <MemoExamples note={note} disabled={busy} onChange={setNote} />
            <p className="ml-hint">メモは写真より優先して解析に使います。量・食べ残し・材料(鶏、砂糖なし)・写っていない飲み物を書くと正確になります。</p>
          </section>
        </MoreDetails>

        {message ? <p className={message.kind === "error" ? "notice ml-notice is-error" : "notice ml-notice"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
        <button type="button" className="add-button ml-submit" disabled={!photos.length || busy || reading} onClick={() => void submit()}>
          {busy ? "保存中…" : photos.length ? `記録する(写真${photos.length}枚)` : "写真を足すと記録できます"}
        </button>
      </div>
    </Panel>
  );
}

/* ───────── 日別タブ ───────── */

const SCOPE_LABEL: Record<Scope, string> = { all: "1日", breakfast: "朝食", lunch: "昼食", dinner: "夕食", snack: "間食" };

export function DayTab({ model, onChanged, onRecord }: { model: MealsModel; onChanged: () => void; onRecord: (type: MealType) => void }) {
  const router = useRouter();
  const [scope, setScope] = useState<Scope>("all");
  const [radarOpen, setRadarOpen] = useState(() => readFlag(RADAR_KEY));
  const [editingTarget, setEditingTarget] = useState(false);
  const daily = dailyTargets(model.target, model.day);
  const targets = scope === "all" ? daily : mealShareTargets(daily, scope);
  const totals = totalsByType(model.meals, scope);
  const coverage = extraCoverage(model.meals, scope);
  const counted = model.meals.filter(countsInTotals).length;
  const pending = model.meals.length - counted;
  const toggleRadar = (open: boolean) => { setRadarOpen(open); writeFlag(RADAR_KEY, open); };
  const stepRef = useRef<HTMLDivElement>(null);
  const goDay = (days: number) => () => router.push(mealsHref(shiftDay(model.day, days), "day"));
  useArrowKeys(stepRef, goDay(-1), model.day < model.today ? goDay(1) : undefined);
  return (
    <div className="dr-stack">
      <div className="page-toolbar dr-toolbar">
        <div className="dr-datebox" ref={stepRef}>
          <Link className="dr-step" href={mealsHref(shiftDay(model.day, -1), "day")} prefetch={false} aria-label="前の日">‹</Link>
          <label className="ml-date">
            <span className="sr-only">日付</span>
            <input type="date" value={model.day} max={model.today} onChange={(event) => { if (event.target.value) router.push(mealsHref(event.target.value, "day")); }} />
          </label>
          {model.day < model.today ? (
            <Link className="dr-step" href={mealsHref(shiftDay(model.day, 1), "day")} prefetch={false} aria-label="次の日">›</Link>
          ) : <span className="dr-step is-disabled" aria-label="次の日はありません">›</span>}
          <span className="mp-period-label">({weekdayLabel(model.day)})</span>
        </div>
        {model.day !== model.today ? <Link className="dr-current" href={mealsHref(model.today, "day")} prefetch={false}>今日へ</Link> : null}
      </div>
      {editingTarget ? <TargetSheet row={model.target} day={model.day} today={model.today} onSaved={onChanged} onClose={() => setEditingTarget(false)} /> : null}
      <Panel title="栄養サマリー" sub={model.meals.length ? `${counted}食${pending ? `(解析前 ${pending}食は含まない)` : ""}` : undefined}>
        <div className="md-summary-bar">
          <ScopeSegment value={scope} onChange={setScope} />
          <button type="button" className="ml-toggle" onClick={() => setEditingTarget((value) => !value)}>{model.target ? "目標を変える" : "目標を設定する"}</button>
        </div>
        {!model.target ? <p className="ml-hint">目標をまだ設定していないので、仮の目安(2,200kcal など)を使っています。</p> : null}
        {scope !== "all" ? <p className="ml-hint">{SCOPE_LABEL[scope]}の目安は、1日の目安の{Math.round(MEAL_SHARE[scope] * 100)}%です。</p> : null}
        {model.meals.length ? (
          <>
            <NutrientBars totals={totals} targets={targets} coverage={coverage} />
            <details className="ml-details md-radar" open={radarOpen} onToggle={(event) => toggleRadar(event.currentTarget.open)}>
              <summary>グラフで見る(五角形)</summary>
              <NutrientRadar totals={totals} targets={targets} scopeLabel={scope === "all" ? "1日" : SCOPE_LABEL[scope]} />
            </details>
          </>
        ) : <p className="dr-note">この日の食事はまだありません。</p>}
      </Panel>
      <Panel title="食事">
        <div className="md-groups">
          {MEAL_TYPES.map((type) => {
            const meals = model.meals.filter((meal) => meal.mealType === type);
            const kcal = Math.round(totalsByType(meals, "all").kcal);
            const itemCount = meals.reduce((sum, meal) => sum + meal.items.length, 0);
            return (
              <section key={type} className={`md-group is-${type}`} aria-label={`${MEAL_TYPE_LABEL[type]}の食事`}>
                <header>
                  <h3>{MEAL_TYPE_LABEL[type]}</h3>
                  <span>{itemCount ? `${itemCount}品` : ""}</span>
                  <strong>{meals.length ? <>{kcal}<small> kcal</small></> : null}</strong>
                </header>
                {meals.length ? <div className="ml-cards">{meals.map((meal) => <MealCard key={cardKey(meal)} meal={meal} recent={model.recentPlaces} grouped onChanged={onChanged} />)}</div> : null}
                <button type="button" className="md-record" onClick={() => onRecord(type)}>＋ {MEAL_TYPE_LABEL[type]}を記録</button>
              </section>
            );
          })}
        </div>
      </Panel>
      <BodyLine model={model} onChanged={onChanged} />
    </div>
  );
}

const RADAR_KEY = "meals-radar-open";
const readFlag = (key: string): boolean => {
  try { return window.localStorage.getItem(key) === "1"; } catch { return false; }
};
const writeFlag = (key: string, value: boolean) => {
  try { window.localStorage.setItem(key, value ? "1" : "0"); } catch { /* 覚えられなくても、そのまま使える */ }
};

/** 体重(と体脂肪率)の記録。1日1件で、朝に測る前提(その日の行を置き換える) */
function BodyLine({ model, onChanged }: { model: MealsModel; onChanged: () => void }) {
  const log = model.body.today;
  const [weight, setWeight] = useState(log ? String(log.weightKg) : "");
  const [fat, setFat] = useState(log?.bodyFatPct != null ? String(log.bodyFatPct) : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const latest = model.body.latest;
  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/meals/body", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ day: model.day, weightKg: Number(weight), bodyFatPct: fat === "" ? null : Number(fat) }) });
      if (!response.ok) { setMessage({ kind: "error", text: await errorOf(response, "保存できませんでした。") }); return; }
      setMessage({ kind: "ok", text: "記録しました。" });
      onChanged();
    } catch {
      setMessage({ kind: "error", text: "保存できませんでした。通信を確かめてください。" });
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      const response = await fetch(`/api/meals/body?day=${model.day}`, { method: "DELETE" });
      if (response.ok) { setWeight(""); setFat(""); onChanged(); }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="体重" sub={latest && !log ? `直近 ${latest.weightKg}kg(${latest.day.slice(5).replace("-", "/")})` : undefined}>
      <form className="md-body" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label className="ml-field">体重(kg)<input type="number" inputMode="decimal" step="0.1" min={20} max={300} value={weight} disabled={busy} onChange={(event) => setWeight(event.target.value)} placeholder={latest ? String(latest.weightKg) : "例: 68.0"} /></label>
        <label className="ml-field">体脂肪率(%・任意)<input type="number" inputMode="decimal" step="0.1" min={2} max={70} value={fat} disabled={busy} onChange={(event) => setFat(event.target.value)} /></label>
        <button type="submit" className="add-button" disabled={busy || !(Number(weight) > 0)}>{log ? "直す" : "記録する"}</button>
        {log ? <button type="button" className="cancel-button" disabled={busy} onClick={() => void remove()}>消す</button> : null}
      </form>
      {message ? <p className={`notice ml-notice is-${message.kind}`} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
    </Panel>
  );
}

/** 栄養の表。主要7項目は常に、ビタミン・ミネラルは開いて見る */
function TotalsTable({ totals, compact }: { totals: Nutrients; compact?: boolean }) {
  return (
    <div className={compact ? "ml-totals is-compact" : "ml-totals"}>
      {GROUPS.map((group) => {
        const rows = NUTRIENTS.filter((nutrient) => nutrient.group === group);
        const cells = rows.map((nutrient) => (
          <div key={nutrient.key} className={nutrient.key === "kcal" ? "ml-nutrient is-kcal" : "ml-nutrient"}>
            <span>{nutrient.label}</span><strong>{formatNutrient(nutrient.key, totals[nutrient.key])}</strong>
          </div>
        ));
        return group === "main"
          ? <div key={group} className="ml-nutrient-grid">{cells}</div>
          : <details key={group} className="ml-details"><summary>{NUTRIENT_GROUP_LABEL[group]}</summary><div className="ml-nutrient-grid">{cells}</div></details>;
      })}
    </div>
  );
}

/* ───────── 食事のカード ───────── */

/** 品目・場所・時刻が変わる(解析・保存のたび)と、カードの編集中の状態を作り直す */
const cardKey = (meal: MealView) => `${meal.id}-${meal.status}-${meal.eatenAt}-${meal.placeName}-${meal.placeUrl}-${meal.items.map((item) => item.id).join(",")}`;

type EditItem = MealItemView;

/** 店名(リンクがあれば地図へのリンク) */
function PlaceLabel({ meal }: { meal: MealView }) {
  if (meal.placeKind === "home") return <>🏠 家</>;
  const name = meal.placeName || "外食";
  return meal.placeUrl
    ? <a className="ml-place-link" href={meal.placeUrl} target="_blank" rel="noreferrer noopener">🍽 {name}<span aria-hidden="true"> ↗</span><span className="sr-only">(地図を開く)</span></a>
    : <>🍽 {name}</>;
}

export function MealCard({ meal, recent, showDay, grouped, onChanged }: { meal: MealView; recent: RecentPlace[]; showDay?: boolean; grouped?: boolean; onChanged: () => void }) {
  const [items, setItems] = useState<EditItem[]>(meal.items);
  const [eatenAt, setEatenAt] = useState(() => mealLocal(new Date(meal.eatenAt)));
  const [mealType, setMealType] = useState<MealType>(meal.mealType);
  const [place, setPlace] = useState<PlaceValue>({ kind: meal.placeKind, name: meal.placeName, url: meal.placeUrl, lat: null, lng: null });
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState(meal.status === "ready" || meal.status === "failed");
  const [editWhen, setEditWhen] = useState(false);
  const [memo, setMemo] = useState(meal.note);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copying, setCopying] = useState(false);
  const [copyAt, setCopyAt] = useState(() => mealLocal(new Date()));
  const [copyType, setCopyType] = useState<MealType>(() => defaultMealType(hourOf(mealLocal(new Date()))));
  // 開いた(または最後にサーバーと揃えた)ときの更新時刻。保存のとき送り、ほかの画面(アプリ)で直されていたら 409 で止める(§5.5)
  const [base, setBase] = useState(meal.updatedAt);
  const [syncedNote, setSyncedNote] = useState(meal.note);
  // 直していなければ、新しい内容に揃える(描画の途中で揃える React の書き方)。直している途中なら、そのまま(保存すると 409 で知らせる)
  if (meal.updatedAt !== base && !dirty) {
    setItems(meal.items);
    setEatenAt(mealLocal(new Date(meal.eatenAt)));
    setMealType(meal.mealType);
    setPlace({ kind: meal.placeKind, name: meal.placeName, url: meal.placeUrl, lat: null, lng: null });
    // 書きかけのメモは残す
    if (memo === syncedNote) setMemo(meal.note);
    setSyncedNote(meal.note);
    setBase(meal.updatedAt);
  }
  const editable = meal.status === "ready" || meal.status === "failed" || meal.status === "confirmed";
  const totals = itemTotals(items);

  function change(index: number, patch: Partial<EditItem>) {
    setItems((current) => current.map((item, at) => (at === index ? { ...item, ...patch, source: "manual" } : item)));
    setDirty(true);
  }
  function remove(index: number) {
    setItems((current) => current.filter((_, at) => at !== index));
    setDirty(true);
  }
  function add(item: EditItem) {
    setItems((current) => [...current, item]);
    setDirty(true);
  }

  async function request(path: string, init: RequestInit, failure: string): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(path, init);
      if (!response.ok) {
        setError(await errorOf(response, failure));
        return false;
      }
      onChanged();
      return true;
    } catch {
      setError("通信できませんでした。通信を確かめてください。");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const save = async (confirm: boolean) => {
    const ok = await put(confirm);
    // 保存した内容が新しい正本になる(読み直した内容に揃え、次の保存の基準も取り直す)
    if (ok) setDirty(false);
    return ok;
  };
  const put = (confirm: boolean) => request(`/api/meals/${meal.id}`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      confirm,
      eatenAt: mealLocalToIso(eatenAt),
      mealType,
      placeKind: place.kind,
      placeName: place.kind === "out" ? place.name : "",
      placeUrl: place.kind === "out" ? place.url : "",
      items: items.map((item) => ({ name: item.name, nameTh: item.nameTh, grams: item.grams, source: item.source, confidence: item.confidence, portionNote: item.portionNote, per100: item.per100, extraUnknown: !item.hasExtra, ingredients: item.ingredients, detail: item.detail })),
      baseUpdatedAt: base,
    }),
  }, "保存できませんでした。");
  const reanalyze = () => request(`/api/meals/${meal.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "reanalyze" }) }, "解析し直せませんでした。");
  // メモを書き換えて、それを反映して解析し直す(直した品目は解析のやり直しで置き換わる)
  const reanalyzeWithMemo = () => {
    if (dirty && !window.confirm("直した品目は、解析のやり直しで置き換わります。メモを反映して解析し直しますか？")) return;
    void request(`/api/meals/${meal.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "reanalyze", note: memo }) }, "解析し直せませんでした。");
  };
  // 「確かめたいこと」に答えて解析し直す(答えはメモとは別に持つ。ほかに伝えることは、メモの終わりに足す)
  const answerAndReanalyze = (answers: QuestionAnswer[], extra: string) => {
    if (dirty && !window.confirm("直した品目は、解析のやり直しで置き換わります。答えを送って解析し直しますか？")) return;
    const note = extra ? (meal.note.trim() ? `${meal.note.trim().replace(/[。.]$/, "")}。${extra}` : extra).slice(0, 300) : undefined;
    void request(`/api/meals/${meal.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "reanalyze", answers, ...(note === undefined ? {} : { note }) }) }, "解析し直せませんでした。");
  };
  // 食材ごとの品目(マイメニューから記録した食事)だけ、そのままマイメニューに保存できる
  const canSaveAsMenu = meal.status === "confirmed" && meal.items.length > 0 && meal.items.every((item) => item.ingredients.length === 1 && item.ingredients[0].foodCode);
  const saveAsMenu = async () => {
    const name = window.prompt("マイメニューの名前を入れてください(例: 夜の定番)");
    if (!name?.trim()) return;
    await request("/api/meals/menus", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: name.trim(), mealType: meal.mealType, items: meal.items.map((item) => ({ foodCode: item.ingredients[0].foodCode, label: item.name, grams: item.grams })) }),
    }, "メニューに保存できませんでした。");
  };
  // 判定用に複数撮った写真を、記録には1枚だけ残す(ほかは消える。元には戻せない)
  const keepPhoto = (photoId: string, index: number) => {
    if (!window.confirm(`写真${index + 1}だけを残して、ほかの${meal.photoIds.length - 1}枚を消します。元には戻せません。`)) return;
    void request(`/api/meals/${meal.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "keep_photo", photoId }) }, "写真を整理できませんでした。");
  };
  const copy = async () => {
    if (await request(`/api/meals/${meal.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "copy", eatenAt: mealLocalToIso(copyAt), mealType: copyType }) }, "複製できませんでした。")) setCopying(false);
  };
  const discard = () => {
    if (window.confirm("この食事を消します。元には戻せません。")) void request(`/api/meals/${meal.id}`, { method: "DELETE" }, "消せませんでした。");
  };

  const waiting = meal.status === "pending" || meal.status === "analyzing";
  // 解析が聞いてきたことは、カードのいちばん上で、その場で答えられるようにする
  const asking = meal.status === "ready" && meal.notes.questions.length > 0;
  return (
    <article className={`ml-card is-${meal.status}`}>
      <header className="ml-card-head">
        <div className="ml-thumbs">
          {meal.photoIds.map((id, index) => (
            <a key={id} href={`/api/meals/photos/${id}`} target="_blank" rel="noreferrer" aria-label={`写真${index + 1}を開く`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/meals/photos/${id}`} alt={`写真${index + 1}`} loading="lazy" />
            </a>
          ))}
        </div>
        <div className="ml-card-title">
          <strong>{showDay ? `${dayLabel(meal.day)} ` : ""}{timeLabel(meal.eatenAt)}{grouped ? "" : ` ${MEAL_TYPE_LABEL[meal.mealType]}`}</strong>
          {/* メモ・確かめたことへの答えは解析のための長い文なので、一覧には出さない(「内容を見る・直す」の中で見る) */}
          <span><PlaceLabel meal={meal} /></span>
          <span className={`ml-status is-${meal.status}`}>{STATUS_LABEL[meal.status]}</span>
        </div>
        <div className="ml-card-kcal">
          {meal.items.length ? <><strong>{Math.round(totals.kcal)}</strong><span>kcal</span></> : null}
        </div>
      </header>

      {waiting ? <p className="dr-note">{meal.status === "pending" ? "Mac の解析を待っています(Mac が起きているとき、数分以内に進みます)。" : "解析しています…"}</p> : null}
      {meal.status === "failed" ? <p className="notice ml-notice is-error" role="alert">{meal.error || "解析できませんでした。"}</p> : null}
      {asking ? <QuestionPanel key={meal.updatedAt} questions={meal.notes.questions} disabled={busy} error={error} onSend={answerAndReanalyze} /> : null}

      {editable && !open && items.length ? (
        <ul className="ml-item-lines" aria-label="品目">
          {items.map((item, index) => {
            const n = itemNutrients(item);
            return <li key={`${item.id}-${index}`}><span>{item.name}<small>{Math.round(item.grams)}g</small></span><span className="ml-item-kcal">{Math.round(n.kcal)}<small>kcal</small></span><small className="ml-item-pfc">P{n.protein.toFixed(1)} F{n.fat.toFixed(1)} C{n.carbs.toFixed(1)}</small></li>;
          })}
        </ul>
      ) : null}
      {editable ? (
        <>
          <button type="button" className="ml-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? "閉じる" : `内容を見る・直す(${items.length}品)`}</button>
          {open ? (
            <div className="ml-edit">
              <ItemsTable items={items} disabled={busy} onChange={change} onRemove={remove} />
              <FoodPicker disabled={busy} onPick={(hit) => add(itemFromFood(hit))} />
              <TotalsTable totals={totals} compact />
              <AnalysisNotes meal={meal} />
              {meal.photoIds.length > 1 ? (
                <div className="ml-keep-photo">
                  <p>写真が{meal.photoIds.length}枚あります。記録には1枚で足りるときは、残す1枚を選んでください(ほかは消えて、元には戻せません)。</p>
                  <div className="ml-keep-row">
                    {meal.photoIds.map((id, index) => (
                      <figure key={id}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={`/api/meals/photos/${id}`} alt={`写真${index + 1}`} loading="lazy" />
                        <button type="button" className="secondary-button" disabled={busy} onClick={() => keepPhoto(id, index)}>この1枚だけ残す</button>
                      </figure>
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="ml-memo-edit">
                <label className="ml-field">メモ(解析のヒント)
                  <input type="text" value={memo} maxLength={300} placeholder="例: ご飯大盛り。半分残した" disabled={busy} onChange={(event) => setMemo(event.target.value)} />
                </label>
                <MemoExamples note={memo} disabled={busy} onChange={setMemo} />
                <button type="button" className="secondary-button" disabled={busy || memo.trim() === meal.note.trim()} onClick={reanalyzeWithMemo}>メモを反映して解析し直す</button>
              </div>
              <button type="button" className="ml-toggle" aria-expanded={editWhen} onClick={() => setEditWhen((value) => !value)}>{editWhen ? "時刻・場所を閉じる" : "時刻・場所を直す"}</button>
              {editWhen ? (
                <div className="ml-when-edit">
                  <div className="ml-when">
                    <input type="datetime-local" aria-label={`食べた時刻(${mealZoneLabel(eatenAt)})`} value={eatenAt} disabled={busy} onChange={(event) => { setEatenAt(event.target.value); setDirty(true); }} />
                    <span className="ml-tz">{mealZoneLabel(eatenAt)}</span>
                  </div>
                  <Chips label="食事の種類" value={mealType} disabled={busy} options={MEAL_TYPES.map((type) => ({ value: type, label: MEAL_TYPE_LABEL[type] }))} onChange={(type) => { setMealType(type); setDirty(true); }} />
                  <PlaceFields idPrefix={`edit-${meal.id}`} value={place} recent={recent} disabled={busy} onChange={(next) => { setPlace(next); setDirty(true); }} />
                </div>
              ) : null}
              {copying ? (
                <div className="ml-when-edit ml-copy" role="group" aria-label="食事の複製">
                  <p className="ml-hint">この食事の品目と場所を写して、別の時刻の食事を作ります(写真・メモは写しません)。</p>
                  <div className="ml-when">
                    <input type="datetime-local" aria-label={`複製する食事の時刻(${mealZoneLabel(copyAt)})`} value={copyAt} disabled={busy} onChange={(event) => setCopyAt(event.target.value)} />
                    <span className="ml-tz">{mealZoneLabel(copyAt)}</span>
                  </div>
                  <Chips label="複製する食事の種類" value={copyType} disabled={busy} options={MEAL_TYPES.map((type) => ({ value: type, label: MEAL_TYPE_LABEL[type] }))} onChange={setCopyType} />
                  <button type="button" className="add-button" disabled={busy || !copyAt} onClick={() => void copy()}>この内容で複製する</button>
                </div>
              ) : null}
              {error && !asking ? <p className="notice ml-notice is-error" role="alert">{error}</p> : null}
              <div className="ml-actions">
                <button type="button" className="add-button" disabled={busy || !items.length} onClick={() => void save(true)}>{meal.status === "confirmed" && !dirty ? "確定済み" : "確定する"}</button>
                {dirty ? <button type="button" className="secondary-button" disabled={busy || !items.length} onClick={() => void save(false)}>確定せずに保存</button> : null}
                {canSaveAsMenu ? <button type="button" className="secondary-button" disabled={busy} onClick={() => void saveAsMenu()}>マイメニューに保存</button> : null}
                {meal.status === "confirmed" && !dirty ? <button type="button" className="secondary-button" disabled={busy} aria-expanded={copying} onClick={() => setCopying((value) => !value)}>複製</button> : null}
                <button type="button" className="cancel-button" disabled={busy} onClick={() => void reanalyze()}>もう一度解析する</button>
                <button type="button" className="cancel-button" disabled={busy} onClick={discard}>削除</button>
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <div className="ml-actions">
          {error ? <p className="notice ml-notice is-error" role="alert">{error}</p> : null}
          <button type="button" className="cancel-button" disabled={busy} onClick={discard}>削除</button>
        </div>
      )}
    </article>
  );
}

function ItemsTable({ items, disabled, onChange, onRemove }: { items: EditItem[]; disabled: boolean; onChange: (index: number, patch: Partial<EditItem>) => void; onRemove: (index: number) => void }) {
  if (!items.length) return <p className="dr-note">品目がありません。下の検索から、食べたものを足してください。</p>;
  return (
    <div className="dr-table-scroll">
      <table className="asset-table ml-items">
        <thead><tr><th scope="col">料理・食材</th><th scope="col">量(g)</th><th scope="col">kcal</th><th scope="col">根拠</th><th scope="col"><span className="sr-only">操作</span></th></tr></thead>
        <tbody>
          {items.map((item, index) => (
            <tr key={`${item.id}-${index}`}>
              <td>
                <input type="text" aria-label="名前" value={item.name} maxLength={100} disabled={disabled} onChange={(event) => onChange(index, { name: event.target.value })} />
                {item.nameTh ? <small>{item.nameTh}</small> : null}
                {item.portionNote ? <small>{item.portionNote}</small> : null}
                {item.detail.eatenRatio < 1 ? <small className="ml-eaten">食べた割合 {Math.round(item.detail.eatenRatio * 100)}%</small> : null}
                {item.detail.flags.length ? <small className="ml-flag" role="note">⚠ 要確認: {item.detail.flags.join(" / ")}</small> : null}
                {item.ingredients.length ? <small>{item.ingredients.map((ingredient) => `${ingredient.label} ${Math.round(ingredient.grams)}g`).join("、")}</small> : null}
              </td>
              <td><input type="number" aria-label={`${item.name}の量(g)`} className="ml-grams" min={1} max={5000} step={5} value={item.grams} disabled={disabled}
                onChange={(event) => { const grams = Number(event.target.value); if (Number.isFinite(grams) && grams > 0) onChange(index, { grams }); }} /></td>
              <td>{Math.round(itemNutrients(item).kcal)}</td>
              <td>{ITEM_SOURCE_LABEL[item.source]}{item.confidence !== null ? <small>確からしさ {Math.round(item.confidence * 100)}%</small> : null}</td>
              <td><button type="button" className="table-action danger" aria-label={`${item.name}を外す`} disabled={disabled} onClick={() => onRemove(index)}>外す</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ───────── 確かめたいことへの答え ───────── */

type Choice = "" | "はい" | "いいえ";

/** 解析の「確かめたいこと」に、問いごとに はい・いいえ(と、必要ならひとこと)で答える。ほかに伝えることは任意 */
function QuestionPanel({ questions, disabled, error, onSend }: { questions: string[]; disabled: boolean; error: string; onSend: (answers: QuestionAnswer[], extra: string) => void }) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState("");
  const idBase = useId();
  // ボタンとひとことは両方使える(「いいえ」+「豚」→「いいえ、豚」)
  const answers = questions
    .map((question) => ({ question, answer: [choices[question] ?? "", (texts[question] ?? "").trim()].filter(Boolean).join("、") }))
    .filter((entry) => entry.answer);
  const send = () => onSend(answers, extra.replace(/\s+/g, " ").trim());
  return (
    <section className="ml-questions" aria-label="確かめたいこと">
      <strong>確かめたいこと</strong>
      <ol>
        {questions.map((question, index) => (
          <li key={question}>
            <p id={`${idBase}-${index}`}>{question}</p>
            <div className="ml-answer" role="group" aria-labelledby={`${idBase}-${index}`}>
              {(["はい", "いいえ"] as const).map((choice) => (
                <button key={choice} type="button" aria-pressed={choices[question] === choice} disabled={disabled}
                  onClick={() => setChoices((current) => ({ ...current, [question]: current[question] === choice ? "" : choice }))}>{choice}</button>
              ))}
              <input type="text" aria-label="ひとことで答える" placeholder="ひとこと(例: 豚、半分残した)" maxLength={100} value={texts[question] ?? ""} disabled={disabled}
                onChange={(event) => setTexts((current) => ({ ...current, [question]: event.target.value }))} />
            </div>
          </li>
        ))}
      </ol>
      <label className="ml-answer-extra">ほかに伝えること(任意。メモに足します)
        <input type="text" maxLength={150} placeholder="例: ソースは使っていない" value={extra} disabled={disabled} onChange={(event) => setExtra(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && answers.length) send(); }} />
      </label>
      {error ? <p className="notice ml-notice is-error" role="alert">{error}</p> : null}
      <div className="ml-answer-send">
        <button type="button" className="add-button" disabled={disabled || !answers.length} onClick={send}>答えて解析し直す</button>
        <small>{answers.length ? `${answers.length}/${questions.length}問に答えました` : "答えた問いだけ送ります"}</small>
      </div>
    </section>
  );
}

/* ───────── メモの書き方の例と、解析の根拠 ───────── */

/** メモの書き方の例。押すとメモの終わりに足す(同じものは足さない) */
const MEMO_EXAMPLES = ["ご飯大盛り", "ご飯少なめ", "半分残した", "甘め", "砂糖なし", "油少なめ", "鶏", "豚", "エビ"];

function MemoExamples({ note, disabled, onChange }: { note: string; disabled?: boolean; onChange: (next: string) => void }) {
  return (
    <div className="ml-examples" role="group" aria-label="メモの例">
      {MEMO_EXAMPLES.filter((example) => !note.includes(example)).map((example) => (
        <button key={example} type="button" disabled={disabled} onClick={() => onChange(note.trim() ? `${note.trim().replace(/[。.]$/, "")}。${example}`.slice(0, 300) : example)}>＋{example}</button>
      ))}
    </div>
  );
}

/** 解析が書いた、メモの反映・置いた前提・料理ごとの量の根拠(「内容を見る」の中) */
function AnalysisNotes({ meal }: { meal: MealView }) {
  const withBasis = meal.items.filter((item) => item.detail.portionBasis || item.detail.observations || item.detail.alternatives.length);
  if (!meal.notes.memoApplied.length && !meal.notes.assumptions.length && !withBasis.length && !meal.answers.length) return null;
  return (
    <details className="ml-details ml-basis">
      <summary>解析の根拠(メモ・答えの反映・置いた前提・量の見積もり)</summary>
      {meal.answers.length ? <div><h4>確かめたことへの答え</h4><ul>{meal.answers.map((entry) => <li key={entry.question}>{entry.question} → <strong>{entry.answer}</strong></li>)}</ul></div> : null}
      {meal.note ? (
        <div>
          <h4>メモの反映</h4>
          {meal.notes.memoApplied.length ? <ul>{meal.notes.memoApplied.map((line) => <li key={line}>{line}</li>)}</ul> : <p>メモ「{meal.note}」は、この解析では反映されたと書かれていません。「メモを反映して解析し直す」を試してください。</p>}
        </div>
      ) : null}
      {meal.notes.assumptions.length ? <div><h4>置いた前提</h4><ul>{meal.notes.assumptions.map((line) => <li key={line}>{line}</li>)}</ul></div> : null}
      {withBasis.length ? (
        <div>
          <h4>料理ごと</h4>
          <ul>{withBasis.map((item) => (
            <li key={item.id}><strong>{item.name}</strong>
              {item.detail.observations ? <><br />見たこと: {item.detail.observations}</> : null}
              {item.detail.portionBasis ? <><br />量の根拠: {item.detail.portionBasis}</> : null}
              {item.detail.alternatives.length ? <><br />迷った候補: {item.detail.alternatives.join("、")}</> : null}
            </li>
          ))}</ul>
        </div>
      ) : null}
    </details>
  );
}

/** 成分表(か自分の食品)の食品を、品目として足す(100gから。量は画面で直す) */
function itemFromFood(hit: FoodHit): EditItem {
  return { id: `new-${crypto.randomUUID()}`, name: hit.name, nameTh: "", grams: 100, source: "manual", confidence: null, portionNote: "", per100: hit.per100!, hasExtra: true, ingredients: [{ label: hit.name, grams: 100, foodCode: hit.foodCode }], detail: { ...EMPTY_DETAIL } };
}
