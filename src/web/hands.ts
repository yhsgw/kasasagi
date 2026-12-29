// 利用者の手がふさがっているか。入力や操作の途中でほかの変更を反映すると、打ちかけの文字や、
// つかんでいるテーブルの行き先が失われる。ここに挙げたどれかの間は、反映を待つ。
import { flushSync } from "react-dom";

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
  document.querySelector('[data-unfinished="true"], [data-rejected]') !== null;

export const isDialogOpen = (): boolean => document.querySelector("dialog[open]") !== null;

/**
 * update の間、使っている欄を変えない。編集欄の行は位置で決まるので、上の行が増えたり減ったりすると、
 * 同じ欄が別のカラムのものになり、続けて打った文字がそこに入ってしまう。名前で探し直してフォーカスを移す。
 * 欄がなくなっていれば、図に移る
 */
export function keepingFocus(update: () => void): void {
  const from = document.activeElement;
  const dock = from?.closest(".editor-dock");
  const label = dock && from?.getAttribute("aria-label");
  const named = (): HTMLElement[] =>
    [...document.querySelectorAll<HTMLElement>(".editor-dock [aria-label]")].filter(
      (e) => e.getAttribute("aria-label") === label,
    );
  const at = label ? named().indexOf(from as HTMLElement) : -1;
  const chosen = selectionIn(from);
  flushSync(update);
  if (!(from instanceof HTMLElement) || from === document.body) return;
  if (from.isConnected && (at < 0 || from.getAttribute("aria-label") === label)) return;
  const found = at < 0 ? undefined : (named()[at] ?? named()[0]);
  (found ?? document.querySelector<HTMLElement>(".canvas .react-flow"))?.focus({ preventScroll: true });
  if (found && chosen) (found as HTMLInputElement).setSelectionRange(...chosen);
}

/** 文字の欄で選んでいる範囲。Tab で入った欄は全体が選ばれていて、次に打つ文字で置き換わる */
function selectionIn(field: Element | null): [number, number] | undefined {
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return undefined;
  const { selectionStart, selectionEnd } = field;
  return selectionStart === null || selectionEnd === null ? undefined : [selectionStart, selectionEnd];
}
