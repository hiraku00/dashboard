"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PortalHeader } from "./portal-nav";
import { pickTakenAt, readExif, type TakenAtSource } from "./lib/exif";
import { resizeToJpeg } from "./lib/image-resize";
import { EMPTY_DETAIL, ITEM_SOURCE_LABEL, MAX_PHOTOS, MEAL_TYPES, MEAL_TYPE_LABEL, defaultMealType, defaultPlaceKind, type MealType, type PlaceKind } from "./lib/meal-input";
import { STATUS_LABEL, bangkokLocal, bangkokLocalToIso, countsInTotals, dayTotals, itemNutrients, itemTotals, shiftDay, timeLabel, type MealItemView, type MealView, type MealsModel, type RecentPlace } from "./lib/meal-model";
import { NUTRIENTS, NUTRIENT_GROUP_LABEL, formatNutrient, type NutrientGroup, type Nutrients } from "./lib/meal-nutrients";
import { weekdayLabel } from "./lib/daily-report-summary";

/** /meals のワークスペース(docs/meal-log-design.md)。タブは「記録」(写真を足す・確認が要る食事)と「日別」(その日の食事と合計)。
 *  写真はここで縮小して JPEG にして送り(Worker は画像を扱わない)、解析は Mac が後から進める。解析待ち・解析中がある間は、画面を読み直し続ける。
 *  食べた時刻は、写真の撮影時刻(EXIF)→ファイルの日時→いま、の順に入れる。外食はお店の名前と地図リンク(Google マップの共有リンクを貼る)を残せる。 */

type Tab = "log" | "day";
const TABS: [Tab, string][] = [["log", "記録"], ["day", "日別"]];
const POLL_MS = 20_000;
const GROUPS: NutrientGroup[] = ["main", "vitamin", "mineral"];
const TAKEN_AT_NOTE: Record<TakenAtSource, string> = {
  exif: "写真の撮影時刻を入れました",
  file: "写真ファイルの日時を入れました(撮影時刻が無かったため)",
  now: "写真に時刻が無かったので、いまの時刻です。違えば直してください",
};

const mealsHref = (day: string, tab: Tab) => `/meals?date=${day}${tab === "day" ? "&tab=day" : ""}`;
const dayLabel = (day: string) => `${day.slice(0, 4)}/${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}(${weekdayLabel(day)})`;
const hourOf = (local: string) => Number(local.slice(11, 13));

async function errorOf(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

function Panel({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="asset-panel dr-panel">
      <div className="panel-heading">
        <div>
          <h2>{title}</h2>
          {sub ? <span>{sub}</span> : null}
        </div>
      </div>
      <div className="dr-panel-body">{children}</div>
    </section>
  );
}

/** 1つを選ぶ、丸いボタンの列 */
function Chips<T extends string>({ value, options, onChange, label, disabled }: { value: T | null; options: { value: T; label: string }[]; onChange: (value: T) => void; label: string; disabled?: boolean }) {
  return (
    <div className="mp-chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" className={option.value === value ? "is-current" : undefined} aria-pressed={option.value === value} disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</button>
      ))}
    </div>
  );
}

export function MealsApp({ model, initialTab }: { model: MealsModel; initialTab: Tab }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(initialTab);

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
    if (next === "day") url.searchParams.set("tab", "day"); else url.searchParams.delete("tab");
    window.history.replaceState(null, "", url);
  }

  return (
    <main className="portal-shell asset-workspace daily-report-workspace">
      <PortalHeader title="食事" active="/meals">
        <nav className="asset-tabs" aria-label="食事 メニュー">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" className={tab === id ? "active" : ""} aria-current={tab === id ? "page" : undefined} onClick={() => selectTab(id)}>{label}</button>
          ))}
        </nav>
      </PortalHeader>
      <div hidden={tab !== "log"}>
        <LogTab model={model} onChanged={() => router.refresh()} />
      </div>
      <div hidden={tab !== "day"}>
        <DayTab model={model} onChanged={() => router.refresh()} />
      </div>
    </main>
  );
}

/* ───────── 場所(家/外食・店名・地図リンク) ───────── */

export type PlaceValue = { kind: PlaceKind; name: string; url: string; lat: number | null; lng: number | null };

type LinkResult = { url: string; name: string | null; lat: number | null; lng: number | null; resolved: boolean };

/** 家か外食か。外食なら、最近の店から選ぶか、地図リンクを貼る(店名と位置を読み取る)か、店名を手で入れる */
function PlaceFields({ value, onChange, recent, disabled, idPrefix }: { value: PlaceValue; onChange: (next: PlaceValue) => void; recent: RecentPlace[]; disabled?: boolean; idPrefix: string }) {
  const [linkText, setLinkText] = useState(value.url);
  const [reading, setReading] = useState(false);
  const [linkNote, setLinkNote] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  // 店名を手で入れたあとは、リンクから読んだ名前で上書きしない
  const nameTyped = useRef(Boolean(value.name));

  async function readLink(text: string) {
    const trimmed = text.trim();
    setLinkText(trimmed);
    setLinkNote(null);
    if (!trimmed) {
      onChange({ ...value, url: "", lat: null, lng: null });
      return;
    }
    setReading(true);
    try {
      const response = await fetch("/api/meals/place-link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: trimmed }) });
      if (!response.ok) {
        setLinkNote({ kind: "error", text: await errorOf(response, "リンクを読めませんでした。") });
        return;
      }
      const result = await response.json() as LinkResult;
      setLinkText(result.url);
      const name = !nameTyped.current && result.name ? result.name : value.name;
      onChange({ ...value, url: result.url, name, lat: result.lat, lng: result.lng });
      setLinkNote(result.name
        ? { kind: "ok", text: `「${result.name}」${result.lat !== null ? "と位置" : ""}を読み取りました` }
        : { kind: "ok", text: result.resolved ? "リンクを付けました(店名は読み取れなかったので、入れてください)" : "リンクを付けました(店名は入れてください)" });
    } catch {
      setLinkNote({ kind: "error", text: "リンクを読めませんでした。通信を確かめてください。" });
    } finally {
      setReading(false);
    }
  }

  async function paste() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) void readLink(text);
    } catch {
      setLinkNote({ kind: "error", text: "貼り付けできませんでした。入力欄に長押しで貼り付けてください。" });
    }
  }

  function pickRecent(place: RecentPlace) {
    nameTyped.current = true;
    setLinkText(place.url);
    setLinkNote(null);
    onChange({ ...value, kind: "out", name: place.name, url: place.url, lat: null, lng: null });
  }

  return (
    <div className="ml-place">
      <Chips label="場所" value={value.kind} disabled={disabled} options={[{ value: "home", label: "🏠 家" }, { value: "out", label: "🍽 外食" }]} onChange={(kind) => onChange({ ...value, kind })} />
      {value.kind === "out" ? (
        <div className="ml-place-out">
          {recent.length ? (
            <div className="ml-recent" role="group" aria-label="最近の店">
              {recent.map((place) => (
                <button key={place.name} type="button" className={place.name === value.name ? "is-current" : undefined} aria-pressed={place.name === value.name} disabled={disabled} onClick={() => pickRecent(place)}>
                  {place.name}{place.url ? <span aria-hidden="true"> 📍</span> : null}
                </button>
              ))}
            </div>
          ) : null}
          <label className="ml-field" htmlFor={`${idPrefix}-link`}>地図リンク
            <span className="ml-hint">Google マップでお店を開き「共有」→「コピー」して貼ると、店名と位置を読み取ります</span>
          </label>
          <div className="ml-link-row">
            <input id={`${idPrefix}-link`} type="url" inputMode="url" placeholder="https://maps.app.goo.gl/…" value={linkText} disabled={disabled || reading}
              onChange={(event) => setLinkText(event.target.value)}
              onPaste={(event) => { const text = event.clipboardData.getData("text"); if (text) { event.preventDefault(); void readLink(text); } }}
              onBlur={() => { if (linkText.trim() !== value.url) void readLink(linkText); }} />
            <button type="button" className="secondary-button" disabled={disabled || reading} onClick={() => void paste()}>{reading ? "読み取り中…" : "貼り付け"}</button>
          </div>
          {linkNote ? <p className={linkNote.kind === "error" ? "ml-link-note is-error" : "ml-link-note"} role={linkNote.kind === "error" ? "alert" : "status"}>{linkNote.text}</p> : null}
          <label className="ml-field">お店の名前
            <input type="text" value={value.name} maxLength={100} placeholder="例: ร้านป้า、セブンイレブン" disabled={disabled}
              onChange={(event) => { nameTyped.current = event.target.value.length > 0; onChange({ ...value, name: event.target.value }); }} />
          </label>
        </div>
      ) : null}
    </div>
  );
}

/* ───────── 記録タブ ───────── */

function LogTab({ model, onChanged }: { model: MealsModel; onChanged: () => void }) {
  return (
    <div className="dr-stack">
      <AddMealForm model={model} onSaved={onChanged} />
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
  const [eatenAt, setEatenAt] = useState(() => bangkokLocal(new Date()));
  const [timeSource, setTimeSource] = useState<TakenAtSource | null>(null);
  const [mealType, setMealType] = useState<MealType>(() => defaultMealType(hourOf(bangkokLocal(new Date()))));
  const [place, setPlace] = useState<PlaceValue>(() => EMPTY_PLACE(defaultPlaceKind(defaultMealType(hourOf(bangkokLocal(new Date()))))));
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
    const local = bangkokLocal(at);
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
    const local = bangkokLocal(new Date());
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
      form.set("eatenAt", bangkokLocalToIso(eatenAt));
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
    <Panel title="食事を記録">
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
            <span>真上から1枚と斜めから1枚あると、量の見積もりが正確になります。包装の栄養表示があれば、それも撮ってください</span>
            {photoInput}
          </label>
        )}

        <section className="ml-section" aria-label="いつ">
          <h3>いつ</h3>
          <div className="ml-when">
            <input type="datetime-local" aria-label="食べた時刻(バンコク時間)" value={eatenAt} disabled={busy}
              onChange={(event) => { setEatenAt(event.target.value); setTimeSource(null); }} />
            <span className="ml-tz">バンコク時間</span>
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

        <section className="ml-section" aria-label="メモ">
          <h3>メモ(解析のヒント)</h3>
          <input type="text" aria-label="メモ" value={note} maxLength={300} placeholder="例: ご飯大盛り。半分残した。タイティー(甘い)1杯" disabled={busy} onChange={(event) => setNote(event.target.value)} />
          <MemoExamples note={note} disabled={busy} onChange={setNote} />
          <p className="ml-hint">メモは写真より優先して解析に使います。量・食べ残し・材料(鶏、砂糖なし)・写っていない飲み物を書くと正確になります。</p>
        </section>

        {message ? <p className={message.kind === "error" ? "notice ml-notice is-error" : "notice ml-notice"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
        <button type="button" className="add-button ml-submit" disabled={!photos.length || busy || reading} onClick={() => void submit()}>
          {busy ? "保存中…" : photos.length ? `記録する(写真${photos.length}枚)` : "写真を足すと記録できます"}
        </button>
      </div>
    </Panel>
  );
}

/* ───────── 日別タブ ───────── */

function DayTab({ model, onChanged }: { model: MealsModel; onChanged: () => void }) {
  const router = useRouter();
  const totals = dayTotals(model.meals);
  const counted = model.meals.filter(countsInTotals).length;
  const pending = model.meals.length - counted;
  return (
    <div className="dr-stack">
      <div className="page-toolbar dr-toolbar">
        <div className="dr-datebox">
          <Link className="dr-step" href={mealsHref(shiftDay(model.day, -1), "day")} prefetch={false} aria-label="前の日">‹</Link>
          <label className="ml-date">
            <span className="sr-only">日付</span>
            <input type="date" value={model.day} max={model.today} onChange={(event) => { if (event.target.value) router.push(mealsHref(event.target.value, "day")); }} />
          </label>
          {model.day < model.today ? (
            <Link className="dr-step" href={mealsHref(shiftDay(model.day, 1), "day")} prefetch={false} aria-label="次の日">›</Link>
          ) : <span className="dr-step is-disabled" aria-label="次の日はありません">›</span>}
        </div>
        <span className="mp-period-label">{dayLabel(model.day)}</span>
        {model.day !== model.today ? <Link className="dr-current" href={mealsHref(model.today, "day")} prefetch={false}>今日へ</Link> : null}
      </div>
      <Panel title="この日の合計" sub={model.meals.length ? `${counted}食${pending ? `(解析前 ${pending}食は含まない)` : ""}` : undefined}>
        {model.meals.length ? <TotalsTable totals={totals} /> : <p className="dr-note">この日の食事はまだありません。</p>}
      </Panel>
      {model.meals.length ? (
        <Panel title="食事">
          <div className="ml-cards">{model.meals.map((meal) => <MealCard key={cardKey(meal)} meal={meal} recent={model.recentPlaces} onChanged={onChanged} />)}</div>
        </Panel>
      ) : null}
    </div>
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

function MealCard({ meal, recent, showDay, onChanged }: { meal: MealView; recent: RecentPlace[]; showDay?: boolean; onChanged: () => void }) {
  const [items, setItems] = useState<EditItem[]>(meal.items);
  const [eatenAt, setEatenAt] = useState(() => bangkokLocal(new Date(meal.eatenAt)));
  const [mealType, setMealType] = useState<MealType>(meal.mealType);
  const [place, setPlace] = useState<PlaceValue>({ kind: meal.placeKind, name: meal.placeName, url: meal.placeUrl, lat: null, lng: null });
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState(meal.status === "ready" || meal.status === "failed");
  const [editWhen, setEditWhen] = useState(false);
  const [memo, setMemo] = useState(meal.note);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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

  const save = (confirm: boolean) => request(`/api/meals/${meal.id}`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      confirm,
      eatenAt: bangkokLocalToIso(eatenAt),
      mealType,
      placeKind: place.kind,
      placeName: place.kind === "out" ? place.name : "",
      placeUrl: place.kind === "out" ? place.url : "",
      items: items.map((item) => ({ name: item.name, nameTh: item.nameTh, grams: item.grams, source: item.source, confidence: item.confidence, portionNote: item.portionNote, per100: item.per100, ingredients: item.ingredients, detail: item.detail })),
    }),
  }, "保存できませんでした。");
  const reanalyze = () => request(`/api/meals/${meal.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "reanalyze" }) }, "解析し直せませんでした。");
  // メモを書き換えて、それを反映して解析し直す(直した品目は解析のやり直しで置き換わる)
  const reanalyzeWithMemo = () => {
    if (dirty && !window.confirm("直した品目は、解析のやり直しで置き換わります。メモを反映して解析し直しますか？")) return;
    void request(`/api/meals/${meal.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "reanalyze", note: memo }) }, "解析し直せませんでした。");
  };
  const discard = () => {
    if (window.confirm("この食事を消します。元には戻せません。")) void request(`/api/meals/${meal.id}`, { method: "DELETE" }, "消せませんでした。");
  };

  const waiting = meal.status === "pending" || meal.status === "analyzing";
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
          <strong>{showDay ? `${dayLabel(meal.day)} ` : ""}{timeLabel(meal.eatenAt)} {MEAL_TYPE_LABEL[meal.mealType]}</strong>
          <span><PlaceLabel meal={meal} />{meal.note ? `・${meal.note}` : ""}</span>
          <span className={`ml-status is-${meal.status}`}>{STATUS_LABEL[meal.status]}</span>
        </div>
        <div className="ml-card-kcal">
          {meal.items.length ? <><strong>{Math.round(totals.kcal)}</strong><span>kcal</span></> : null}
        </div>
      </header>

      {waiting ? <p className="dr-note">{meal.status === "pending" ? "Mac の解析を待っています(Mac が起きているとき、数分以内に進みます)。" : "解析しています…"}</p> : null}
      {meal.status === "failed" ? <p className="notice ml-notice is-error" role="alert">{meal.error || "解析できませんでした。"}</p> : null}
      {meal.status === "ready" && meal.notes.questions.length ? (
        <div className="ml-questions" role="note">
          <strong>確かめたいこと</strong>
          <ul>{meal.notes.questions.map((question) => <li key={question}>{question}</li>)}</ul>
          <span>答えをメモに書いて「メモを反映して解析し直す」を押してください</span>
        </div>
      ) : null}

      {editable ? (
        <>
          <button type="button" className="ml-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? "閉じる" : `内容を見る・直す(${items.length}品)`}</button>
          {open ? (
            <div className="ml-edit">
              <ItemsTable items={items} disabled={busy} onChange={change} onRemove={remove} />
              <FoodSearch disabled={busy} onAdd={add} />
              <TotalsTable totals={totals} compact />
              <AnalysisNotes meal={meal} />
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
                    <input type="datetime-local" aria-label="食べた時刻(バンコク時間)" value={eatenAt} disabled={busy} onChange={(event) => { setEatenAt(event.target.value); setDirty(true); }} />
                    <span className="ml-tz">バンコク時間</span>
                  </div>
                  <Chips label="食事の種類" value={mealType} disabled={busy} options={MEAL_TYPES.map((type) => ({ value: type, label: MEAL_TYPE_LABEL[type] }))} onChange={(type) => { setMealType(type); setDirty(true); }} />
                  <PlaceFields idPrefix={`edit-${meal.id}`} value={place} recent={recent} disabled={busy} onChange={(next) => { setPlace(next); setDirty(true); }} />
                </div>
              ) : null}
              {error ? <p className="notice ml-notice is-error" role="alert">{error}</p> : null}
              <div className="ml-actions">
                <button type="button" className="add-button" disabled={busy || !items.length} onClick={() => void save(true)}>{meal.status === "confirmed" && !dirty ? "確定済み" : "確定する"}</button>
                {dirty ? <button type="button" className="secondary-button" disabled={busy || !items.length} onClick={() => void save(false)}>確定せずに保存</button> : null}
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

type FoodHit = { foodCode: string; name: string; per100: Nutrients | null };

/** 成分表から食品を探して、品目に足す */
function FoodSearch({ disabled, onAdd }: { disabled: boolean; onAdd: (item: EditItem) => void }) {
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<FoodHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  async function search() {
    const query = term.trim();
    if (!query) return;
    setSearching(true);
    try {
      const response = await fetch(`/api/meals/foods?q=${encodeURIComponent(query)}`);
      const body = await response.json().catch(() => null) as { foods?: FoodHit[] } | null;
      setHits(response.ok ? body?.foods ?? [] : []);
    } catch {
      setHits([]);
    } finally {
      setSearching(false);
    }
  }
  function pick(hit: FoodHit) {
    if (!hit.per100) return;
    onAdd({ id: `new-${crypto.randomUUID()}`, name: hit.name, nameTh: "", grams: 100, source: "manual", confidence: null, portionNote: "", per100: hit.per100, ingredients: [{ label: hit.name, grams: 100, foodCode: hit.foodCode }], detail: { ...EMPTY_DETAIL } });
    setHits(null);
    setTerm("");
  }

  return (
    <div className="ml-search">
      <form onSubmit={(event) => { event.preventDefault(); void search(); }}>
        <input type="search" aria-label="食品を探す" placeholder="食べたものを足す(例: ご飯、ナンプラー)" value={term} disabled={disabled} onChange={(event) => setTerm(event.target.value)} />
        <button type="submit" className="secondary-button" disabled={disabled || searching || !term.trim()}>探す</button>
      </form>
      {hits ? (
        hits.length ? (
          <ul className="ml-hits">{hits.map((hit) => <li key={hit.foodCode}><button type="button" disabled={disabled || !hit.per100} onClick={() => pick(hit)}>{hit.name}<small>{hit.per100 ? `${Math.round(hit.per100.kcal)}kcal/100g` : ""}</small></button></li>)}</ul>
        ) : <p className="dr-note">見つかりませんでした。別の言い方でも探してみてください。</p>
      ) : null}
    </div>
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
  if (!meal.notes.memoApplied.length && !meal.notes.assumptions.length && !withBasis.length) return null;
  return (
    <details className="ml-details ml-basis">
      <summary>解析の根拠(メモの反映・置いた前提・量の見積もり)</summary>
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
