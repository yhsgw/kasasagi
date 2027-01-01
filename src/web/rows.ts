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
    const leave = ({ target, relatedTarget: to }: FocusEvent) => {
      // 行が動いたとき、窓を離れたとき、ダイアログを開いたときは、戻ってくるので、覚えておく
      if (!(to instanceof Element) || to.closest("dialog")) return;
      used.current = undefined;
      if (isRest(target)) target.removeAttribute("tabindex");
    };
    const isRest = (target: EventTarget | null): target is HTMLElement =>
      target instanceof HTMLElement && (target === element || target.matches(ROW));
    // Delete は、編集欄の中でも、欄の外では選んでいるテーブルを消す。続けて打っただけでは消さない
    const press = (e: KeyboardEvent) => {
      if (e.key === "Delete" && isRest(e.target)) e.stopPropagation();
    };
    element?.addEventListener("focusin", enter);
    element?.addEventListener("focusout", leave);
    element?.addEventListener("keydown", press);
    return () => {
      element?.removeEventListener("focusin", enter);
      element?.removeEventListener("focusout", leave);
      element?.removeEventListener("keydown", press);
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
    const to = again ?? row ?? element;
    if (!again) to.tabIndex = -1;
    to.focus();
  });
}
