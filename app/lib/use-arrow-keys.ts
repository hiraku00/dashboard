"use client";
import { useEffect, useRef, type RefObject } from "react";

/** 矢印キーを自分で使う要素(文字の移動・選択肢の切り替え・再生位置)。ここにいる間は、ページや日付を送らない。 */
const OWNS_ARROWS = "input, textarea, select, video, audio, [contenteditable]:not([contenteditable='false']), [role='slider']";

/** 横にスクロールできる箱の中にいるか(表にフォーカスがあるときは、表の横スクロールを優先する)。 */
function insideHorizontalScroller(element: Element): boolean {
  for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

/** 左右の矢印キーで、画面の ‹ › と同じ移動をする。行き先が無い側は undefined を渡す。
 *  `ref` はその ‹ › を囲む要素: 非表示(`hidden` のタブの中)の間は反応しない。
 *  ダイアログや日付選びを開いている間、修飾キー付き(ブラウザの「戻る」など)、押しっぱなしの繰り返しも対象外。 */
export function useArrowKeys(ref: RefObject<Element | null>, onPrev: (() => void) | undefined, onNext: (() => void) | undefined) {
  const latest = useRef({ onPrev, onNext });
  useEffect(() => { latest.current = { onPrev, onNext }; });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!ref.current || ref.current.closest("[hidden]")) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && (target.closest(OWNS_ARROWS) || insideHorizontalScroller(target))) return;
      if (document.querySelector("[role='dialog'], dialog[open]")) return;
      const move = event.key === "ArrowLeft" ? latest.current.onPrev : latest.current.onNext;
      if (!move) return;
      event.preventDefault();
      move();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ref]);
}
