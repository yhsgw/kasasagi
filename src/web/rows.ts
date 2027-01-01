// 行の増減する表の、フォーカス。行のキーを項目の見分けにすると、行が動いても、React がフォーカスを保つ。
// ここでは、フォーカスのある行そのものが消えたときに、移る先を決める。
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

const ROW = "tr, .key-row";

/**
 * フォーカスのある行が消えたら、rest があれば、そこへ移す。続けて打った文字が、ほかの項目の名前や値にならない所を選ぶ。
 * 「削除」のボタンだけは、続けて消せるよう、同じ所に来た行の「削除」へ移す
 */
export function useLostRow(table: RefObject<HTMLElement | null>, rest?: string): void {
  const used = useRef<{ field: HTMLElement; row: Element; at: number }>(undefined);
  const rowsIn = () => [...(table.current?.querySelectorAll(ROW) ?? [])];
  const enter = useRef((_e: FocusEvent) => {});
  enter.current = ({ target }) => {
    const field = target as HTMLElement;
    const row = field.closest(ROW);
    used.current = row ? { field, row, at: rowsIn().indexOf(row) } : undefined;
  };
  useEffect(() => {
    const element = table.current;
    const listen = (e: FocusEvent) => enter.current(e);
    element?.addEventListener("focusin", listen);
    return () => element?.removeEventListener("focusin", listen);
  }, [table]);
  useLayoutEffect(() => {
    const was = used.current;
    if (was?.row.isConnected) was.at = rowsIn().indexOf(was.row);
    if (!was || was.row.isConnected) return;
    used.current = undefined;
    if (document.activeElement !== document.body) return;
    const next = was.field.classList.contains("danger") ? rowsIn()[was.at] : undefined;
    const blank = rest === undefined ? null : table.current?.querySelector<HTMLElement>(rest);
    (next?.querySelector<HTMLElement>(".danger") ?? blank)?.focus();
  });
}

/** 入力用の空の行の、物理名の欄 */
export const BLANK = "tr:not([data-column]) [data-cell=name]";
