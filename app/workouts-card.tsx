"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { TemplateOption, WorkoutDetail } from "./lib/queries/workouts";
import type { WorkoutExerciseDto } from "./lib/workout-model";
import { bangkokTime, bangkokToIso, durationLabel, e1rmLabel, fromKg, toKg, volumeLabel, weightLabel, type WeightUnit } from "./lib/workout-format";
import { estimateOneRM, type OneRMFormula } from "./lib/workout-stats";
import { CATEGORY_ORDER } from "./lib/workout-model";

/** 1回のトレーニング(履歴タブの右側)。見る → 「直す」で入力に替わる。アプリで付けた記録を直すだけで、新しくは作らない(docs/workout-log-design.md §8.3・§8.4) */

type DraftSet = { id: string; weight: string; bodyweight: boolean; reps: string; done: boolean; completedAt: string | null; comment: string };
type DraftExercise = { id: string; templateId: string; notes: string; sets: DraftSet[] };
type Draft = { day: string; name: string; notes: string; start: string; end: string; exercises: DraftExercise[] };
type Revision = { id: number; reason: string; source: string; createdAt: string; summary: { exercises: number; sets: number; volumeKg: number }; workout: { exercises: WorkoutExerciseDto[] } };

const REASONS: Record<string, string> = { web_edit: "Web で直す前", conflict: "アプリから届いた別の内容", restore: "戻す前", delete: "削除" };
const newId = () => crypto.randomUUID();
const num = (value: number) => String(Math.round(value * 100) / 100);

function toDraft(detail: WorkoutDetail, unit: WeightUnit): Draft {
  const { workout } = detail;
  return {
    day: workout.day, name: workout.name, notes: workout.notes,
    start: workout.editedStartAt ? bangkokTime(workout.editedStartAt) : "", end: workout.editedEndAt ? bangkokTime(workout.editedEndAt) : "",
    exercises: workout.exercises.map((exercise) => ({
      id: exercise.id, templateId: exercise.templateId ?? "", notes: exercise.notes,
      sets: exercise.sets.map((set) => ({ id: set.id, weight: set.weightKg === null ? "" : num(fromKg(set.weightKg, unit)), bodyweight: set.bodyweight, reps: String(set.reps), done: set.done, completedAt: set.completedAt, comment: set.comment })),
    })),
  };
}

function SetTable({ exercise, names, unit, formula }: { exercise: WorkoutExerciseDto; names: { name: string; category: string }; unit: WeightUnit; formula: OneRMFormula }) {
  const done = exercise.sets.filter((set) => set.done);
  const volume = done.reduce((sum, set) => sum + (set.bodyweight || set.weightKg === null ? 0 : set.weightKg * set.reps), 0);
  return (
    <section className="wk-exercise">
      <header>
        <h3>{names.name || "不明な種目"}{names.category ? <small>{names.category}</small> : null}</h3>
        <span>{volume > 0 ? volumeLabel(volume, unit) : done.some((set) => set.bodyweight) ? `自重・最大 ${Math.max(...done.filter((set) => set.bodyweight).map((set) => set.reps))}回` : ""}</span>
      </header>
      {exercise.notes ? <p className="wk-note">{exercise.notes}</p> : null}
      <div className="table-scroll">
        <table className="asset-table wk-sets">
          <colgroup><col className="wk-col-set" /><col className="wk-col-weight" /><col className="wk-col-reps" /><col className="wk-col-e1rm" /><col className="wk-col-done" /><col /></colgroup>
          <thead><tr><th>セット</th><th className="num">重量</th><th className="num">回数</th><th className="num">推定1RM</th><th>完了</th><th>メモ</th></tr></thead>
          <tbody>
            {exercise.sets.map((set, index) => (
              <tr key={set.id} className={set.done ? undefined : "is-undone"}>
                <td>{index + 1}</td>
                <td className="num">{weightLabel(set.weightKg, set.bodyweight, unit)}</td>
                <td className="num">{set.reps}</td>
                <td className="num">{set.bodyweight || set.weightKg === null ? "—" : e1rmLabel(estimateOneRM(set.weightKg, set.reps, formula) || null, unit)}</td>
                <td>{set.done ? <span className="wk-done" aria-label="完了">✓</span> : <span className="wk-undone">未</span>}</td>
                <td className="wk-set-comment">{set.comment}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function WorkoutCard({ detail, templates, unit, formula, bests }: { detail: WorkoutDetail; templates: TemplateOption[]; unit: WeightUnit; formula: OneRMFormula; bests: { name: string; metric: "e1rm" | "bwReps"; previous: number; current: number }[] }) {
  const router = useRouter();
  const { summary, workout } = detail;
  const [mode, setMode] = useState<"view" | "edit" | "revisions">("view");
  const [draft, setDraft] = useState<Draft>(() => toDraft(detail, unit));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; stale?: boolean } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const readOnly = workout.isActive;

  const templateById = new Map(templates.map((template) => [template.id, template]));
  const usable = templates.filter((template) => !template.isArchived);

  function startEdit() {
    setDraft(toDraft(detail, unit));
    setMessage(null);
    setMode("edit");
  }

  const patchExercise = (index: number, patch: Partial<DraftExercise>) => setDraft((current) => ({ ...current, exercises: current.exercises.map((exercise, at) => (at === index ? { ...exercise, ...patch } : exercise)) }));
  const patchSet = (exerciseIndex: number, setIndex: number, patch: Partial<DraftSet>) =>
    setDraft((current) => ({ ...current, exercises: current.exercises.map((exercise, at) => (at === exerciseIndex ? { ...exercise, sets: exercise.sets.map((set, to) => (to === setIndex ? { ...set, ...patch } : set)) } : exercise)) }));
  const moveExercise = (index: number, delta: number) => setDraft((current) => {
    const to = index + delta;
    if (to < 0 || to >= current.exercises.length) return current;
    const next = [...current.exercises];
    [next[index], next[to]] = [next[to], next[index]];
    return { ...current, exercises: next };
  });
  const addSet = (index: number) => setDraft((current) => ({
    ...current,
    exercises: current.exercises.map((exercise, at) => {
      if (at !== index) return exercise;
      const last = exercise.sets[exercise.sets.length - 1];
      return { ...exercise, sets: [...exercise.sets, { id: newId(), weight: last?.weight ?? "", bodyweight: last?.bodyweight ?? false, reps: last?.reps ?? "0", done: false, completedAt: null, comment: "" }] };
    }),
  }));

  async function save() {
    const startIso = draft.start ? bangkokToIso(draft.day, draft.start) : null;
    const endIso = draft.end ? bangkokToIso(draft.day, draft.end) : null;
    const exercises = draft.exercises.map((exercise, order) => ({
      id: exercise.id, order, templateId: exercise.templateId, notes: exercise.notes,
      sets: exercise.sets.map((set, at) => ({
        id: set.id, order: at, bodyweight: set.bodyweight, weightKg: set.bodyweight ? null : toKg(Number(set.weight || 0), unit),
        reps: Number(set.reps || 0), done: set.done, completedAt: set.done ? set.completedAt : null, comment: set.comment,
      })),
    }));
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/workouts/${workout.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseRev: detail.rev, day: draft.day, name: draft.name, notes: draft.notes, editedStartAt: startIso, editedEndAt: endIso, exercises }) });
      const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
      if (!response.ok) { setMessage({ text: body.error ?? "保存できませんでした。", stale: body.code === "stale" }); return; }
      setMode("view");
      setMessage({ text: "保存しました。アプリには、次に開いたときに届きます。" });
      router.refresh();
    } catch {
      setMessage({ text: "保存できませんでした。通信を確かめてください。" });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      const response = await fetch(`/api/workouts/${workout.id}?baseRev=${detail.rev}`, { method: "DELETE" });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) { setMessage({ text: body.error ?? "消せませんでした。" }); setConfirmDelete(false); return; }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function openRevisions() {
    setMode("revisions");
    setMessage(null);
    try {
      const response = await fetch(`/api/workouts/${workout.id}/revisions`);
      setRevisions(response.ok ? ((await response.json()) as { revisions: Revision[] }).revisions : []);
    } catch {
      setRevisions([]);
    }
  }

  async function restore(revisionId: number) {
    setBusy(true);
    try {
      const response = await fetch(`/api/workouts/${workout.id}/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revisionId }) });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) { setMessage({ text: body.error ?? "戻せませんでした。" }); return; }
      setMode("view");
      setMessage({ text: "その内容に戻しました。アプリには、次に開いたときに届きます。" });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const when = `${bangkokTime(summary.startAt)} – ${bangkokTime(summary.endAt)}`;
  return (
    <article className="asset-panel dr-panel wk-card">
      <div className="panel-heading wk-head">
        <div>
          <h2>{workout.name || "トレーニング"}{readOnly ? <span className="wk-live">進行中</span> : null}</h2>
          <span>{when}（{durationLabel(summary.trainingSec)}）・{summary.exerciseCount}種目・{summary.setCount}セット・総ボリューム {volumeLabel(summary.volumeKg, unit)}</span>
        </div>
        {mode === "view" ? (
          <div className="wk-actions">
            {!readOnly ? <button type="button" className="secondary-button" onClick={startEdit}>直す</button> : null}
            <button type="button" className="secondary-button" onClick={openRevisions}>控え</button>
          </div>
        ) : null}
      </div>
      {detail.conflicts > 0 && mode === "view" ? (
        <button type="button" className="notice wk-conflict" onClick={openRevisions}>アプリの内容と食い違いがありました（控え {detail.conflicts}件）。見比べる</button>
      ) : null}
      {message ? (
        <p className={message.stale ? "notice ml-notice is-error" : "dr-note"} role="status">
          {message.text}
          {message.stale ? <button type="button" className="secondary-button" onClick={() => { setMode("view"); setMessage(null); router.refresh(); }}>読み直す</button> : null}
        </p>
      ) : null}

      {mode === "view" ? (
        <div className="dr-panel-body wk-body">
          {bests.length ? (
            <p className="wk-best">▲ 自己ベスト: {bests.map((best) => (best.metric === "e1rm" ? `${best.name} 推定1RM ${e1rmLabel(best.previous, unit)} → ${e1rmLabel(best.current, unit)} ${unit}` : `${best.name} 最大 ${best.previous} → ${best.current}回`)).join("、")}</p>
          ) : null}
          {workout.notes ? <p className="wk-note">{workout.notes}</p> : null}
          {workout.exercises.map((exercise) => <SetTable key={exercise.id} exercise={exercise} names={detail.names[exercise.id] ?? { name: "", category: "" }} unit={unit} formula={formula} />)}
          {!readOnly ? (
            <div className="wk-danger">
              {confirmDelete ? (
                <>
                  <span>この記録を消します（「削除した記録」から戻せます）。</span>
                  <button type="button" className="table-action danger" disabled={busy} onClick={remove}>消す</button>
                  <button type="button" className="cancel-button" onClick={() => setConfirmDelete(false)}>やめる</button>
                </>
              ) : <button type="button" className="table-action danger" onClick={() => setConfirmDelete(true)}>この記録を消す</button>}
            </div>
          ) : <p className="dr-note">トレーニング中の記録は、Web では直せません。</p>}
        </div>
      ) : null}

      {mode === "edit" ? (
        <div className="dr-panel-body wk-body wk-edit">
          <div className="wk-grid">
            <label className="ml-field"><span>日付</span><input type="date" value={draft.day} onChange={(event) => setDraft({ ...draft, day: event.target.value })} /></label>
            <label className="ml-field"><span>名前</span><input type="text" maxLength={100} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
            <label className="ml-field"><span>開始（バンコク時間）</span><input type="time" value={draft.start} onChange={(event) => setDraft({ ...draft, start: event.target.value })} aria-describedby={`auto-${workout.id}`} /></label>
            <label className="ml-field"><span>終了</span><input type="time" value={draft.end} onChange={(event) => setDraft({ ...draft, end: event.target.value })} /></label>
          </div>
          <p className="ml-hint" id={`auto-${workout.id}`}>
            空欄なら、セットの記録時刻から自動で決まります（いま {when}）。
            {draft.start || draft.end ? <button type="button" className="secondary-button" onClick={() => setDraft({ ...draft, start: "", end: "" })}>セットの記録時刻に戻す</button> : null}
          </p>
          <label className="ml-field"><span>メモ</span><textarea rows={2} maxLength={500} value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} /></label>

          {draft.exercises.map((exercise, index) => (
            <section key={exercise.id} className="wk-exercise wk-exercise-edit">
              <header>
                <select aria-label="種目" value={exercise.templateId} onChange={(event) => patchExercise(index, { templateId: event.target.value })}>
                  {!templateById.has(exercise.templateId) ? <option value={exercise.templateId}>不明な種目</option> : null}
                  {CATEGORY_ORDER.map((category) => (
                    <optgroup key={category} label={category}>
                      {usable.filter((template) => template.category === category).map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
                    </optgroup>
                  ))}
                  {usable.filter((template) => !CATEGORY_ORDER.includes(template.category)).map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
                  {templateById.get(exercise.templateId)?.isArchived ? <option value={exercise.templateId}>{templateById.get(exercise.templateId)!.name}（非表示）</option> : null}
                </select>
                <span className="wk-move">
                  <button type="button" className="table-action" aria-label="上へ" disabled={index === 0} onClick={() => moveExercise(index, -1)}>↑</button>
                  <button type="button" className="table-action" aria-label="下へ" disabled={index === draft.exercises.length - 1} onClick={() => moveExercise(index, 1)}>↓</button>
                  <button type="button" className="table-action danger" onClick={() => setDraft({ ...draft, exercises: draft.exercises.filter((_, at) => at !== index) })}>外す</button>
                </span>
              </header>
              <input className="wk-notes-input" type="text" placeholder="種目のメモ" maxLength={500} value={exercise.notes} onChange={(event) => patchExercise(index, { notes: event.target.value })} />
              <div className="table-scroll">
                <table className="asset-table wk-sets wk-sets-edit">
                  <thead><tr><th>セット</th><th>重量（{unit}）</th><th>回数</th><th>完了</th><th>メモ</th><th /></tr></thead>
                  <tbody>
                    {exercise.sets.map((set, at) => (
                      <tr key={set.id}>
                        <td>{at + 1}</td>
                        <td className="wk-weight-cell">
                          <input type="number" inputMode="decimal" step="any" min={0} max={999.9} aria-label="重量" disabled={set.bodyweight} value={set.bodyweight ? "" : set.weight} onChange={(event) => patchSet(index, at, { weight: event.target.value })} />
                          <label className="wk-check"><input type="checkbox" checked={set.bodyweight} onChange={(event) => patchSet(index, at, { bodyweight: event.target.checked })} />自重</label>
                        </td>
                        <td><input type="number" inputMode="numeric" step={1} min={0} max={999} aria-label="回数" value={set.reps} onChange={(event) => patchSet(index, at, { reps: event.target.value })} /></td>
                        <td><input type="checkbox" aria-label="完了" checked={set.done} onChange={(event) => patchSet(index, at, { done: event.target.checked })} /></td>
                        <td><input type="text" aria-label="セットのメモ" maxLength={500} value={set.comment} onChange={(event) => patchSet(index, at, { comment: event.target.value })} /></td>
                        <td><button type="button" className="table-action danger" onClick={() => patchExercise(index, { sets: exercise.sets.filter((_, to) => to !== at) })}>外す</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button type="button" className="secondary-button" onClick={() => addSet(index)}>セットを足す</button>
            </section>
          ))}
          <div className="wk-add">
            <select aria-label="種目を足す" value="" onChange={(event) => {
              if (!event.target.value) return;
              setDraft({ ...draft, exercises: [...draft.exercises, { id: newId(), templateId: event.target.value, notes: "", sets: [{ id: newId(), weight: "", bodyweight: false, reps: "0", done: false, completedAt: null, comment: "" }] }] });
            }}>
              <option value="">種目を足す…</option>
              {CATEGORY_ORDER.map((category) => (
                <optgroup key={category} label={category}>{usable.filter((template) => template.category === category).map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}</optgroup>
              ))}
            </select>
          </div>
          <div className="wk-actions wk-save">
            <button type="button" className="add-button" disabled={busy} onClick={save}>保存</button>
            <button type="button" className="cancel-button" disabled={busy} onClick={() => { setMode("view"); setMessage(null); }}>やめる</button>
          </div>
        </div>
      ) : null}

      {mode === "revisions" ? (
        <div className="dr-panel-body wk-body">
          <p className="dr-note">直す前の内容と、アプリから届いた別の内容の控えです（新しい順、20件まで）。いまの内容と違うセットに印が付きます。</p>
          {revisions === null ? <p className="dr-note">読み込み中…</p> : revisions.length === 0 ? <p className="dr-empty">控えはありません。</p> : revisions.map((revision) => (
            <section key={revision.id} className="wk-revision">
              <header>
                <strong>{REASONS[revision.reason] ?? revision.reason}</strong>
                <span>{new Date(revision.createdAt).toLocaleString("ja-JP", { timeZone: "Asia/Bangkok", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}・{revision.summary.exercises}種目・{revision.summary.sets}セット・{volumeLabel(revision.summary.volumeKg, unit)}</span>
                <button type="button" className="secondary-button" disabled={busy || readOnly} onClick={() => restore(revision.id)}>この内容に戻す</button>
              </header>
              <ul className="wk-rev-list">
                {revision.workout.exercises.map((exercise) => {
                  const current = workout.exercises.find((entry) => entry.id === exercise.id);
                  return (
                    <li key={exercise.id}>
                      <b>{templateById.get(exercise.templateId ?? "")?.name ?? "不明な種目"}</b>
                      {exercise.sets.map((set, at) => {
                        const now = current?.sets.find((entry) => entry.id === set.id);
                        const same = now && now.weightKg === set.weightKg && now.reps === set.reps && now.done === set.done && now.bodyweight === set.bodyweight;
                        return <span key={set.id} className={same ? undefined : "wk-diff"}>{at + 1}: {weightLabel(set.weightKg, set.bodyweight, unit)} × {set.reps}{set.done ? "" : "（未）"}</span>;
                      })}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          <div className="wk-actions wk-save"><button type="button" className="cancel-button" onClick={() => setMode("view")}>閉じる</button></div>
        </div>
      ) : null}
    </article>
  );
}

export function RestoreButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="secondary-button" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const response = await fetch(`/api/workouts/${id}/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        if (response.ok) router.refresh();
      } finally {
        setBusy(false);
      }
    }}>{label}</button>
  );
}
