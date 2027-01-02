"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PortalHeader } from "./portal-nav";
import { Modal, confirmDiscard } from "./modal";
import { readErrorMessage, readJson } from "./lib/json";
import { TODO_TIMEZONE, todoDate as isoDate } from "./lib/todo-date";
import { useArrowKeys } from "./lib/use-arrow-keys";

export type Column = { id: string; name: string; kind: "inbox" | "today" | "doing" | "done" };
export type Task = { id: string; columnId: string; routineId: string | null; occurrenceDate: string | null; title: string; description: string; priority: number | null; dueTime: string | null; completedAt: string | null; version: number };
export type Routine = { id: string; title: string; description: string; schedule_type: "daily" | "weekdays"; weekdays: string; priority: number | null; default_due_time: string | null; active: number; version: number };
type Draft = { title: string; description: string; priority: string; dueTime: string; occurrenceDate: string; columnId: string };
const weekdayLabels = ["日", "月", "火", "水", "木", "金", "土"];
const formatDate = (value: string) => new Intl.DateTimeFormat("ja-JP", { timeZone: TODO_TIMEZONE, month: "long", day: "numeric", weekday: "short" }).format(new Date(`${value}T12:00:00Z`));
const emptyDraft = (date: string): Draft => ({ title: "", description: "", priority: "", dueTime: "", occurrenceDate: date, columnId: "todo-today" });
type RoutineDraft = { title: string; description: string; priority: string; dueTime: string; scheduleType: string; weekdays: number[] };
const emptyRoutineDraft = (): RoutineDraft => ({ title: "", description: "", priority: "", dueTime: "", scheduleType: "daily", weekdays: [1, 2, 3, 4, 5] });
const sameDraft = (a: Draft | RoutineDraft, b: Draft | RoutineDraft) => JSON.stringify(a) === JSON.stringify(b);

export function TodoApp({
  initialDate = null,
  initialColumns = null,
  initialTasks = null,
  initialRoutines = null,
}: {
  // Passed by app/todo/page.tsx (a Server Component) after fetching this
  // directly from D1 for today's date -- see app/lib/queries/todo.ts. All
  // optional so this component still works exactly as before (client-side
  // fetch on mount) if ever rendered without them.
  initialDate?: string | null;
  initialColumns?: Column[] | null;
  initialTasks?: Task[] | null;
  initialRoutines?: Routine[] | null;
} = {}) {
  const [date, setDate] = useState(() => initialDate ?? isoDate(new Date())); const [columns, setColumns] = useState<Column[]>(initialColumns ?? []); const [tasks, setTasks] = useState<Task[]>(initialTasks ?? []);
  const [routines, setRoutines] = useState<Routine[]>(initialRoutines ?? []); const [notice, setNotice] = useState(""); const [loading, setLoading] = useState(!initialColumns);
  // Guards only the very first run of the mount effect below: this page has
  // a date filter (like Watch List's query filters), so only the *initial*
  // mount fetch can be skipped when the server already rendered this same
  // date's data -- every later date change must still fetch normally. See
  // the matching comment in app/watch-list-app.tsx.
  const skippedInitialFetch = useRef(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(isoDate(new Date()))); const [editing, setEditing] = useState<Task | null>(null); const [showEditor, setShowEditor] = useState(false); const [showRoutines, setShowRoutines] = useState(false);
  const [routineDraft, setRoutineDraft] = useState(emptyRoutineDraft);
  /** 開いたときの内容。閉じるときに、書きかけがあるかを比べる */
  const [openedDraft, setOpenedDraft] = useState(draft);
  const [openedRoutineDraft, setOpenedRoutineDraft] = useState(routineDraft);
  const [editingRoutine, setEditingRoutine] = useState<Routine | null>(null);
  const refresh = useCallback(async () => { setLoading(true); try { const [board, routine] = await Promise.all([fetch(`/api/todos/board?date=${date}`), fetch("/api/todos/routines")]); if (!board.ok) throw new Error("To Doを読み込めませんでした。再読み込みしてください。"); const payload = await readJson<{ columns: Column[]; tasks: Task[] }>(board); setColumns(payload.columns); setTasks(payload.tasks); if (routine.ok) setRoutines((await readJson<{ routines: Routine[] }>(routine)).routines); } catch (error) { setNotice(error instanceof Error ? error.message : "読み込みに失敗しました。"); } finally { setLoading(false); } }, [date]);
  // Deferred with setTimeout(fn, 0) rather than calling refresh() (and so
  // setState) directly in the effect body -- the same pattern
  // watch-list-app.tsx and text-tube-app.tsx already use for their own
  // mount-time fetches, for the same reason: react-hooks/set-state-in-effect
  // flags a synchronous setState call inside an effect because it can
  // trigger a cascading render in the same commit. Pushing the call to a
  // macrotask avoids that without changing when the fetch actually starts
  // (still effectively on mount / whenever `refresh` changes).
  useEffect(() => {
    // Skip exactly one invocation -- the one that runs on mount -- when the
    // server already rendered this same date's board. Every subsequent
    // invocation (the user changing `date`, which is what actually
    // re-triggers this effect since `refresh` is recreated on each such
    // change) must still fetch normally; the ref flips permanently on its
    // first check so a later change is never mistaken for the initial mount.
    if (initialColumns && !skippedInitialFetch.current) {
      skippedInitialFetch.current = true;
      return;
    }
    const timer = setTimeout(() => { void refresh(); }, 0);
    return () => clearTimeout(timer);
    // `initialColumns` is intentionally omitted below: it is a prop from the
    // server that does not change across this component's lifetime, so
    // adding it as a dep would never itself re-trigger the effect -- only
    // the ref actually gates behavior, and that is read, not depended on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);
  const openDraft = useCallback((next: Draft) => { setDraft(next); setOpenedDraft(next); setShowEditor(true); }, []);
  const openNew = useCallback((columnId = "todo-today") => { setEditing(null); openDraft({ ...emptyDraft(date), columnId }); }, [date, openDraft]);
  const dialogOpen = showEditor || showRoutines;
  // Depends on openNew, which closes over `date`: an empty dep array would
  // pin the shortcut to the date the board first rendered, and no dep array
  // at all re-subscribed the listener on every render.
  useEffect(() => {
    // ダイアログを開いている間は効かせない(書きかけのタスクが、空の新規で置き換わってしまう)。
    if (dialogOpen) return;
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && event.target.matches("input,textarea,select");
      if (event.key.toLowerCase() === "n" && !event.metaKey && !event.ctrlKey && !typing) { event.preventDefault(); openNew(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openNew, dialogOpen]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(""), 3800); return () => window.clearTimeout(timer); }, [notice]);
  const doneId = columns.find((column) => column.kind === "done")?.id; const datedTasks = tasks.filter((task) => task.occurrenceDate === date); const completed = datedTasks.filter((task) => task.columnId === doneId).length;
  const grouped = useMemo(() => new Map(columns.map((column) => [column.id, tasks.filter((task) => task.columnId === column.id).sort((a, b) => (a.dueTime || "99:99").localeCompare(b.dueTime || "99:99") || a.title.localeCompare(b.title, "ja"))])), [columns, tasks]);
  /** ×・キャンセル・Esc・外側を押したとき。書きかけがあれば確かめてから閉じる */
  function dismissEditor() { if (confirmDiscard(!sameDraft(draft, openedDraft))) setShowEditor(false); }
  function dismissRoutines() { if (!confirmDiscard(!sameDraft(routineDraft, openedRoutineDraft))) return; setShowRoutines(false); resetRoutineDraft(); }
  function openEdit(task: Task) { setEditing(task); openDraft({ title: task.title, description: task.description, priority: task.priority?.toString() ?? "", dueTime: task.dueTime ?? "", occurrenceDate: task.occurrenceDate ?? "", columnId: task.columnId }); }
  // .ok is checked before parsing the body: an unhandled exception on the
  // API side comes back with an empty body, and readJson()'s
  // response.json() on that throws "Unexpected end of JSON input" instead
  // of a usable message -- see PR #70, which fixed the same class of bug in
  // watch-list-app.tsx and text-tube-app.tsx but missed this file.
  async function saveTask(event: FormEvent) { event.preventDefault(); const endpoint = editing ? `/api/todos/tasks/${editing.id}` : "/api/todos/tasks"; const method = editing ? "PATCH" : "POST"; const response = await fetch(endpoint, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ ...draft, priority: draft.priority || null, version: editing?.version }) }); if (!response.ok) { setNotice(await readErrorMessage(response, "保存できませんでした。")); return; } setShowEditor(false); setNotice(editing ? "タスクを更新しました。" : "タスクを追加しました。"); await refresh(); }
  async function move(task: Task, columnId: string) { if (columnId === task.columnId) return; const response = await fetch(`/api/todos/tasks/${task.id}/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ columnId, version: task.version }) }); if (!response.ok) { setNotice(await readErrorMessage(response, "移動できませんでした。")); return; } setNotice(columnId === doneId ? "完了にしました。" : "リストを移動しました。"); await refresh(); }
  async function deleteTask(task: Task) { if (!window.confirm(`「${task.title}」を削除しますか？`)) return; const response = await fetch(`/api/todos/tasks/${task.id}`, { method: "DELETE" }); if (!response.ok) { setNotice("削除できませんでした。"); return; } setShowEditor(false); setNotice("タスクを削除しました。"); await refresh(); }
  function openRoutineDraft(routine: Routine | null, next: RoutineDraft) { setEditingRoutine(routine); setRoutineDraft(next); setOpenedRoutineDraft(next); }
  function resetRoutineDraft() { openRoutineDraft(null, emptyRoutineDraft()); }
  function openRoutineEdit(routine: Routine) { openRoutineDraft(routine, { title: routine.title, description: routine.description, priority: routine.priority?.toString() ?? "", dueTime: routine.default_due_time ?? "", scheduleType: routine.schedule_type, weekdays: routine.weekdays ? routine.weekdays.split(",").map(Number) : [] }); }
  async function saveRoutine(event: FormEvent) { event.preventDefault(); const endpoint = editingRoutine ? `/api/todos/routines/${editingRoutine.id}` : "/api/todos/routines"; const method = editingRoutine ? "PATCH" : "POST"; const response = await fetch(endpoint, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ ...routineDraft, priority: routineDraft.priority || null, defaultColumnId: "todo-today", version: editingRoutine?.version }) }); if (!response.ok) { setNotice(await readErrorMessage(response, "繰り返しタスクを保存できませんでした。")); return; } resetRoutineDraft(); setNotice(editingRoutine ? "繰り返しタスクを更新しました。" : "繰り返しタスクを保存しました。次回の対象日に追加されます。"); await refresh(); }
  async function toggleRoutine(routine: Routine) { const response = await fetch(`/api/todos/routines/${routine.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ active: !routine.active, version: routine.version }) }); if (!response.ok) { setNotice("繰り返しタスクを変更できませんでした。"); return; } await refresh(); }
  async function deleteRoutine(routine: Routine) { if (!window.confirm(`「${routine.title}」を削除しますか？`)) return; const response = await fetch(`/api/todos/routines/${routine.id}`, { method: "DELETE" }); if (!response.ok) { setNotice("繰り返しタスクを削除できませんでした。"); return; } if (editingRoutine?.id === routine.id) resetRoutineDraft(); setNotice("繰り返しタスクを削除しました。"); await refresh(); }
  function shiftDate(days: number) { const shifted = new Date(`${date}T12:00:00Z`); shifted.setUTCDate(shifted.getUTCDate() + days); setDate(shifted.toISOString().slice(0, 10)); }
  const dateControls = useRef<HTMLDivElement>(null);
  useArrowKeys(dateControls, () => shiftDate(-1), () => shiftDate(1));
  return <main className="portal-shell todo-shell"><PortalHeader title="To Do" active="/todo" />
    <section className="todo-toolbar" aria-label="To Do操作"><div className="todo-date-controls" ref={dateControls}><button type="button" aria-label="前の日" onClick={() => shiftDate(-1)}>‹</button><label><span className="sr-only">表示日</span><input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label><button type="button" aria-label="次の日" onClick={() => shiftDate(1)}>›</button><button type="button" className="todo-today-button" onClick={() => setDate(isoDate(new Date()))}>今日</button></div><p><strong>{completed}</strong> / {datedTasks.length} 件完了</p><div className="todo-toolbar-actions"><button type="button" className="secondary-button" onClick={() => setShowRoutines(true)}>繰り返し</button><button type="button" className="add-button" onClick={() => openNew()}><span>＋</span>タスク追加 <kbd>N</kbd></button></div></section>
    <h2 className="todo-date-title">{formatDate(date)}</h2>{notice && <p className="notice toast-notice" role="status">{notice}</p>}
    <section className="todo-board" aria-label={`${formatDate(date)}の看板`}>{columns.map((column) => <section className="todo-column" key={column.id} aria-labelledby={`todo-column-${column.id}`} onDragOver={(event) => event.preventDefault()} onDrop={() => { const task = tasks.find((item) => item.id === draggingId); if (task) void move(task, column.id); setDraggingId(null); }}><header><h3 id={`todo-column-${column.id}`}>{column.name}</h3><span>{grouped.get(column.id)?.length ?? 0}</span></header><div className="todo-cards">{loading ? <><div className="todo-skeleton" /><div className="todo-skeleton" /></> : (grouped.get(column.id) ?? []).map((task) => <article draggable className={`todo-card${task.columnId === doneId ? " todo-card-done" : ""}`} key={task.id} onDragStart={() => setDraggingId(task.id)} onDragEnd={() => setDraggingId(null)}><button type="button" className="todo-card-main" onClick={() => openEdit(task)}><span className="todo-card-title">{task.title}</span>{task.description && <span className="todo-card-description">{task.description}</span>}<span className="todo-card-meta">{task.routineId && "↻ 繰り返し"}{task.routineId && task.dueTime && " · "}{task.dueTime}{task.priority ? ` · 優先度 ${task.priority}` : ""}</span></button><label className="sr-only" htmlFor={`move-${task.id}`}>移動先</label><select id={`move-${task.id}`} className="todo-move" value={task.columnId} onChange={(event) => void move(task, event.target.value)}>{columns.map((destination) => <option key={destination.id} value={destination.id}>{destination.name}へ移動</option>)}</select></article>)}</div><button type="button" className="todo-add-inline" onClick={() => openNew(column.id)}>＋ このリストに追加</button></section>)}</section>
    {showEditor && <Modal className="todo-editor" labelledBy="todo-editor-title" onClose={dismissEditor}><form onSubmit={saveTask}><div className="editor-heading"><div><p className="app-kicker">{editing ? "タスクを編集" : "新しいタスク"}</p><h2 id="todo-editor-title">{editing ? editing.title : "今日やることを追加"}</h2></div><button className="icon-button" type="button" aria-label="閉じる" onClick={dismissEditor}>×</button></div><label>タスク名<input autoFocus required value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label><label>メモ<textarea value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} rows={4} /></label><div className="form-grid"><label>実施日<input type="date" value={draft.occurrenceDate} onChange={(event) => setDraft({ ...draft, occurrenceDate: event.target.value })} /></label><label>時刻<input type="time" value={draft.dueTime} onChange={(event) => setDraft({ ...draft, dueTime: event.target.value })} /></label><label>優先度<select value={draft.priority} onChange={(event) => setDraft({ ...draft, priority: event.target.value })}><option value="">未設定</option>{[1,2,3,4,5].map((value) => <option key={value} value={value}>{value}</option>)}</select></label><label>リスト<select value={draft.columnId} onChange={(event) => setDraft({ ...draft, columnId: event.target.value })}>{columns.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}</select></label></div><footer className="editor-actions">{editing && <button className="delete-button" type="button" onClick={() => void deleteTask(editing)}>削除</button>}<span /><button className="secondary-button" type="button" onClick={dismissEditor}>キャンセル</button><button className="save-button" type="submit">保存する</button></footer></form></Modal>}
    {showRoutines && <Modal className="todo-editor" labelledBy="routine-title" onClose={dismissRoutines}><div className="editor-heading"><div><p className="app-kicker">毎日のカードを作る</p><h2 id="routine-title">繰り返しタスク</h2></div><button className="icon-button" type="button" aria-label="閉じる" onClick={dismissRoutines}>×</button></div><form className="routine-form" onSubmit={saveRoutine}><label>タスク名<input required value={routineDraft.title} onChange={(event) => setRoutineDraft({ ...routineDraft, title: event.target.value })} /></label><label>メモ<textarea rows={2} value={routineDraft.description} onChange={(event) => setRoutineDraft({ ...routineDraft, description: event.target.value })} /></label><div className="form-grid"><label>繰り返し<select value={routineDraft.scheduleType} onChange={(event) => setRoutineDraft({ ...routineDraft, scheduleType: event.target.value })}><option value="daily">毎日</option><option value="weekdays">曜日指定</option></select></label><label>時刻<input type="time" value={routineDraft.dueTime} onChange={(event) => setRoutineDraft({ ...routineDraft, dueTime: event.target.value })} /></label><label>優先度<select value={routineDraft.priority} onChange={(event) => setRoutineDraft({ ...routineDraft, priority: event.target.value })}><option value="">未設定</option>{[1,2,3,4,5].map((value) => <option key={value} value={value}>{value}</option>)}</select></label></div>{routineDraft.scheduleType === "weekdays" && <fieldset className="weekday-picker"><legend>実施する曜日</legend>{weekdayLabels.map((label, day) => <label key={label}><input type="checkbox" checked={routineDraft.weekdays.includes(day)} onChange={() => setRoutineDraft({ ...routineDraft, weekdays: routineDraft.weekdays.includes(day) ? routineDraft.weekdays.filter((item) => item !== day) : [...routineDraft.weekdays, day] })} />{label}</label>)}</fieldset>}<footer className="editor-actions">{editingRoutine && <button className="secondary-button" type="button" onClick={resetRoutineDraft}>編集をやめる</button>}<span /><button className="save-button" type="submit">{editingRoutine ? "更新する" : "繰り返しタスクを追加"}</button></footer></form><div className="routine-list">{routines.length === 0 ? <p className="muted-copy">まだ繰り返しタスクはありません。</p> : routines.map((routine) => <div key={routine.id}><div><strong>{routine.title}</strong><span>{routine.schedule_type === "daily" ? "毎日" : routine.weekdays.split(",").map((day) => weekdayLabels[Number(day)]).join("・")}{routine.default_due_time && ` · ${routine.default_due_time}`}</span></div><div className="routine-actions"><button className="icon-button" type="button" onClick={() => openRoutineEdit(routine)}>編集</button><button className="icon-button" type="button" onClick={() => void toggleRoutine(routine)}>{routine.active ? "停止" : "再開"}</button><button className="icon-button" type="button" onClick={() => void deleteRoutine(routine)}>削除</button></div></div>)}</div></Modal>}
  </main>;
}
