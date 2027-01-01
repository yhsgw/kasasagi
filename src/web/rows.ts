// 行の増減する表の、フォーカス。行のキーを項目の見分けにすると、行が動いても、React がフォーカスを保つ。
// ここでは、フォーカスのある行や欄そのものが消えたときに、移る先を決める。
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

const ROW = "tr, .key-row";
const rowsIn = (table: HTMLElement) => [...table.querySelectorAll<HTMLElement>(ROW)];

/**
 * フォーカスのある行が消えたら、同じ所に来た行へ移す。欄やボタンではなく行そのものなので、続けて何を打っても、
 * ほかの項目は変わらず、Tab でその行の欄に入れる。欄だけが消えたか、押せなくなったときも、その行へ移す。
 * 「削除」のボタンだけは、続けて消せるよう、同じ所に来た行の「削除」へ移す
 */
export function useLostRow(table: RefObject<HTMLElement | null>): void {
  /** 最後に使った欄。at は、行が消える前の位置 */
  const used = useRef<{ field: HTMLElement; row: HTMLElement; at: number }>(undefined);
  useEffect(() => {
    const element = table.current;
    const enter = ({ target }: FocusEvent) => {
      const field = target as HTMLElement;
      const row = field.closest<HTMLElement>(ROW);
      used.current = row && element ? { field, row, at: rowsIn(element).indexOf(row) } : undefined;
    };
    const leave = ({ relatedTarget: to }: FocusEvent) => {
      // ダイアログを閉じると戻ってくるので、覚えておく
      if (to instanceof Element && !to.closest("dialog")) used.current = undefined;
    };
    element?.addEventListener("focusin", enter);
    element?.addEventListener("focusout", leave);
    return () => {
      element?.removeEventListener("focusin", enter);
      element?.removeEventListener("focusout", leave);
    };
  }, [table]);
  useLayoutEffect(() => {
    const was = used.current;
    const element = table.current;
    if (!was || !element) return;
    const rows = rowsIn(element);
    const isThere = was.row.isConnected;
    if (isThere) was.at = rows.indexOf(was.row);
    if (isThere && was.field.isConnected && !was.field.matches(":disabled")) return;
    const active = document.activeElement;
    if (active !== document.body && active !== was.field) return;
    const row = isThere ? was.row : rows[Math.min(was.at, rows.length - 1)];
    const again =
      isThere || !was.field.matches(".danger") ? undefined : row?.querySelector<HTMLElement>(".danger");
    if (again) again.focus();
    else rest(row ?? element);
  });
}

/** 入力を受けない要素に、フォーカスを置く */
function rest(element: HTMLElement): void {
  // Delete は、編集欄の中でも、欄の外では選んでいるテーブルを消す。続けて打っただけでは消さない
  const stop = (e: KeyboardEvent) => {
    if (e.target === element && e.key === "Delete") e.stopPropagation();
  };
  element.addEventListener("keydown", stop);
  element.addEventListener(
    "blur",
    () => {
      element.removeEventListener("keydown", stop);
      element.removeAttribute("tabindex");
    },
    { once: true },
  );
  element.tabIndex = -1;
  element.focus();
}
