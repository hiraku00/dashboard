"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PortalHeader } from "./portal-nav";
import { readExif } from "./lib/exif";
import { resizeToJpeg } from "./lib/image-resize";
import { ITEM_SOURCE_LABEL, MAX_PHOTOS, MEAL_TYPES, MEAL_TYPE_LABEL, defaultMealType, defaultPlaceKind, type MealType, type PlaceKind } from "./lib/meal-input";
import { STATUS_LABEL, bangkokLocal, bangkokLocalToIso, countsInTotals, dayTotals, itemNutrients, itemTotals, shiftDay, timeLabel, type MealItemView, type MealView, type MealsModel } from "./lib/meal-model";
import { NUTRIENTS, NUTRIENT_GROUP_LABEL, formatNutrient, type NutrientGroup, type Nutrients } from "./lib/meal-nutrients";
import { weekdayLabel } from "./lib/daily-report-summary";

/** /meals のワークスペース(docs/meal-log-design.md)。タブは「記録」(写真を足す・確認が要る食事)と「日別」(その日の食事と合計)。
 *  写真はここで縮小して JPEG にして送り(Worker は画像を扱わない)、解析は Mac が後から進める。解析待ち・解析中がある間は、画面を読み直し続ける。 */

type Tab = "log" | "day";
const TABS: [Tab, string][] = [["log", "記録"], ["day", "日別"]];
const POLL_MS = 20_000;
const GROUPS: NutrientGroup[] = ["main", "vitamin", "mineral"];

const mealsHref = (day: string, tab: Tab) => `/meals?date=${day}${tab === "day" ? "&tab=day" : ""}`;
const dayLabel = (day: string) => `${day.slice(0, 4)}/${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}(${weekdayLabel(day)})`;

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

/* ───────── 記録タブ ───────── */

function LogTab({ model, onChanged }: { model: MealsModel; onChanged: () => void }) {
  return (
    <div className="dr-stack">
      <AddMealForm model={model} onSaved={onChanged} />
      <Panel title="確認が要る食事" sub={model.inbox.length ? `${model.inbox.length}件` : undefined}>
        {model.inbox.length ? (
          <div className="ml-cards">{model.inbox.map((meal) => <MealCard key={cardKey(meal)} meal={meal} showDay onChanged={onChanged} />)}</div>
        ) : <p className="dr-note">確認が要る食事はありません。写真を足すと、Mac が解析して、ここに出ます。</p>}
      </Panel>
    </div>
  );
}

type Picked = { blob: Blob; previewUrl: string; takenAt: string | null; lat: number | null; lng: number | null };

function AddMealForm({ model, onSaved }: { model: MealsModel; onSaved: () => void }) {
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [eatenAt, setEatenAt] = useState(() => bangkokLocal(new Date()));
  const [mealType, setMealType] = useState<MealType>(() => defaultMealType(Number(bangkokLocal(new Date()).slice(11, 13))));
  const [placeKind, setPlaceKind] = useState<PlaceKind>(() => defaultPlaceKind(defaultMealType(Number(bangkokLocal(new Date()).slice(11, 13)))));
  const [placeName, setPlaceName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const place = useRef<{ lat: number | null; lng: number | null }>({ lat: null, lng: null });

  // 種類を替えたら、場所の既定も合わせる(夜・朝は家、昼・間食は外)。場所を自分で選んだあとは、触らない
  const placeTouched = useRef(false);
  function pickType(type: MealType) {
    setMealType(type);
    if (!placeTouched.current) setPlaceKind(defaultPlaceKind(type));
  }

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setMessage(null);
    const room = MAX_PHOTOS - photos.length;
    if (files.length > room) setMessage({ kind: "error", text: `写真は${MAX_PHOTOS}枚までです。` });
    const next: Picked[] = [];
    for (const file of [...files].slice(0, Math.max(0, room))) {
      try {
        const exif = readExif(await file.arrayBuffer());
        const blob = await resizeToJpeg(file);
        next.push({ blob, previewUrl: URL.createObjectURL(blob), takenAt: exif.takenAt, lat: exif.lat, lng: exif.lng });
      } catch (error) {
        setMessage({ kind: "error", text: error instanceof Error ? error.message : "写真を読み込めませんでした。" });
      }
    }
    if (input.current) input.current.value = "";
    if (!next.length) return;
    // 最初の写真に撮影時刻があれば、それを食べた時刻にする(無ければ、いまのまま)
    if (!photos.length) {
      const taken = next.find((photo) => photo.takenAt)?.takenAt;
      if (taken) {
        const local = bangkokLocal(new Date(taken));
        setEatenAt(local);
        const type = defaultMealType(Number(local.slice(11, 13)));
        setMealType(type);
        if (!placeTouched.current) setPlaceKind(defaultPlaceKind(type));
      }
      const located = next.find((photo) => photo.lat !== null && photo.lng !== null);
      place.current = { lat: located?.lat ?? null, lng: located?.lng ?? null };
    }
    setPhotos((current) => [...current, ...next]);
  }

  function removePhoto(index: number) {
    setPhotos((current) => {
      URL.revokeObjectURL(current[index].previewUrl);
      return current.filter((_, at) => at !== index);
    });
  }

  async function submit() {
    if (!photos.length || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const form = new FormData();
      form.set("eatenAt", bangkokLocalToIso(eatenAt));
      form.set("mealType", mealType);
      form.set("placeKind", placeKind);
      form.set("placeName", placeKind === "out" ? placeName : "");
      form.set("note", note);
      if (place.current.lat !== null && place.current.lng !== null) {
        form.set("placeLat", String(place.current.lat));
        form.set("placeLng", String(place.current.lng));
      }
      photos.forEach((photo, index) => {
        form.append("photo", photo.blob, `meal-${index + 1}.jpg`);
        form.append("photoTakenAt", photo.takenAt ?? "");
      });
      const response = await fetch("/api/meals", { method: "POST", body: form });
      if (!response.ok) {
        setMessage({ kind: "error", text: await errorOf(response, "保存できませんでした。時間をおいてもう一度試してください。") });
        return;
      }
      photos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
      setPhotos([]);
      setNote("");
      setPlaceName("");
      placeTouched.current = false;
      place.current = { lat: null, lng: null };
      setEatenAt(bangkokLocal(new Date()));
      setMessage({ kind: "ok", text: "記録しました。Mac が解析すると、下の「確認が要る食事」に出ます。" });
      onSaved();
    } catch {
      setMessage({ kind: "error", text: "保存できませんでした。通信を確かめてください。" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="食事を記録" sub="写真を撮って足すと、料理と量を読み取って栄養を計算します">
      <div className="ml-form">
        <div className="ml-photos">
          {photos.map((photo, index) => (
            <div key={photo.previewUrl} className="ml-photo">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.previewUrl} alt={`写真${index + 1}`} />
              <button type="button" aria-label={`写真${index + 1}を外す`} disabled={busy} onClick={() => removePhoto(index)}>×</button>
            </div>
          ))}
          {photos.length < MAX_PHOTOS ? (
            <label className="ml-add-photo">
              <span aria-hidden="true">＋</span>写真を足す
              <input ref={input} type="file" accept="image/*" multiple disabled={busy} onChange={(event) => void pick(event.target.files)} />
            </label>
          ) : null}
        </div>
        <p className="dr-note">真上から1枚と斜めから1枚あると、量の見積もりが正確になります。包装の栄養表示があれば、それも撮ってください。</p>

        <label className="ml-field">食べた時刻(バンコク時間)
          <input type="datetime-local" value={eatenAt} disabled={busy} onChange={(event) => setEatenAt(event.target.value)} />
        </label>
        <div className="ml-field">食事
          <div className="mp-chips" role="group" aria-label="食事の種類">
            {MEAL_TYPES.map((type) => (
              <button key={type} type="button" className={type === mealType ? "is-current" : undefined} aria-pressed={type === mealType} disabled={busy} onClick={() => pickType(type)}>{MEAL_TYPE_LABEL[type]}</button>
            ))}
          </div>
        </div>
        <div className="ml-field">場所
          <div className="mp-chips" role="group" aria-label="場所">
            {(["home", "out"] as const).map((kind) => (
              <button key={kind} type="button" className={kind === placeKind ? "is-current" : undefined} aria-pressed={kind === placeKind} disabled={busy}
                onClick={() => { placeTouched.current = true; setPlaceKind(kind); }}>{kind === "home" ? "家" : "外食"}</button>
            ))}
          </div>
        </div>
        {placeKind === "out" ? (
          <label className="ml-field">お店の名前
            <input type="text" list="ml-places" value={placeName} maxLength={100} placeholder="例: ร้านป้า、セブンイレブン" disabled={busy} onChange={(event) => setPlaceName(event.target.value)} />
            <datalist id="ml-places">{model.recentPlaces.map((name) => <option key={name} value={name} />)}</datalist>
          </label>
        ) : null}
        <label className="ml-field">メモ(あれば)
          <input type="text" value={note} maxLength={300} disabled={busy} onChange={(event) => setNote(event.target.value)} />
        </label>

        {message ? <p className={message.kind === "error" ? "notice ml-notice is-error" : "notice ml-notice"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
        <div className="ml-actions">
          <button type="button" className="add-button" disabled={!photos.length || busy} onClick={() => void submit()}>{busy ? "保存中…" : "記録する"}</button>
        </div>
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
          <div className="ml-cards">{model.meals.map((meal) => <MealCard key={cardKey(meal)} meal={meal} onChanged={onChanged} />)}</div>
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

/** 品目が入れ替わる(解析・保存のたびに新しい id になる)と、カードの編集中の状態を作り直す */
const cardKey = (meal: MealView) => `${meal.id}-${meal.status}-${meal.items.map((item) => item.id).join(",")}`;

type EditItem = MealItemView;

function MealCard({ meal, showDay, onChanged }: { meal: MealView; showDay?: boolean; onChanged: () => void }) {
  const [items, setItems] = useState<EditItem[]>(meal.items);
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState(meal.status === "ready" || meal.status === "failed");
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
      items: items.map((item) => ({ name: item.name, nameTh: item.nameTh, grams: item.grams, source: item.source, confidence: item.confidence, portionNote: item.portionNote, per100: item.per100, ingredients: item.ingredients })),
    }),
  }, "保存できませんでした。");
  const reanalyze = () => request(`/api/meals/${meal.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "reanalyze" }) }, "解析し直せませんでした。");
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
          <span>{meal.placeKind === "home" ? "家" : `外食${meal.placeName ? `・${meal.placeName}` : ""}`}{meal.note ? `・${meal.note}` : ""}</span>
          <span className={`ml-status is-${meal.status}`}>{STATUS_LABEL[meal.status]}</span>
        </div>
        <div className="ml-card-kcal">
          {meal.items.length ? <><strong>{Math.round(totals.kcal)}</strong><span>kcal</span></> : null}
        </div>
      </header>

      {waiting ? <p className="dr-note">{meal.status === "pending" ? "Mac の解析を待っています(Mac が起きているとき、数分以内に進みます)。" : "解析しています…"}</p> : null}
      {meal.status === "failed" ? <p className="notice ml-notice is-error" role="alert">{meal.error || "解析できませんでした。"}</p> : null}

      {editable ? (
        <>
          <button type="button" className="ml-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? "閉じる" : `内容を見る・直す(${items.length}品)`}</button>
          {open ? (
            <div className="ml-edit">
              <ItemsTable items={items} disabled={busy} onChange={change} onRemove={remove} />
              <FoodSearch disabled={busy} onAdd={add} />
              <TotalsTable totals={totals} compact />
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
    onAdd({ id: `new-${crypto.randomUUID()}`, name: hit.name, nameTh: "", grams: 100, source: "manual", confidence: null, portionNote: "", per100: hit.per100, ingredients: [{ label: hit.name, grams: 100, foodCode: hit.foodCode }] });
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
        ) : <p className="dr-note">見つかりませんでした。成分表がまだ取り込まれていないかもしれません。</p>
      ) : null}
    </div>
  );
}
