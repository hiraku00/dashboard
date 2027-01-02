"use client";

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

const FOCUSABLE = "a[href],button,input,select,textarea,[tabindex]";

/** 閉じると消える入力があるときだけ確かめる。閉じてよければ true */
export function confirmDiscard(dirty: boolean) {
  return !dirty || window.confirm("入力した内容は保存されません。閉じますか？");
}

/** 画面に重ねて出すダイアログの枠。開いている間だけ描く(`{open && <Modal …>}`)。
 *
 *  - 開いたら中へフォーカスを移し、Tab で裏の画面へ出ないようにし、閉じたら開いたボタンへ戻す。
 *    最初の入力欄ではなく枠に移すのは、スマホで開くたびにキーボードが出ないようにするため(出したい画面は autoFocus を付ける)。
 *  - Esc と、外側を押したときに onClose を呼ぶ。入力の確認(confirmDiscard)や、保存中に閉じないことは、呼ぶ側の onClose で決める。
 *  - 外側は「外側で押し始めて外側で離した」ときだけ。入力欄の文字をなぞって外側で離しても閉じない。 */
export function Modal({ labelledBy, className, onClose, children }: { labelledBy: string; className?: string; onClose: () => void; children: ReactNode }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const pressedOutside = useRef(false);
  // 中の autoFocus は effect より先に働くので、開いたボタンは最初の描画のときに控える。
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  const close = useEffectEvent(onClose);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      // 日本語の変換中の Esc・Tab は、変換の操作として使う(Safari は isComposing ではなく 229 で知らせることがある)。
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") { close(); return; }
      if (event.key !== "Tab") return;
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.tabIndex >= 0 && !item.matches(":disabled"));
      const first = items[0];
      const last = items.at(-1);
      const current = document.activeElement;
      const outside = !dialog.contains(current);
      if (!first || !last) event.preventDefault();
      else if (event.shiftKey && (outside || current === first || current === dialog)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (outside || current === last)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);

  return (
    <div className="modal-backdrop" role="presentation"
      onPointerDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
      onClick={(event) => { if (event.target === event.currentTarget && pressedOutside.current) onClose(); }}>
      <div ref={dialogRef} className={className ? `editor ${className}` : "editor"} role="dialog" aria-modal="true" aria-labelledby={labelledBy} tabIndex={-1}>
        {children}
      </div>
    </div>
  );
}
