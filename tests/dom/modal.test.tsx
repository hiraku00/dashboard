// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Modal, confirmDiscard } from "@/app/modal";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Screen({ onClose = () => {}, autoFocus = false }: { onClose?: () => void; autoFocus?: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>開く</button>
    {open && <Modal labelledBy="t" onClose={() => { onClose(); setOpen(false); }}>
      <h2 id="t">題名</h2>
      <button type="button">先頭</button>
      <input aria-label="名前" autoFocus={autoFocus} />
      <button type="button" disabled>押せない</button>
      <button type="button">最後</button>
      <button type="button" tabIndex={-1}>Tabで止まらない</button>
    </Modal>}
    <button type="button">裏のボタン</button>
  </>;
}

function open(props: Parameters<typeof Screen>[0] = {}) {
  render(<Screen {...props} />);
  const opener = screen.getByRole("button", { name: "開く" });
  opener.focus();
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole("dialog", { name: "題名" }) };
}

test("開くとダイアログへ、閉じると開いたボタンへフォーカスが移る", () => {
  const { opener, dialog } = open();
  expect(document.activeElement).toBe(dialog);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("autoFocus の入力欄があればそこに置いたままにし、閉じれば開いたボタンへ戻る", () => {
  const { opener } = open({ autoFocus: true });
  expect(document.activeElement).toBe(screen.getByLabelText("名前"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(opener);
});

test("Tab は端で折り返し、裏の画面へ出ない", () => {
  const { dialog } = open();
  const first = screen.getByRole("button", { name: "先頭" });
  const last = screen.getByRole("button", { name: "最後" });
  fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "Tab" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(last);
  // 途中の移動はブラウザに任せる(止めない)
  first.focus();
  expect(fireEvent.keyDown(first, { key: "Tab" })).toBe(true);
  // 何かの拍子に裏へ出ていても、次の Tab で中へ戻る
  screen.getByRole("button", { name: "裏のボタン" }).focus();
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(document.activeElement).toBe(first);
});

test("外側を押したときだけ閉じる。中で押し始めて外側で離した(文字をなぞった)ときは閉じない", () => {
  const onClose = vi.fn();
  const { dialog } = open({ onClose });
  const backdrop = dialog.parentElement!;
  fireEvent.pointerDown(screen.getByLabelText("名前"));
  fireEvent.click(backdrop);
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.pointerDown(backdrop);
  fireEvent.click(backdrop);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("日本語の変換中の Esc では閉じない", () => {
  const onClose = vi.fn();
  open({ onClose });
  fireEvent.keyDown(screen.getByLabelText("名前"), { key: "Escape", isComposing: true });
  fireEvent.keyDown(screen.getByLabelText("名前"), { key: "Escape", keyCode: 229 });
  expect(onClose).not.toHaveBeenCalled();
});

test("confirmDiscard は、書きかけがあるときだけ確かめる", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  expect(confirmDiscard(false)).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  expect(confirmDiscard(true)).toBe(false);
  confirm.mockReturnValue(true);
  expect(confirmDiscard(true)).toBe(true);
});
