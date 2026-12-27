"use client";

import { useEffect, useRef, useState } from "react";
import type { TakenAtSource } from "./lib/exif";
import { MEAL_TYPES, MEAL_TYPE_LABEL, defaultMealType, defaultPlaceKind, type MealType } from "./lib/meal-input";
import { type MealsModel, type MenuItemView, type MenuView } from "./lib/meal-model";
import { mealLocal, mealLocalToIso, mealZoneLabel } from "./lib/meal-time";
import type { HistoryItem } from "./lib/meal-stats";
import { scaleNutrients, sumNutrients } from "./lib/meal-nutrients";
import { Chips, FoodPicker, MoreDetails, Panel, PlaceFields, TAKEN_AT_NOTE, errorOf, whenSummary, type FoodHit, type PlaceValue } from "./meals-parts";
import { IngredientRow, MacroLine } from "./meals-menu";
import { AttachedPhotos, useAttachedPhotos } from "./meals-photos";

/** 履歴・検索から記録する(docs/meal-next-design.md §6)。過去60日によく食べた品目か、成分表の食品を選び、量だけ直して記録する(解析なし・すぐ確定)。
 *  過去の品目は、その栄養値をサーバーが読み直す(画面からは、品目の id と量だけを送る)。 */

const hourOf = (local: string) => Number(local.slice(11, 13));

type Pick = { kind: "food"; foodCode: string } | { kind: "past"; itemId: string };
type Row = MenuItemView & { key: string; pick: Pick };

export function PickRecorder({ model, onSaved, presetType, presetDay }: { model: MealsModel; onSaved: () => void; presetType?: MealType; presetDay?: string }) {
  const nowLocal = () => {
    const now = mealLocal(new Date());
    return presetDay && presetDay !== now.slice(0, 10) ? `${presetDay}T12:00` : now;
  };
  const [eatenAt, setEatenAt] = useState(nowLocal);
  const [mealType, setMealType] = useState<MealType>(() => presetType ?? defaultMealType(hourOf(nowLocal())));
  const [place, setPlace] = useState<PlaceValue>(() => ({ kind: defaultPlaceKind(presetType ?? defaultMealType(hourOf(nowLocal()))), name: "", url: "", lat: null, lng: null }));
  const [placeKey] = useState(0);
  const [note, setNote] = useState("");
  const [term, setTerm] = useState("");
  const [history, setHistory] = useState<HistoryItem[] | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const cache = useRef(new Map<string, HistoryItem[]>());
  const placeTouched = useRef(false);
  // 食事の種類を自分で選んだ(日別から指定して来た)あとは、写真の時刻からの既定で上書きしない
  const typeTouched = useRef(Boolean(presetType));
  const [timeSource, setTimeSource] = useState<TakenAtSource | null>(null);
  const attached = useAttachedPhotos({
    onTakenAt: (takenAt, source) => {
      // 写真に時刻が無いときは、いまの値(日別で選んだ日)を変えない
      if (source === "now") return;
      const local = mealLocal(takenAt);
      setEatenAt(local);
      setTimeSource(source);
      if (!typeTouched.current) changeType(defaultMealType(hourOf(local)));
    },
    onError: (text) => setMessage({ kind: "error", text }),
  });

  // 履歴は、食事の種類か検索語を変えて300ms待ってから読む(同じ条件は覚えておく)
  useEffect(() => {
    const query = term.trim();
    const cacheKey = `${query ? "" : mealType}|${query}`;
    const cached = cache.current.get(cacheKey);
    if (cached) { setHistory(cached); return; }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/meals/history?mealType=${query ? "" : mealType}&q=${encodeURIComponent(query)}`);
        const body = await response.json().catch(() => null) as { items?: HistoryItem[] } | null;
        const items = response.ok ? body?.items ?? [] : [];
        cache.current.set(cacheKey, items);
        if (!cancelled) setHistory(items);
      } catch {
        if (!cancelled) setHistory([]);
      }
    }, query ? 300 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [mealType, term]);

  const totals = sumNutrients(rows.map((row) => scaleNutrients(row.per100, row.grams)));
  const has = (pick: Pick) => rows.some((row) => (pick.kind === "past" && row.pick.kind === "past" ? row.pick.itemId === pick.itemId : pick.kind === "food" && row.pick.kind === "food" && row.pick.foodCode === pick.foodCode));
  const addPast = (item: HistoryItem) => {
    const pick: Pick = { kind: "past", itemId: item.itemId };
    if (has(pick)) return;
    setRows((current) => [...current, { foodCode: "", label: item.name, grams: item.grams, per100: item.per100, key: crypto.randomUUID(), pick }]);
  };
  // 検索語がマイメニューの名前に当たったら、そのメニューを先頭に出す(押すと、全食材をまとめて足す)
  const matchedMenus = term.trim() ? model.menus.filter((menu) => menu.name.toLowerCase().includes(term.trim().toLowerCase())) : [];
  const addMenu = (menu: MenuView) => {
    setRows((current) => [
      ...current,
      ...menu.items
        .filter((item) => !current.some((row) => row.pick.kind === "food" && row.pick.foodCode === item.foodCode))
        .map((item): Row => ({ ...item, key: crypto.randomUUID(), pick: { kind: "food", foodCode: item.foodCode } })),
    ]);
  };
  const addFood = (hit: FoodHit) => {
    if (!hit.per100) return;
    setRows((current) => [...current, { foodCode: hit.foodCode, label: hit.name, grams: 100, per100: hit.per100!, key: crypto.randomUUID(), pick: { kind: "food", foodCode: hit.foodCode } }]);
  };

  function changeType(type: MealType) {
    setMealType(type);
    if (!placeTouched.current) setPlace((current) => ({ ...current, kind: defaultPlaceKind(type) }));
  }

  async function submit() {
    if (!rows.length || busy) return;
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
      form.set("pickedItems", JSON.stringify(rows.map((row) => (row.pick.kind === "past" ? { kind: "past", itemId: row.pick.itemId, grams: row.grams } : { kind: "food", foodCode: row.pick.foodCode, label: row.label, grams: row.grams }))));
      attached.appendTo(form);
      const response = await fetch("/api/meals", { method: "POST", body: form });
      if (!response.ok) { setMessage({ kind: "error", text: await errorOf(response, "保存できませんでした。時間をおいてもう一度試してください。") }); return; }
      const kcal = Math.round(totals.kcal);
      setRows([]);
      setNote("");
      attached.clear();
      setTimeSource(null);
      typeTouched.current = Boolean(presetType);
      cache.current.clear();
      setEatenAt(nowLocal());
      setMessage({ kind: "ok", text: `${rows.length}品を ${kcal}kcal で記録しました。` });
      onSaved();
    } catch {
      setMessage({ kind: "error", text: "保存できませんでした。通信を確かめてください。" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="履歴・検索で記録" sub="前に食べた物や成分表から選んで、量だけ直す(解析なし・すぐ確定)">
      <div className="ml-form">
        <Chips label="食事の種類" value={mealType} disabled={busy} options={MEAL_TYPES.map((type) => ({ value: type, label: MEAL_TYPE_LABEL[type] }))} onChange={(type) => { typeTouched.current = true; changeType(type); }} />
        <input type="search" className="ml-memo-line" aria-label="履歴を探す" placeholder="履歴を探す(例: ガパオ)。空なら、この食事によく食べる物" value={term} disabled={busy} onChange={(event) => setTerm(event.target.value)} />
        {matchedMenus.length ? (
          <>
            <h3 className="mp-subhead">マイメニュー</h3>
            <ul className="mp-history" aria-label="マイメニュー">
              {matchedMenus.map((menu) => (
                <li key={menu.id}>
                  <button type="button" disabled={busy} aria-label={`${menu.name}の${menu.items.length}品をまとめて足す`} onClick={() => addMenu(menu)}>
                    <span className="mp-name">{menu.name}<small>{menu.items.length}品をまとめて足す</small></span>
                    <span className="mp-kcal">{Math.round(menu.items.reduce((sum, item) => sum + (item.per100.kcal * item.grams) / 100, 0))}<small>kcal</small></span>
                    <span className="mp-add" aria-hidden="true">＋</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <h3 className="mp-subhead">{term.trim() ? "履歴(過去60日)" : `よく食べる物(${MEAL_TYPE_LABEL[mealType]}・過去60日)`}</h3>
        {history === null ? <p className="dr-note">読み込み中…</p> : history.length ? (
          <ul className="mp-history" aria-label="履歴">
            {history.map((item) => {
              const picked = has({ kind: "past", itemId: item.itemId });
              return (
                <li key={item.itemId}>
                  <button type="button" disabled={busy || picked} aria-pressed={picked} aria-label={`${item.name}を${picked ? "選択済み" : "選ぶ"}`} onClick={() => addPast(item)}>
                    <span className="mp-name">{item.name}<small>{Math.round(item.grams)}g・{item.count}回</small></span>
                    <span className="mp-kcal">{Math.round((item.per100.kcal * item.grams) / 100)}<small>kcal</small></span>
                    <span className="mp-add" aria-hidden="true">{picked ? "✓" : "＋"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : <p className="dr-note">{term.trim() ? "履歴に見つかりませんでした。下の成分表から探せます。" : "この食事の履歴がまだありません。下の成分表から探すか、写真・マイメニューで記録してください。"}</p>}
        <FoodPicker disabled={busy} onPick={addFood} placeholder="成分表から探す(例: ご飯、ゆで卵)" />

        {rows.length ? (
          <div className="mp-picked">
            <h3 className="mp-subhead">選んだ物 {rows.length}品</h3>
            <ul className="ml-ings" aria-label="選んだ物">
              {rows.map((row) => (
                <IngredientRow key={row.key} item={row} disabled={busy}
                  onGrams={(grams) => setRows((current) => current.map((entry) => (entry.key === row.key ? { ...entry, grams } : entry)))}
                  onRemove={() => setRows((current) => current.filter((entry) => entry.key !== row.key))} />
              ))}
            </ul>
            <MacroLine totals={totals} />
          </div>
        ) : null}

        <MoreDetails summary={whenSummary(eatenAt, mealType, place)}>
          <section className="ml-section" aria-label="いつ">
            <h3>いつ</h3>
            <div className="ml-when">
              <input type="datetime-local" aria-label={`食べた時刻(${mealZoneLabel(eatenAt)})`} value={eatenAt} disabled={busy} onChange={(event) => { setEatenAt(event.target.value); setTimeSource(null); }} />
              <span className="ml-tz">{mealZoneLabel(eatenAt)}</span>
            </div>
            {timeSource ? <p className={`ml-time-note is-${timeSource}`}>{TAKEN_AT_NOTE[timeSource]}</p> : null}
          </section>
          <section className="ml-section" aria-label="どこで">
            <h3>どこで</h3>
            <PlaceFields key={placeKey} idPrefix="pick" value={place} recent={model.recentPlaces} disabled={busy} onChange={(next) => { placeTouched.current = true; setPlace(next); }} />
          </section>
          <section className="ml-section" aria-label="写真とメモ">
            <h3>写真・メモ(任意)</h3>
            <AttachedPhotos attached={attached} disabled={busy} />
            <input type="text" aria-label="メモ" value={note} maxLength={300} placeholder="メモ(任意)" disabled={busy} onChange={(event) => setNote(event.target.value)} />
          </section>
        </MoreDetails>

        {message ? <p className={`notice ml-notice is-${message.kind}`} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
        <div className="ml-actions mp-submit">
          <button type="button" className="add-button" disabled={busy || !rows.length} onClick={() => void submit()}>{busy ? "保存しています…" : "この内容で記録する"}</button>
        </div>
      </div>
    </Panel>
  );
}
