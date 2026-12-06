"use client";

import { useEffect, useState } from "react";
import { MAX_OUTFIT_CHARS } from "./lib/morning-page-input";
import { OUTFIT_LAYERS, emptyOutfit, type Outfit } from "./lib/outfit";

/** その日の服装(上・中・下の品名とブランド)を手で直す。送られた値は書き換えず、別に保存する。
 *  入力の候補には、表示中の期間に書いた品名・ブランドを出す(書き方を揃えるため) */
export function OutfitDialog({ date, title, outfit, manual, itemNames, brandNames, onClose, onSaved }: {
  date: string; title: string; outfit: Outfit | null; manual: boolean; itemNames: string[]; brandNames: string[]; onClose: () => void; onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Outfit>(() => outfit ?? emptyOutfit());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  async function send(init: RequestInit) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/morning-pages/outfit/${date}`, init);
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        setError(body?.error ?? "保存できませんでした。時間をおいてもう一度試してください。");
        return;
      }
      onSaved();
      onClose();
    } catch {
      setError("保存できませんでした。通信を確かめてください。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <form className="editor mp-drink-dialog" role="dialog" aria-modal="true" aria-labelledby="mp-outfit-title"
        onSubmit={(event) => { event.preventDefault(); void send({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(draft) }); }}>
        <div className="editor-heading">
          <h2 id="mp-outfit-title">{title}の服装</h2>
          <button type="button" className="close-button" aria-label="閉じる" disabled={busy} onClick={onClose}>×</button>
        </div>
        {OUTFIT_LAYERS.map(({ key, label }) => (
          <fieldset key={key} className="mp-outfit-fields" disabled={busy}>
            <legend>{label}</legend>
            {(["item", "brand"] as const).map((field) => (
              <label key={field}>{field === "item" ? "品名" : "ブランド"}
                <input value={draft[key][field]} maxLength={MAX_OUTFIT_CHARS} list={`mp-outfit-${field}`} autoComplete="off" aria-label={`${label}の${field === "item" ? "品名" : "ブランド"}`}
                  onChange={(event) => setDraft((current) => ({ ...current, [key]: { ...current[key], [field]: event.target.value } }))} />
              </label>
            ))}
          </fieldset>
        ))}
        <datalist id="mp-outfit-item">{itemNames.map((name) => <option key={name} value={name} />)}</datalist>
        <datalist id="mp-outfit-brand">{brandNames.map((name) => <option key={name} value={name} />)}</datalist>
        {error ? <p className="notice" role="alert">{error}</p> : null}
        <div className="mp-drink-actions">
          <button type="submit" className="mp-outfit-save" disabled={busy}>保存</button>
          <button type="button" className="cancel-button" disabled={busy || !manual} title={manual ? undefined : "手で直した日だけ戻せます"} onClick={() => void send({ method: "DELETE" })}>元の値に戻す</button>
        </div>
        <p className="mp-faint">手で直した値は、送られた値とは別に保存します。auto-daily-report から送り直しても消えません。</p>
      </form>
    </div>
  );
}
