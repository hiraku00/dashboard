import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TodoApp, type Column, type Routine, type Task } from "@/app/todo-app";

vi.mock("next/navigation", () => ({ usePathname: () => "/todo", useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: ReactNode; className?: string; prefetch?: boolean }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

const columns: Column[] = [{ id: "todo-today", name: "今日やる", kind: "today" }, { id: "todo-done", name: "完了", kind: "done" }];
const task: Task = { id: "t1", columnId: "todo-today", routineId: null, occurrenceDate: "2026-12-01", title: "買い物", description: "", priority: null, dueTime: null, completedAt: null, version: 4 };
const routine: Routine = { id: "r1", title: "体重を測る", description: "", schedule_type: "weekdays", weekdays: "1,3", priority: null, default_due_time: null, active: 1, version: 2 };

const requests: Array<{ url: string; method: string; body: unknown }> = [];
let confirm: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  requests.length = 0;
  confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return Response.json(url.startsWith("/api/todos/board") ? { columns, tasks: [task] } : { routines: [routine] });
  }));
  render(<TodoApp initialDate="2026-12-01" initialColumns={columns} initialTasks={[task]} initialRoutines={[routine]} />);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const pressOutside = () => { const backdrop = screen.getByRole("dialog").parentElement!; fireEvent.pointerDown(backdrop); fireEvent.click(backdrop); };
const nameField = () => within(screen.getByRole("dialog")).getByLabelText("タスク名") as HTMLInputElement;

test("書きかけのタスクは、外側を押しても確かめるまで消えない", () => {
  fireEvent.click(screen.getByRole("button", { name: /買い物/ }));
  pressOutside();
  expect(screen.queryByRole("dialog")).toBeNull();       // 何も変えていなければ、聞かずに閉じる
  expect(confirm).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: /買い物/ }));
  fireEvent.change(nameField(), { target: { value: "買い物と掃除" } });
  pressOutside();
  fireEvent.keyDown(nameField(), { key: "Escape" });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(nameField().value).toBe("買い物と掃除");

  confirm.mockReturnValue(true);
  pressOutside();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("N キーで新しいタスクを開く。ダイアログを開いている間は、書きかけを空の新規に置き換えない", () => {
  fireEvent.keyDown(document.body, { key: "n" });
  expect(nameField().value).toBe("");
  fireEvent.change(nameField(), { target: { value: "書きかけ" } });
  fireEvent.keyDown(within(screen.getByRole("dialog")).getByRole("button", { name: "保存する" }), { key: "n" });
  expect(nameField().value).toBe("書きかけ");
});

test("保存すると、確かめずに閉じて、版番号つきで送る", async () => {
  fireEvent.click(screen.getByRole("button", { name: /買い物/ }));
  fireEvent.change(nameField(), { target: { value: "買い物と掃除" } });
  fireEvent.submit(nameField().closest("form")!);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(confirm).not.toHaveBeenCalled();
  expect(requests.find((request) => request.method === "PATCH")).toMatchObject({ url: "/api/todos/tasks/t1", body: { title: "買い物と掃除", version: 4 } });
});

test("繰り返しタスクの編集も、書きかけなら確かめ、閉じたら次は空の入力から始まる", () => {
  fireEvent.click(screen.getByRole("button", { name: "繰り返し" }));
  const edit = () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "編集" }));
  edit();
  expect(nameField().value).toBe("体重を測る");
  fireEvent.change(nameField(), { target: { value: "体重と血圧" } });
  pressOutside();
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(nameField().value).toBe("体重と血圧");

  confirm.mockReturnValue(true);
  pressOutside();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "繰り返し" }));
  expect(nameField().value).toBe("");
  confirm.mockClear();
  pressOutside();                                         // 開いただけなら聞かない
  expect(confirm).not.toHaveBeenCalled();
});
