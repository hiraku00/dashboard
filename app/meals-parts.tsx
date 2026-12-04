"use client";

import { useState, type ReactNode } from "react";
import type { TakenAtSource } from "./lib/exif";
import { MEAL_TYPE_LABEL, type MealType, type PlaceKind } from "./lib/meal-input";
import type { RecentPlace } from "./lib/meal-model";
import type { Nutrients } from "./lib/meal-nutrients";

/** 食べた時刻を、どこから入れたかの説明(写真の撮影時刻 → 写真ファイルの日時 → いま) */
export const TAKEN_AT_NOTE: Record<TakenAtSource, string> = {
  exif: "写真の撮影時刻を入れました",
  file: "写真ファイルの日時を入れました(撮影時刻が無かったため)",
  now: "写真に時刻が無かったので、いまの時刻です。違えば直してください",
};

/** 食事の画面(app/meals-app.tsx・app/meals-menu.tsx)で共有する部品: 枠・選択チップ・場所(家/外食・店名・地図リンク)・食品の検索と自分の食品の追加。 */

export async function errorOf(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? fallback;
}

/** 畳んだ「詳細」の1行の要約: 時刻・食事の種類・場所(例「12/1 12:10・昼食・家」) */
export function whenSummary(eatenAt: string, mealType: MealType, place: { kind: PlaceKind; name: string }): string {
  const date = `${Number(eatenAt.slice(5, 7))}/${Number(eatenAt.slice(8, 10))} ${eatenAt.slice(11, 16)}`;
  return `${date}・${MEAL_TYPE_LABEL[mealType]}・${place.kind === "out" ? (place.name.trim() || "外食") : "家"}`;
}

/** 普段は畳んでおく入力(時刻・場所・メモなど)。畳んだままでも、いまの値が1行で見える */
export function MoreDetails({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="ml-more">
      <summary><span>詳細(時刻・場所など)</span><small>{summary}</small></summary>
      <div className="ml-more-body">{children}</div>
    </details>
  );
}

export function Panel({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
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
export function Chips<T extends string>({ value, options, onChange, label, disabled }: { value: T | null; options: { value: T; label: string }[]; onChange: (value: T) => void; label: string; disabled?: boolean }) {
  return (
    <div className="mp-chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" className={option.value === value ? "is-current" : undefined} aria-pressed={option.value === value} disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</button>
      ))}
    </div>
  );
}

/* ───────── 場所(家/外食・店名・地図リンク) ───────── */

export type PlaceValue = { kind: PlaceKind; name: string; url: string; lat: number | null; lng: number | null };

type LinkResult = { url: string; name: string | null; lat: number | null; lng: number | null; resolved: boolean };

/** 家か外食か。外食なら、最近の店から選ぶか、地図リンクを貼る(店名と位置を読み取る)か、店名を手で入れる */
export function PlaceFields({ value, onChange, recent, disabled, idPrefix }: { value: PlaceValue; onChange: (next: PlaceValue) => void; recent: RecentPlace[]; disabled?: boolean; idPrefix: string }) {
  const [linkText, setLinkText] = useState(value.url);
  const [reading, setReading] = useState(false);
  const [linkNote, setLinkNote] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  // 新しいリンクを貼ったら、読めた店名に入れ替える。前の名前は戻せるように覚えておく
  const [previousName, setPreviousName] = useState<string | null>(null);

  async function readLink(text: string) {
    const trimmed = text.trim();
    setLinkText(trimmed);
    setLinkNote(null);
    setPreviousName(null);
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
      const name = result.name || value.name;
      if (value.name && name !== value.name) setPreviousName(value.name);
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
    setPreviousName(null);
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
              onChange={(event) => { setPreviousName(null); onChange({ ...value, name: event.target.value }); }} />
          </label>
          {previousName ? <button type="button" className="ml-toggle" disabled={disabled} onClick={() => { onChange({ ...value, name: previousName }); setPreviousName(null); }}>元の名前「{previousName}」に戻す</button> : null}
        </div>
      ) : null}
    </div>
  );
}


/* ───────── 食品を探す・自分の食品を足す ───────── */

export type FoodHit = { foodCode: string; name: string; per100: Nutrients | null; custom?: boolean; note?: string };

/** 成分表(と、自分で足した食品)から食品を探して選ぶ。見つからないものは、栄養表示の値から「自分の食品」として足せる */
export function FoodPicker({ disabled, onPick, placeholder }: { disabled: boolean; onPick: (hit: FoodHit) => void; placeholder?: string }) {
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<FoodHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState(false);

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
    onPick(hit);
    setHits(null);
    setTerm("");
    setAdding(false);
  }

  return (
    <div className="ml-search">
      <form onSubmit={(event) => { event.preventDefault(); void search(); }}>
        <input type="search" aria-label="食品を探す" placeholder={placeholder ?? "食べたものを足す(例: ご飯、ナンプラー)"} value={term} disabled={disabled} onChange={(event) => setTerm(event.target.value)} />
        <button type="submit" className="secondary-button" disabled={disabled || searching || !term.trim()}>探す</button>
      </form>
      {hits ? (
        hits.length ? (
          <ul className="ml-hits">{hits.map((hit) => <li key={hit.foodCode}><button type="button" disabled={disabled || !hit.per100} onClick={() => pick(hit)}>{hit.custom ? <b className="ml-custom-badge">自分の食品</b> : null}{hit.name}<small>{hit.per100 ? `${Math.round(hit.per100.kcal)}kcal/100g` : ""}</small></button></li>)}</ul>
        ) : <p className="dr-note">見つかりませんでした。別の言い方でも探すか、下の「自分の食品を足す」から足してください。</p>
      ) : null}
      <button type="button" className="ml-toggle" aria-expanded={adding} onClick={() => setAdding((value) => !value)}>{adding ? "自分の食品を足すのをやめる" : "＋ 自分の食品を足す(ソース・調味料・包装の食品)"}</button>
      {adding ? <CustomFoodForm initialName={term.trim()} onCreated={pick} /> : null}
    </div>
  );
}

const CUSTOM_FIELDS: { key: string; label: string; unit: string; required?: boolean }[] = [
  { key: "kcal", label: "エネルギー", unit: "kcal", required: true },
  { key: "protein", label: "たんぱく質", unit: "g" },
  { key: "fat", label: "脂質", unit: "g" },
  { key: "carbs", label: "炭水化物", unit: "g" },
  { key: "sugar", label: "糖(糖質)", unit: "g" },
  { key: "fiber", label: "食物繊維", unit: "g" },
  { key: "sodiumMg", label: "ナトリウム", unit: "mg" },
];

/** 栄養表示(包装・ボトルの「1食分あたり」「100gあたり」)の値から、自分の食品を作る。表示にある項目だけ入れればよい */
export function CustomFoodForm({ initialName, onCreated, existing }: { initialName?: string; onCreated: (hit: FoodHit) => void; existing?: { foodCode: string; name: string; note: string; per100?: Nutrients } }) {
  const [name, setName] = useState(existing?.name ?? initialName ?? "");
  const [basis, setBasis] = useState("100");
  const [values, setValues] = useState<Record<string, string>>((): Record<string, string> => {
    const per100 = existing?.per100;
    if (!per100) return {};
    const text = (value: number) => String(Math.round(value * 1000) / 1000);
    return { kcal: text(per100.kcal), protein: text(per100.protein), fat: text(per100.fat), carbs: text(per100.carbs), sugar: text(per100.sugar), fiber: text(per100.fiber), sodiumMg: text((per100.salt * 1000) / 2.54) };
  });
  const [note, setNote] = useState(existing?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const entered = Object.fromEntries(CUSTOM_FIELDS.filter((field) => values[field.key]?.trim()).map((field) => [field.key, Number(values[field.key])])) as Record<string, number>;
      const { sodiumMg, ...nutrients } = entered;
      const response = await fetch(existing ? `/api/meals/custom-foods/${existing.foodCode}` : "/api/meals/custom-foods", {
        method: existing ? "PUT" : "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, note, basisGrams: Number(basis), values: nutrients, ...(sodiumMg !== undefined ? { sodiumMg } : {}) }),
      });
      if (!response.ok) {
        setError(await errorOf(response, "保存できませんでした。"));
        return;
      }
      const result = await response.json() as { foodCode?: string; per100: Nutrients };
      onCreated({ foodCode: result.foodCode ?? existing!.foodCode, name, per100: result.per100, custom: true, note });
    } catch {
      setError("通信できませんでした。通信を確かめてください。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ml-custom-form">
      <label className="ml-field">名前
        <input type="text" value={name} maxLength={100} placeholder="例: シラチャーソース(クライングタイガー)" disabled={busy} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="ml-field">栄養表示の基準量(g)
        <input type="number" inputMode="decimal" min={1} max={1000} value={basis} disabled={busy} onChange={(event) => setBasis(event.target.value)} />
        <span className="ml-hint">表示が「100gあたり」なら 100、「1食分(15g)あたり」なら 15。下の値は、この量あたりの値を入れます</span>
      </label>
      <div className="ml-custom-grid">
        {CUSTOM_FIELDS.map((field) => (
          <label key={field.key} className="ml-field">{field.label}{field.required ? "(必須)" : ""}<span className="ml-unit">
            <input type="number" inputMode="decimal" min={0} step="any" value={values[field.key] ?? ""} disabled={busy} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} />{field.unit}</span>
          </label>
        ))}
      </div>
      <label className="ml-field">メモ(出典など)
        <input type="text" value={note} maxLength={200} placeholder="例: ボトルの表示 1食分15gあたり" disabled={busy} onChange={(event) => setNote(event.target.value)} />
      </label>
      <p className="ml-hint">表示に無い項目は 0 になります。糖が空なら「炭水化物 − 食物繊維」、塩分はナトリウムから換算します。</p>
      {error ? <p className="notice ml-notice is-error" role="alert">{error}</p> : null}
      <button type="button" className="add-button" disabled={busy || !name.trim() || !values.kcal?.trim() || !(Number(basis) > 0)} onClick={() => void submit()}>{busy ? "保存中…" : existing ? "直して保存" : "自分の食品として足す"}</button>
    </div>
  );
}
