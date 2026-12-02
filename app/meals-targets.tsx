"use client";

import { useState } from "react";
import { ACTIVITY_LABEL, type Activity, type Sex } from "./lib/meal-dri";
import { NUTRIENTS, type NutrientKey } from "./lib/meal-nutrients";
import { DEFAULT_PFC, DEFAULT_TARGET_ROW, dailyTargets, estimatedEnergy, pfcGrams, pfcTotal, targetInputError, type Pfc, type TargetMode, type TargetProfile, type TargetRow } from "./lib/meal-targets";
import { Chips, errorOf } from "./meals-parts";

/** 1日の目安(目標)の設定(docs/meal-next-design.md §3.6)。日別タブの「目標」から開く。
 *  性別・生年・身長・体重・活動量から計算するか、エネルギーを手で入れる。PFC の比率から g を出し、栄養素ごとに手で直せる。
 *  入力のたびに、下の数字がその場で変わる(計算はブラウザでも、サーバーと同じ純関数)。 */

const OVERRIDE_KEYS: NutrientKey[] = ["fiber", "salt", "cholesterol"];
const num = (value: string) => (value === "" ? NaN : Number(value));

export function TargetSheet({ row, day, today, onSaved, onClose }: { row: TargetRow | null; day: string; today: string; onSaved: () => void; onClose: () => void }) {
  const base = row ?? DEFAULT_TARGET_ROW;
  const [mode, setMode] = useState<TargetMode>(row ? base.mode : "calc");
  const [profile, setProfile] = useState<TargetProfile>(base.profile);
  const [kcalText, setKcalText] = useState(String(base.kcal));
  const [pfc, setPfc] = useState<Pfc>(base.pfc);
  const [overrides, setOverrides] = useState<Partial<Record<NutrientKey, number>>>(base.overrides);
  const [from, setFrom] = useState(today);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const kcal = mode === "calc" ? estimatedEnergy(profile, from) : num(kcalText);
  const draft: TargetRow = { effectiveFrom: from, mode, profile, kcal: Number.isFinite(kcal) ? kcal : 0, pfc, overrides };
  const targets = dailyTargets(draft, from);
  const grams = pfcGrams(Number.isFinite(kcal) ? kcal : 0, pfc);
  const total = pfcTotal(pfc);
  const error = targetInputError({ mode, profile, kcal: Number.isFinite(kcal) ? kcal : 0, pfc });
  const setProfileField = <K extends keyof TargetProfile>(key: K, value: TargetProfile[K]) => setProfile((current) => ({ ...current, [key]: value }));

  async function save() {
    if (error || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/meals/targets", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ effectiveFrom: from, mode, profile, kcal, pfc, overrides }),
      });
      if (!response.ok) { setMessage({ kind: "error", text: await errorOf(response, "保存できませんでした。") }); return; }
      onSaved();
      onClose();
    } catch {
      setMessage({ kind: "error", text: "保存できませんでした。通信を確かめてください。" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="asset-panel dr-panel mt-sheet" aria-label="目標の設定">
      <div className="panel-heading">
        <div><h2>目標(1日の目安)</h2><span>{row ? `${row.effectiveFrom === "0000-00-00" ? "" : `${row.effectiveFrom} から`}` : "まだ設定していません(仮の値を使っています)"}</span></div>
        <button type="button" className="cancel-button" onClick={onClose}>閉じる</button>
      </div>
      <div className="dr-panel-body ml-form">
        <Chips label="決め方" value={mode} options={[{ value: "calc", label: "計算する" }, { value: "manual", label: "手入力" }]} disabled={busy} onChange={setMode} />
        <div className="mt-grid">
          <label className="ml-field">性別
            <Chips label="性別" value={profile.sex} options={[{ value: "male" as Sex, label: "男性" }, { value: "female" as Sex, label: "女性" }]} disabled={busy} onChange={(value) => setProfileField("sex", value)} />
          </label>
          <label className="ml-field">生年
            <input type="number" inputMode="numeric" value={profile.birthYear} min={1900} max={2100} disabled={busy} onChange={(event) => setProfileField("birthYear", num(event.target.value))} />
          </label>
          <label className="ml-field">身長(cm)
            <input type="number" inputMode="decimal" value={profile.heightCm} min={100} max={230} disabled={busy} onChange={(event) => setProfileField("heightCm", num(event.target.value))} />
          </label>
          <label className="ml-field">体重(kg)
            <input type="number" inputMode="decimal" value={profile.weightKg} min={25} max={250} step="0.1" disabled={busy} onChange={(event) => setProfileField("weightKg", num(event.target.value))} />
          </label>
        </div>
        <label className="ml-field">身体活動レベル
          <Chips label="身体活動レベル" value={profile.activity} options={(Object.keys(ACTIVITY_LABEL) as Activity[]).map((value) => ({ value, label: ACTIVITY_LABEL[value] }))} disabled={busy || mode !== "calc"} onChange={(value) => setProfileField("activity", value)} />
        </label>
        {mode === "calc" ? (
          <label className="ml-field">調整(kcal/日。減量はマイナス)
            <input type="number" inputMode="numeric" value={profile.kcalAdjust} min={-1500} max={1500} step={50} disabled={busy} onChange={(event) => setProfileField("kcalAdjust", num(event.target.value))} />
          </label>
        ) : (
          <label className="ml-field">エネルギー(kcal/日)
            <input type="number" inputMode="numeric" value={kcalText} min={800} max={5000} step={50} disabled={busy} onChange={(event) => setKcalText(event.target.value)} />
          </label>
        )}

        <div className="mt-result" aria-live="polite">
          <strong>{Number.isFinite(kcal) ? Math.round(kcal).toLocaleString() : "—"}<small> kcal</small></strong>
          <span>P {grams.protein}g ・ F {grams.fat}g ・ C {grams.carbs}g</span>
        </div>
        <div className="mt-grid">
          {(["p", "f", "c"] as const).map((key) => (
            <label key={key} className="ml-field">{key === "p" ? "たんぱく質" : key === "f" ? "脂質" : "炭水化物"}(%)
              <input type="number" inputMode="decimal" value={pfc[key]} min={0} max={100} step={1} disabled={busy} onChange={(event) => setPfc((current) => ({ ...current, [key]: num(event.target.value) }))} />
            </label>
          ))}
        </div>
        <p className={Math.abs(total - 100) > 0.01 ? "ml-hint mt-bad" : "ml-hint"}>比率の合計 {Number.isFinite(total) ? total : "—"}%{Math.abs(total - 100) > 0.01 ? "(100%にしてください)" : ""}　<button type="button" className="ml-toggle" onClick={() => setPfc(DEFAULT_PFC)}>既定(P20・F25・C55)に戻す</button></p>

        <div className="mt-grid">
          {OVERRIDE_KEYS.map((key) => {
            const info = NUTRIENTS.find((nutrient) => nutrient.key === key)!;
            const overridden = overrides[key] !== undefined;
            return (
              <label key={key} className="ml-field">{info.label}の目安({info.unit})
                <input type="number" inputMode="decimal" step="any" value={targets[key]?.value ?? ""} disabled={busy} onChange={(event) => { const value = num(event.target.value); setOverrides((current) => { const next = { ...current }; if (value > 0) next[key] = value; else delete next[key]; return next; }); }} />
                {overridden ? <button type="button" className="ml-toggle" onClick={() => setOverrides((current) => { const next = { ...current }; delete next[key]; return next; })}>既定に戻す</button> : <small>既定(食事摂取基準)</small>}
              </label>
            );
          })}
          <p className="ml-hint">糖質の目安: {targets.sugar?.value ?? 0}g(炭水化物 − 食物繊維)。ビタミン・ミネラルは、性別・年齢の目安量です。</p>
        </div>

        <label className="ml-field">この日から効く
          <input type="date" value={from} max={today} disabled={busy} onChange={(event) => { if (event.target.value) setFrom(event.target.value); }} />
        </label>
        <p className="ml-hint">表示している日({day})より前の日は、そのころの設定で見ます。目標を変えても、過去の日の「残り・超過」は変わりません。</p>
        {error ? <p className="notice ml-notice is-error" role="alert">{error}</p> : null}
        {message ? <p className={`notice ml-notice is-${message.kind}`} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
        <div className="ml-actions">
          <button type="button" className="add-button" disabled={busy || Boolean(error)} onClick={() => void save()}>保存する</button>
          <button type="button" className="cancel-button" disabled={busy} onClick={onClose}>やめる</button>
        </div>
      </div>
    </section>
  );
}


