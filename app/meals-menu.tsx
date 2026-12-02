"use client";

import { useEffect, useRef, useState } from "react";
import { pickTakenAt, readExif, type TakenAtSource } from "./lib/exif";
import { resizeToJpeg } from "./lib/image-resize";
import { MAX_PHOTOS, MEAL_TYPES, MEAL_TYPE_LABEL, defaultMealType, defaultPlaceKind, type MealType } from "./lib/meal-input";
import { bangkokLocal, bangkokLocalToIso, type CustomFoodView, type MealsModel, type MenuItemView, type MenuView } from "./lib/meal-model";
import type { HistoryItem } from "./lib/meal-stats";
import { NUTRIENTS, scaleNutrients, sumNutrients, type Nutrients } from "./lib/meal-nutrients";
import { Chips, CustomFoodForm, FoodPicker, MoreDetails, Panel, PlaceFields, TAKEN_AT_NOTE, errorOf, whenSummary, type FoodHit, type PlaceValue } from "./meals-parts";

/** マイメニュー(よく食べる食事の定番セット)と、料理(作り方の違いをまとめたもの)。
 *  記録タブでは、メニューを選んで、料理ごとに作り方を選び、その日のグラムだけ直して記録する(解析なし・すぐ確定)。
 *  メニュー・料理の作り方・直し方と、自分の食品(成分表に無いソース・調味料など)の登録は、メニュータブ。
 *  例: 料理「鶏むねの調理」= 「塩+料理酒」「塩麹のみ」… / セット「夜の定番」= 鶏むねの調理 + ブロッコリー + ご飯 + … */

const hourOf = (local: string) => Number(local.slice(11, 13));

const itemKcal = (item: Pick<MenuItemView, "grams" | "per100">) => (item.per100.kcal * item.grams) / 100;
const totalOf = (items: Pick<MenuItemView, "grams" | "per100">[]): Nutrients => sumNutrients(items.map((item) => scaleNutrients(item.per100, item.grams)));

/** 食材の1行: 名前・量(−10/＋10と直接入力)・kcal・外す */
const round1 = (value: number) => Math.round(value * 10) / 10;

/** 食材の1行: 名前・量・kcal・外す。量は、単位(例: 1房 = 20g)があれば個数(−1/＋1、直接入力)で、無ければ g(−10/＋10、直接入力)で直す。
 *  onUnit があれば(メニュー・料理の編集)、単位を設定する欄も出す */
export function IngredientRow({ item, disabled, onGrams, onRemove, onUnit }: { item: MenuItemView; disabled?: boolean; onGrams: (grams: number) => void; onRemove: () => void; onUnit?: (unit: MenuItemView["unit"]) => void }) {
  const unit = item.unit;
  const step = (delta: number) => onGrams(Math.max(unit ? unit.grams / 2 : 1, round1(item.grams + delta)));
  const count = unit ? round1(item.grams / unit.grams) : 0;
  return (
    <li className="ml-ing">
      <span className="ml-ing-name">{item.label}</span>
      {unit ? (
        <span className="ml-stepper">
          <button type="button" aria-label={`${item.label}を1${unit.name}減らす`} disabled={disabled || item.grams <= unit.grams / 2} onClick={() => step(-unit.grams)}>−</button>
          <input type="number" inputMode="decimal" aria-label={`${item.label}の個数(${unit.name})`} min={0.5} step={0.5} value={count} disabled={disabled}
            onChange={(event) => { const next = Number(event.target.value); if (Number.isFinite(next) && next > 0) onGrams(round1(next * unit.grams)); }} />
          <button type="button" aria-label={`${item.label}を1${unit.name}増やす`} disabled={disabled} onClick={() => step(unit.grams)}>＋</button>
          <span className="ml-ing-unit">{unit.name}<small>({item.grams}g)</small></span>
        </span>
      ) : (
        <span className="ml-stepper">
          <button type="button" aria-label={`${item.label}を10g減らす`} disabled={disabled || item.grams <= 10} onClick={() => step(-10)}>−</button>
          <input type="number" inputMode="decimal" aria-label={`${item.label}の量(g)`} min={1} max={5000} step={5} value={item.grams} disabled={disabled}
            onChange={(event) => { const grams = Number(event.target.value); if (Number.isFinite(grams) && grams > 0) onGrams(grams); }} />
          <button type="button" aria-label={`${item.label}を10g増やす`} disabled={disabled} onClick={() => step(10)}>＋</button>
          <span className="ml-ing-unit">g</span>
        </span>
      )}
      <span className="ml-ing-kcal">{Math.round(itemKcal(item))}<small>kcal</small></span>
      <button type="button" className="ml-ing-remove" aria-label={`${item.label}を外す`} disabled={disabled} onClick={onRemove}>✕</button>
      {onUnit ? <UnitEditor key={item.foodCode} item={item} disabled={disabled} onUnit={onUnit} /> : null}
    </li>
  );
}

/** 単位の設定(例: ブロッコリー 1房 = 20g)。個数で量を直せるようになる。空にすると、g に戻る */
function UnitEditor({ item, disabled, onUnit }: { item: MenuItemView; disabled?: boolean; onUnit: (unit: MenuItemView["unit"]) => void }) {
  const [name, setName] = useState(item.unit?.name ?? "");
  const [grams, setGrams] = useState(item.unit ? String(item.unit.grams) : "");
  const commit = (nextName: string, nextGrams: string) => {
    const value = Number(nextGrams);
    onUnit(nextName.trim() && value > 0 ? { name: nextName.trim().slice(0, 10), grams: value } : undefined);
  };
  return (
    <details className="ml-unit-edit">
      <summary>{item.unit ? `単位: 1${item.unit.name} = ${item.unit.grams}g` : "単位を設定(個数で量を直す)"}</summary>
      <span>1
        <input type="text" aria-label={`${item.label}の単位の名前`} placeholder="房・個・パック" value={name} maxLength={10} disabled={disabled} onChange={(event) => { setName(event.target.value); commit(event.target.value, grams); }} />
        = <input type="number" inputMode="decimal" aria-label={`${item.label}の単位あたりのグラム`} min={1} step="any" value={grams} disabled={disabled} onChange={(event) => { setGrams(event.target.value); commit(name, event.target.value); }} />g
      </span>
    </details>
  );
}

export function MacroLine({ totals }: { totals: Nutrients }) {
  const main = NUTRIENTS.filter((nutrient) => ["protein", "fat", "carbs", "salt"].includes(nutrient.key));
  return (
    <div className="ml-macro">
      <strong>{Math.round(totals.kcal)}<small> kcal</small></strong>
      {main.map((nutrient) => <span key={nutrient.key}>{nutrient.label} {totals[nutrient.key].toFixed(1)}g</span>)}
    </div>
  );
}

/** 単位があれば、送る本文に付ける */
const unitFields = (unit: MenuItemView["unit"]) => (unit ? { unitName: unit.name, unitGrams: unit.grams } : {});

const fromHit = (hit: FoodHit): MenuItemView => ({ foodCode: hit.foodCode, label: hit.name, grams: 100, per100: hit.per100! });

/* ───────── 記録タブ: メニューを選んで記録 ───────── */

type Row = MenuItemView & { key: string };

const withKeys = (items: MenuItemView[]): Row[] => items.map((item) => ({ ...item, key: crypto.randomUUID() }));

export function MenuRecorder({ model, onSaved, onOpenManager }: { model: MealsModel; onSaved: () => void; onOpenManager: () => void }) {
  const nowLocal = () => bangkokLocal(new Date());
  const [menuId, setMenuId] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [eatenAt, setEatenAt] = useState(nowLocal);
  const [mealType, setMealType] = useState<MealType>(() => defaultMealType(hourOf(nowLocal())));
  const [place, setPlace] = useState<PlaceValue>({ kind: "home", name: "", url: "", lat: null, lng: null });
  const [placeKey, setPlaceKey] = useState(0);
  const [note, setNote] = useState("");
  const [photos, setPhotos] = useState<{ blob: Blob; url: string; takenAt: Date; source: TakenAtSource }[]>([]);
  const [timeSource, setTimeSource] = useState<TakenAtSource | null>(null);
  // 食事の種類・場所を自分で選んだあとは、写真の時刻からの既定で上書きしない
  const typeTouched = useRef(false);
  const placeTouched = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // いまの時間帯の食事に合うメニューを先に出す(同じ中では、よく使う順)
  const hourType = defaultMealType(hourOf(eatenAt));
  const ordered = [...model.menus].sort((a, b) => Number(b.mealType === hourType) - Number(a.mealType === hourType));
  const menu = model.menus.find((entry) => entry.id === menuId) ?? null;
  const totals = totalOf(rows);

  function choose(next: MenuView) {
    const local = nowLocal();
    const type = next.mealType || defaultMealType(hourOf(local));
    setMenuId(next.id);
    setRows(withKeys(next.items));
    setEatenAt(local);
    setMealType(type);
    setPlace({ kind: defaultPlaceKind(type), name: "", url: "", lat: null, lng: null });
    setPlaceKey((key) => key + 1);
    setMessage(null);
    setTimeSource(null);
    typeTouched.current = false;
    placeTouched.current = false;
  }

  function reset() {
    photos.forEach((photo) => URL.revokeObjectURL(photo.url));
    setMenuId(null);
    setRows([]);
    setPhotos([]);
    setNote("");
    setTimeSource(null);
  }

  async function pickPhotos(files: FileList | null) {
    if (!files?.length) return;
    const next: { blob: Blob; url: string; takenAt: Date; source: TakenAtSource }[] = [];
    const now = new Date();
    for (const file of [...files].slice(0, Math.max(0, MAX_PHOTOS - photos.length))) {
      try {
        // 食べた時刻は、写真の撮影時刻(EXIF)→ ファイルの日時 → いま、の順(写真で記録する画面と同じ)
        const taken = pickTakenAt(readExif(await file.arrayBuffer()).takenAt, file.lastModified || null, now);
        const blob = await resizeToJpeg(file);
        next.push({ blob, url: URL.createObjectURL(blob), takenAt: taken.at, source: taken.source });
      } catch (error) {
        setMessage({ kind: "error", text: error instanceof Error ? error.message : "写真を読み込めませんでした。" });
      }
    }
    if (input.current) input.current.value = "";
    if (!next.length) return;
    const all = [...photos, ...next];
    const rank = (source: TakenAtSource) => (source === "exif" ? 0 : source === "file" ? 1 : 2);
    const best = [...all].sort((a, b) => rank(a.source) - rank(b.source) || a.takenAt.getTime() - b.takenAt.getTime())[0];
    const local = bangkokLocal(best.takenAt);
    setEatenAt(local);
    setTimeSource(best.source);
    const type = menu?.mealType || defaultMealType(hourOf(local));
    if (!typeTouched.current) setMealType(type);
    if (!placeTouched.current) setPlace((current) => ({ ...current, kind: defaultPlaceKind(typeTouched.current ? mealType : type) }));
    setPhotos(all);
  }

  async function submit() {
    if (!menu || !rows.length || busy) return;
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
      form.set("menuId", menu.id);
      form.set("menuItems", JSON.stringify(rows.map((row) => ({ foodCode: row.foodCode, label: row.label, grams: row.grams }))));
      photos.forEach((photo, index) => form.append("photo", photo.blob, `meal-${index + 1}.jpg`));
      const response = await fetch("/api/meals", { method: "POST", body: form });
      if (!response.ok) {
        setMessage({ kind: "error", text: await errorOf(response, "保存できませんでした。時間をおいてもう一度試してください。") });
        return;
      }
      const kcal = Math.round(totals.kcal);
      reset();
      setMessage({ kind: "ok", text: `「${menu.name}」を ${kcal}kcal で記録しました。` });
      onSaved();
    } catch {
      setMessage({ kind: "error", text: "保存できませんでした。通信を確かめてください。" });
    } finally {
      setBusy(false);
    }
  }

  const setGrams = (key: string, grams: number) => setRows((current) => current.map((row) => (row.key === key ? { ...row, grams } : row)));
  const removeRow = (key: string) => setRows((current) => current.filter((row) => row.key !== key));

  return (
    <Panel title="マイメニューで記録" sub="よく食べる食事を選んで、今日の量だけ直す(写真は任意・解析なしですぐ確定)">
      <div className="ml-form">
        {model.menus.length ? (
          <div className="ml-menu-chips" role="group" aria-label="マイメニュー">
            {ordered.map((entry) => (
              <button key={entry.id} type="button" className={entry.id === menuId ? "is-current" : undefined} aria-pressed={entry.id === menuId} disabled={busy} onClick={() => choose(entry)}>
                {entry.name}{entry.mealType ? <small>{MEAL_TYPE_LABEL[entry.mealType]}</small> : null}
              </button>
            ))}
            <button type="button" className="ml-menu-new" onClick={onOpenManager}>＋ メニューを作る</button>
          </div>
        ) : (
          <p className="dr-note">よく食べる食事(例: 夜の定番)を登録しておくと、選ぶだけで記録できます。<button type="button" className="ml-toggle" onClick={onOpenManager}>メニューを作る</button></p>
        )}

        {menu ? (
          <>
            <ul className="ml-ings" aria-label={`${menu.name}の食材`}>
              {rows.map((row) => (
                <IngredientRow key={row.key} item={row} disabled={busy} onGrams={(grams) => setGrams(row.key, grams)} onRemove={() => removeRow(row.key)} />
              ))}
            </ul>
            {!rows.length ? <p className="dr-note">食材が無くなりました。下から足すか、メニューを選び直してください。</p> : null}
            <FoodPicker disabled={busy} onPick={(hit) => setRows((current) => [...current, { ...fromHit(hit), key: crypto.randomUUID() }])} placeholder="今日だけ足すもの(例: ゆで卵)" />
            <MacroLine totals={totals} />

            <MoreDetails summary={whenSummary(eatenAt, mealType, place)}>
              <section className="ml-section" aria-label="いつ">
                <h3>いつ</h3>
                <div className="ml-when">
                  <input type="datetime-local" aria-label="食べた時刻(バンコク時間)" value={eatenAt} disabled={busy} onChange={(event) => { setEatenAt(event.target.value); setTimeSource(null); }} />
                  <span className="ml-tz">バンコク時間</span>
                </div>
                {timeSource ? <p className={`ml-time-note is-${timeSource}`}>{TAKEN_AT_NOTE[timeSource]}</p> : null}
                <Chips label="食事の種類" value={mealType} disabled={busy} options={MEAL_TYPES.map((type) => ({ value: type, label: MEAL_TYPE_LABEL[type] }))} onChange={(type) => { typeTouched.current = true; setMealType(type); }} />
              </section>
              <section className="ml-section" aria-label="どこで">
                <h3>どこで</h3>
                <PlaceFields key={placeKey} idPrefix="menu" value={place} recent={model.recentPlaces} disabled={busy} onChange={(next) => { placeTouched.current = true; setPlace(next); }} />
              </section>
              <section className="ml-section" aria-label="写真とメモ">
                <h3>写真・メモ(任意)</h3>
                <div className="ml-photos">
                  {photos.map((photo, index) => (
                    <div key={photo.url} className="ml-photo">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photo.url} alt={`写真${index + 1}`} />
                      <button type="button" aria-label={`写真${index + 1}を外す`} disabled={busy} onClick={() => setPhotos((current) => { URL.revokeObjectURL(current[index].url); return current.filter((_, at) => at !== index); })}>×</button>
                    </div>
                  ))}
                  {photos.length < MAX_PHOTOS ? <label className="ml-add-photo"><span aria-hidden="true">＋</span>写真<input ref={input} type="file" accept="image/*" multiple disabled={busy} onChange={(event) => void pickPhotos(event.target.files)} /></label> : null}
                </div>
                <input type="text" aria-label="メモ" value={note} maxLength={300} placeholder="メモ(例: 今日は鶏むねが小さめ)" disabled={busy} onChange={(event) => setNote(event.target.value)} />
              </section>
            </MoreDetails>
            {message ? <p className={message.kind === "error" ? "notice ml-notice is-error" : "notice ml-notice"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
            <button type="button" className="add-button ml-submit" disabled={busy || !rows.length} onClick={() => void submit()}>{busy ? "保存中…" : `この内容で記録する(${Math.round(totals.kcal)}kcal)`}</button>
          </>
        ) : message ? <p className={message.kind === "error" ? "notice ml-notice is-error" : "notice ml-notice"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
      </div>
    </Panel>
  );
}

/* ───────── メニュータブ: メニュー・自分の食品の管理 ───────── */

type MenuEditing = { id: string | null; name: string; mealType: MealType | ""; items: MenuItemView[] };

async function send(method: string, url: string, body: unknown, fallback: string): Promise<string | null> {
  try {
    const response = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return response.ok ? null : await errorOf(response, fallback);
  } catch {
    return "通信できませんでした。通信を確かめてください。";
  }
}

export function MenuManager({ model, onChanged }: { model: MealsModel; onChanged: () => void }) {
  const [editing, setEditing] = useState<MenuEditing | null>(null);
  const [editingFood, setEditingFood] = useState<CustomFoodView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(task: () => Promise<string | null>, done: () => void) {
    setBusy(true);
    setError("");
    const failure = await task();
    setBusy(false);
    if (failure) setError(failure);
    else {
      done();
      onChanged();
    }
  }

  const saveMenu = () => editing && run(() => send(editing.id ? "PUT" : "POST", editing.id ? `/api/meals/menus/${editing.id}` : "/api/meals/menus", {
    name: editing.name, mealType: editing.mealType,
    items: editing.items.map((item) => ({ foodCode: item.foodCode, label: item.label, grams: item.grams, ...unitFields(item.unit) })),
  }, "保存できませんでした。"), () => setEditing(null));

  const removeMenu = (menu: MenuView) => {
    if (window.confirm(`メニュー「${menu.name}」を消します。これまでの食事の記録は残ります。`)) void run(() => send("DELETE", `/api/meals/menus/${menu.id}`, undefined, "消せませんでした。"), () => {});
  };
  return (
    <div className="dr-stack">
      <Panel title="マイメニュー" sub="よく食べる食事の定番セット。食材と量を並べる。記録のときに、食材ごとに量を直せる">
        <div className="ml-form">
          {model.menus.length ? (
            <ul className="ml-menu-list">
              {model.menus.map((menu) => {
                return (
                  <li key={menu.id}>
                    <div>
                      <strong>{menu.name}</strong>
                      <span>{menu.mealType ? MEAL_TYPE_LABEL[menu.mealType] : "どの食事でも"}・{menu.items.length}品・{Math.round(totalOf(menu.items).kcal)}kcal{menu.useCount ? `・${menu.useCount}回` : ""}</span>
                      <small>{menu.items.map((item) => `${item.label} ${item.grams}g`).join("、")}</small>
                    </div>
                    <span className="ml-menu-actions">
                      <button type="button" className="table-action" disabled={busy} onClick={() => setEditing({ id: menu.id, name: menu.name, mealType: menu.mealType, items: menu.items.map((item) => ({ ...item })) })}>直す</button>
                      <button type="button" className="table-action" aria-label={`${menu.name}を複製`} disabled={busy} onClick={() => setEditing({ id: null, name: `${menu.name}(コピー)`.slice(0, 60), mealType: menu.mealType, items: menu.items.map((item) => ({ ...item })) })}>複製</button>
                      <button type="button" className="table-action danger" disabled={busy} onClick={() => removeMenu(menu)}>消す</button>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : <p className="dr-note">まだメニューがありません。下の「新しいメニュー」から作ります。確定した食事のカードの「マイメニューに保存」からも作れます。</p>}
          {!editing ? <button type="button" className="add-button" onClick={() => setEditing({ id: null, name: "", mealType: "", items: [] })}>＋ 新しいメニュー</button> : null}
        </div>
      </Panel>

      {editing ? (
        <Panel title={editing.id ? "メニューを直す" : "新しいメニュー"}>
          <div className="ml-form">
            <label className="ml-field">名前
              <input type="text" value={editing.name} maxLength={60} placeholder="例: 夜の定番" disabled={busy} onChange={(event) => setEditing({ ...editing, name: event.target.value })} />
            </label>
            <div className="ml-field">主に食べる食事
              <Chips label="主に食べる食事" value={editing.mealType === "" ? "" : editing.mealType} disabled={busy}
                options={[{ value: "" as MealType | "", label: "どれでも" }, ...MEAL_TYPES.map((type) => ({ value: type as MealType | "", label: MEAL_TYPE_LABEL[type] }))]}
                onChange={(mealType) => setEditing({ ...editing, mealType })} />
            </div>
            <ul className="ml-ings" aria-label="メニューの中身">
              {editing.items.map((item, index) => (
                <IngredientRow key={`${item.foodCode}-${index}`} item={item} disabled={busy}
                  onGrams={(grams) => setEditing({ ...editing, items: editing.items.map((entry, at) => (at === index ? { ...entry, grams } : entry)) })}
                  onUnit={(unit) => setEditing({ ...editing, items: editing.items.map((entry, at) => (at === index ? { ...entry, unit } : entry)) })}
                  onRemove={() => setEditing({ ...editing, items: editing.items.filter((_, at) => at !== index) })} />
              ))}
            </ul>
            <HistoryParts mealType={editing.mealType} chosen={editing.items} disabled={busy} onPick={(parts) => setEditing({ ...editing, items: [...editing.items, ...parts] })} />
            <FoodPicker disabled={busy} onPick={(hit) => setEditing({ ...editing, items: [...editing.items, fromHit(hit)] })} placeholder="食材を探す(例: ブロッコリー、納豆)" />
            {editing.items.length ? <MacroLine totals={totalOf(editing.items)} /> : null}
            {error ? <p className="notice ml-notice is-error" role="alert">{error}</p> : null}
            <div className="ml-actions">
              <button type="button" className="add-button" disabled={busy || !editing.name.trim() || !editing.items.length} onClick={() => void saveMenu()}>{busy ? "保存中…" : "保存する"}</button>
              <button type="button" className="cancel-button" disabled={busy} onClick={() => { setEditing(null); setError(""); }}>やめる</button>
            </div>
          </div>
        </Panel>
      ) : null}

      <Panel title="自分の食品" sub="成分表に無いソース・調味料・包装の食品。栄養表示の値から足す">
        <div className="ml-form">
          {model.customFoods.length ? (
            <ul className="ml-menu-list">
              {model.customFoods.map((food) => (
                <li key={food.foodCode}>
                  <div>
                    <strong>{food.name}</strong>
                    <span>100gあたり {Math.round(food.per100.kcal)}kcal・塩分 {food.per100.salt.toFixed(1)}g</span>
                    {food.note ? <small>{food.note}</small> : null}
                  </div>
                  <span className="ml-menu-actions"><button type="button" className="table-action" onClick={() => setEditingFood(editingFood?.foodCode === food.foodCode ? null : food)}>{editingFood?.foodCode === food.foodCode ? "閉じる" : "直す"}</button></span>
                  {editingFood?.foodCode === food.foodCode ? <div className="ml-menu-edit"><CustomFoodForm existing={food} onCreated={() => { setEditingFood(null); onChanged(); }} /></div> : null}
                </li>
              ))}
            </ul>
          ) : <p className="dr-note">まだありません。下から足します。</p>}
          <NewCustomFood onCreated={onChanged} />
        </div>
      </Panel>
    </div>
  );
}

/** 過去に記録した品目(写真で解析した料理も)を選んで、食材に分けてメニューに足す。条件は「履歴・検索で記録」と同じ(検索語があれば食事の種類を問わない) */
function HistoryParts({ mealType, chosen, disabled, onPick }: { mealType: MealType | ""; chosen: MenuItemView[]; disabled?: boolean; onPick: (parts: MenuItemView[]) => void }) {
  const [term, setTerm] = useState("");
  const [history, setHistory] = useState<HistoryItem[] | null>(null);
  const query = term.trim();

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/meals/history?parts=1&mealType=${query ? "" : mealType}&q=${encodeURIComponent(query)}`);
        const body = await response.json().catch(() => null) as { items?: HistoryItem[] } | null;
        if (!cancelled) setHistory(response.ok ? body?.items ?? [] : []);
      } catch {
        if (!cancelled) setHistory([]);
      }
    }, query ? 300 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [mealType, query]);

  const has = (part: MenuItemView) => chosen.some((item) => item.foodCode === part.foodCode && item.label === part.label);

  return (
    <>
      <h3 className="mp-subhead">履歴から選ぶ(過去60日)</h3>
      <input type="search" className="ml-memo-line" aria-label="履歴を探して足す" placeholder="履歴を探す(例: 鯖)" value={term} disabled={disabled} onChange={(event) => setTerm(event.target.value)} />
      {history === null ? <p className="dr-note">読み込み中…</p> : history.length ? (
        <ul className="mp-history" aria-label="足せる履歴">
          {history.map((item) => {
            const parts = item.parts ?? [];
            const picked = parts.length > 0 && parts.every(has);
            return (
              <li key={item.itemId}>
                <button type="button" disabled={disabled || picked || !parts.length} aria-pressed={picked} aria-label={`${item.name}を${picked ? "追加済み" : "メニューに足す"}`} onClick={() => onPick(parts)}>
                  <span className="mp-name">{item.name}<small>{parts.length ? `${Math.round(item.grams)}g・食材${parts.length}つ` : "食材の内訳が無いので足せません"}</small></span>
                  <span className="mp-kcal">{Math.round((item.per100.kcal * item.grams) / 100)}<small>kcal</small></span>
                  <span className="mp-add" aria-hidden="true">{picked ? "✓" : "＋"}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : <p className="dr-note">履歴に見つかりませんでした。下の成分表から探せます。</p>}
    </>
  );
}

function NewCustomFood({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="ml-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? "閉じる" : "＋ 自分の食品を足す"}</button>
      {open ? <CustomFoodForm onCreated={() => { setOpen(false); onCreated(); }} /> : null}
    </>
  );
}
