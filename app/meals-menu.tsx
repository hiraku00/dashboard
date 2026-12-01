"use client";

import { useRef, useState } from "react";
import { resizeToJpeg } from "./lib/image-resize";
import { MAX_PHOTOS, MEAL_TYPES, MEAL_TYPE_LABEL, defaultMealType, defaultPlaceKind, type MealType } from "./lib/meal-input";
import { bangkokLocal, bangkokLocalToIso, type CustomFoodView, type MealsModel, type MenuItemView, type MenuView } from "./lib/meal-model";
import { NUTRIENTS, scaleNutrients, sumNutrients, type Nutrients } from "./lib/meal-nutrients";
import { Chips, CustomFoodForm, FoodPicker, Panel, PlaceFields, errorOf, type FoodHit, type PlaceValue } from "./meals-parts";

/** マイメニュー(よく食べる食事の定番セット)。記録タブでは、メニューを選んで、その日のグラムだけ直して記録する(解析なし・すぐ確定)。
 *  メニューの作り方・直し方と、自分の食品(成分表に無いソース・調味料など)の登録は、メニュータブ。 */

const hourOf = (local: string) => Number(local.slice(11, 13));

const itemKcal = (item: Pick<MenuItemView, "grams" | "per100">) => (item.per100.kcal * item.grams) / 100;
const totalOf = (items: Pick<MenuItemView, "grams" | "per100">[]): Nutrients => sumNutrients(items.map((item) => scaleNutrients(item.per100, item.grams)));

/** 食材の1行: 名前・量(−10/＋10と直接入力)・kcal・外す */
function IngredientRow({ item, disabled, onGrams, onRemove }: { item: MenuItemView; disabled?: boolean; onGrams: (grams: number) => void; onRemove: () => void }) {
  const step = (delta: number) => onGrams(Math.max(1, Math.round((item.grams + delta) * 10) / 10));
  return (
    <li className="ml-ing">
      <span className="ml-ing-name">{item.label}</span>
      <span className="ml-stepper">
        <button type="button" aria-label={`${item.label}を10g減らす`} disabled={disabled || item.grams <= 10} onClick={() => step(-10)}>−</button>
        <input type="number" inputMode="decimal" aria-label={`${item.label}の量(g)`} min={1} max={5000} step={5} value={item.grams} disabled={disabled}
          onChange={(event) => { const grams = Number(event.target.value); if (Number.isFinite(grams) && grams > 0) onGrams(grams); }} />
        <button type="button" aria-label={`${item.label}を10g増やす`} disabled={disabled} onClick={() => step(10)}>＋</button>
        <span className="ml-ing-unit">g</span>
      </span>
      <span className="ml-ing-kcal">{Math.round(itemKcal(item))}<small>kcal</small></span>
      <button type="button" className="ml-ing-remove" aria-label={`${item.label}を外す`} disabled={disabled} onClick={onRemove}>✕</button>
    </li>
  );
}

function MacroLine({ totals }: { totals: Nutrients }) {
  const main = NUTRIENTS.filter((nutrient) => ["protein", "fat", "carbs", "salt"].includes(nutrient.key));
  return (
    <div className="ml-macro">
      <strong>{Math.round(totals.kcal)}<small> kcal</small></strong>
      {main.map((nutrient) => <span key={nutrient.key}>{nutrient.label} {totals[nutrient.key].toFixed(1)}g</span>)}
    </div>
  );
}

const fromHit = (hit: FoodHit): MenuItemView => ({ foodCode: hit.foodCode, label: hit.name, grams: 100, per100: hit.per100! });

/* ───────── 記録タブ: メニューを選んで記録 ───────── */

export function MenuRecorder({ model, onSaved, onOpenManager }: { model: MealsModel; onSaved: () => void; onOpenManager: () => void }) {
  const nowLocal = () => bangkokLocal(new Date());
  const [menuId, setMenuId] = useState<string | null>(null);
  const [items, setItems] = useState<MenuItemView[]>([]);
  const [eatenAt, setEatenAt] = useState(nowLocal);
  const [mealType, setMealType] = useState<MealType>(() => defaultMealType(hourOf(nowLocal())));
  const [place, setPlace] = useState<PlaceValue>({ kind: "home", name: "", url: "", lat: null, lng: null });
  const [placeKey, setPlaceKey] = useState(0);
  const [note, setNote] = useState("");
  const [photos, setPhotos] = useState<{ blob: Blob; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // いまの時間帯の食事に合うメニューを先に出す(同じ中では、よく使う順)
  const hourType = defaultMealType(hourOf(eatenAt));
  const ordered = [...model.menus].sort((a, b) => Number(b.mealType === hourType) - Number(a.mealType === hourType));
  const menu = model.menus.find((entry) => entry.id === menuId) ?? null;
  const totals = totalOf(items);

  function choose(next: MenuView) {
    const local = nowLocal();
    const type = next.mealType || defaultMealType(hourOf(local));
    setMenuId(next.id);
    setItems(next.items.map((item) => ({ ...item })));
    setEatenAt(local);
    setMealType(type);
    setPlace({ kind: defaultPlaceKind(type), name: "", url: "", lat: null, lng: null });
    setPlaceKey((key) => key + 1);
    setMessage(null);
  }

  function reset() {
    photos.forEach((photo) => URL.revokeObjectURL(photo.url));
    setMenuId(null);
    setItems([]);
    setPhotos([]);
    setNote("");
  }

  async function pickPhotos(files: FileList | null) {
    if (!files?.length) return;
    const next: { blob: Blob; url: string }[] = [];
    for (const file of [...files].slice(0, Math.max(0, MAX_PHOTOS - photos.length))) {
      try {
        const blob = await resizeToJpeg(file);
        next.push({ blob, url: URL.createObjectURL(blob) });
      } catch (error) {
        setMessage({ kind: "error", text: error instanceof Error ? error.message : "写真を読み込めませんでした。" });
      }
    }
    if (input.current) input.current.value = "";
    setPhotos((current) => [...current, ...next]);
  }

  async function submit() {
    if (!menu || !items.length || busy) return;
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
      form.set("menuItems", JSON.stringify(items.map((item) => ({ foodCode: item.foodCode, label: item.label, grams: item.grams }))));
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
              {items.map((item, index) => (
                <IngredientRow key={`${item.foodCode}-${index}`} item={item} disabled={busy}
                  onGrams={(grams) => setItems((current) => current.map((entry, at) => (at === index ? { ...entry, grams } : entry)))}
                  onRemove={() => setItems((current) => current.filter((_, at) => at !== index))} />
              ))}
            </ul>
            {!items.length ? <p className="dr-note">食材が無くなりました。下から足すか、メニューを選び直してください。</p> : null}
            <FoodPicker disabled={busy} onPick={(hit) => setItems((current) => [...current, fromHit(hit)])} placeholder="今日だけ足すもの(例: ゆで卵)" />
            <MacroLine totals={totals} />

            <section className="ml-section" aria-label="いつ">
              <h3>いつ</h3>
              <div className="ml-when">
                <input type="datetime-local" aria-label="食べた時刻(バンコク時間)" value={eatenAt} disabled={busy} onChange={(event) => setEatenAt(event.target.value)} />
                <span className="ml-tz">バンコク時間</span>
              </div>
              <Chips label="食事の種類" value={mealType} disabled={busy} options={MEAL_TYPES.map((type) => ({ value: type, label: MEAL_TYPE_LABEL[type] }))} onChange={setMealType} />
            </section>
            <section className="ml-section" aria-label="どこで">
              <h3>どこで</h3>
              <PlaceFields key={placeKey} idPrefix="menu" value={place} recent={model.recentPlaces} disabled={busy} onChange={setPlace} />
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
            {message ? <p className={message.kind === "error" ? "notice ml-notice is-error" : "notice ml-notice"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
            <button type="button" className="add-button ml-submit" disabled={busy || !items.length} onClick={() => void submit()}>{busy ? "保存中…" : `この内容で記録する(${Math.round(totals.kcal)}kcal)`}</button>
          </>
        ) : message ? <p className={message.kind === "error" ? "notice ml-notice is-error" : "notice ml-notice"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
      </div>
    </Panel>
  );
}

/* ───────── メニュータブ: メニューと自分の食品の管理 ───────── */

type Editing = { id: string | null; name: string; mealType: MealType | ""; items: MenuItemView[] };

export function MenuManager({ model, onChanged }: { model: MealsModel; onChanged: () => void }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [editingFood, setEditingFood] = useState<CustomFoodView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (!editing) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(editing.id ? `/api/meals/menus/${editing.id}` : "/api/meals/menus", {
        method: editing.id ? "PUT" : "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: editing.name, mealType: editing.mealType, items: editing.items.map((item) => ({ foodCode: item.foodCode, label: item.label, grams: item.grams })) }),
      });
      if (!response.ok) {
        setError(await errorOf(response, "保存できませんでした。"));
        return;
      }
      setEditing(null);
      onChanged();
    } catch {
      setError("通信できませんでした。通信を確かめてください。");
    } finally {
      setBusy(false);
    }
  }

  async function remove(menu: MenuView) {
    if (!window.confirm(`メニュー「${menu.name}」を消します。これまでの食事の記録は残ります。`)) return;
    setBusy(true);
    try {
      await fetch(`/api/meals/menus/${menu.id}`, { method: "DELETE" });
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dr-stack">
      <Panel title="マイメニュー" sub="よく食べる食事の定番セット。食材とグラムを登録しておく(グラムは記録のときに直せる)">
        <div className="ml-form">
          {model.menus.length ? (
            <ul className="ml-menu-list">
              {model.menus.map((menu) => (
                <li key={menu.id}>
                  <div>
                    <strong>{menu.name}</strong>
                    <span>{menu.mealType ? MEAL_TYPE_LABEL[menu.mealType] : "どの食事でも"}・{menu.items.length}品・{Math.round(totalOf(menu.items).kcal)}kcal{menu.useCount ? `・${menu.useCount}回` : ""}</span>
                    <small>{menu.items.map((item) => `${item.label} ${item.grams}g`).join("、")}</small>
                  </div>
                  <span className="ml-menu-actions">
                    <button type="button" className="table-action" disabled={busy} onClick={() => setEditing({ id: menu.id, name: menu.name, mealType: menu.mealType, items: menu.items.map((item) => ({ ...item })) })}>直す</button>
                    <button type="button" className="table-action danger" disabled={busy} onClick={() => void remove(menu)}>消す</button>
                  </span>
                </li>
              ))}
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
            <ul className="ml-ings" aria-label="食材">
              {editing.items.map((item, index) => (
                <IngredientRow key={`${item.foodCode}-${index}`} item={item} disabled={busy}
                  onGrams={(grams) => setEditing({ ...editing, items: editing.items.map((entry, at) => (at === index ? { ...entry, grams } : entry)) })}
                  onRemove={() => setEditing({ ...editing, items: editing.items.filter((_, at) => at !== index) })} />
              ))}
            </ul>
            <FoodPicker disabled={busy} onPick={(hit) => setEditing({ ...editing, items: [...editing.items, fromHit(hit)] })} placeholder="食材を探す(例: 鶏むね、ブロッコリー、納豆)" />
            {editing.items.length ? <MacroLine totals={totalOf(editing.items)} /> : null}
            {error ? <p className="notice ml-notice is-error" role="alert">{error}</p> : null}
            <div className="ml-actions">
              <button type="button" className="add-button" disabled={busy || !editing.name.trim() || !editing.items.length} onClick={() => void save()}>{busy ? "保存中…" : "保存する"}</button>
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

function NewCustomFood({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="ml-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? "閉じる" : "＋ 自分の食品を足す"}</button>
      {open ? <CustomFoodForm onCreated={() => { setOpen(false); onCreated(); }} /> : null}
    </>
  );
}
