// 利用者の手がふさがっているか。入力や操作の途中でほかの変更を反映すると、打ちかけの文字や、
// つかんでいるテーブルの行き先が失われる。ここに挙げたどれかの間は、反映を待つ。
import { flushSync } from "react-dom";
import { hasUnsettled } from "./unsettled.ts";

let pressing = false;
let composing: EventTarget | null = null;

/** 見張りを始める。やめるための関数を返す */
export function watchHands(): () => void {
  const press = () => {
    pressing = true;
  };
  const release = () => {
    pressing = false;
  };
  // 画面の外で離すと pointerup が届かないことがあるので、ボタンを押していない動きでも離したとみなす
  const move = (e: PointerEvent) => {
    if (e.buttons === 0) pressing = false;
  };
  const compose = (e: CompositionEvent) => {
    composing = e.target;
  };
  const composed = () => {
    composing = null;
  };
  const events = [
    ["pointerdown", press],
    ["pointerup", release],
    ["pointercancel", release],
    ["pointermove", move],
    ["compositionstart", compose],
    ["compositionend", composed],
  ] as [string, EventListener][];
  // 図の部品がイベントを止めても届くよう、先に受け取る
  for (const [type, listen] of events) window.addEventListener(type, listen, true);
  return () => {
    for (const [type, listen] of events) window.removeEventListener(type, listen, true);
    pressing = false;
    composing = null;
  };
}

/** テーブル、線、行などをつかんでいるか、文字の変換中か、打ちかけか断られた文字が欄に残っているか */
export const isMidway = (): boolean =>
  pressing ||
  // 変換中の欄が消えると、終わりの知らせが届かない
  (composing !== null && composing === document.activeElement) ||
  hasUnsettled();

export const isDialogOpen = (): boolean => document.querySelector("dialog[open]") !== null;

/**
 * ほかの変更を反映する。表の行が増減しても、使っている欄は変わらない(rows.ts)。
 * 編集欄ごとなくなったら、図に移る
 */
export function keepingFocus(update: () => void): void {
  const from = document.activeElement;
  flushSync(update);
  if (from && !from.isConnected && document.activeElement === document.body)
    document.querySelector<HTMLElement>(".canvas .react-flow")?.focus({ preventScroll: true });
}
