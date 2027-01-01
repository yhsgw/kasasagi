// 行の増減する表の、フォーカス。行のキーを項目の見分けにすると、行が動いても、React がフォーカスを保つ。
// ここでは、フォーカスのある行そのものが消えたときに、移る先を決める。
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/**
 * フォーカスのある行が消えたら、入力用の空の行の物理名へ移す。続けて打った文字が、ほかの項目の名前や値に
 * ならないようにするため。「削除」のボタンだけは、続けて消せるよう、同じ所に来た行の「削除」へ移す
 */
export function useLostRow(body: RefObject<HTMLTableSectionElement | null>): void {
  const used = useRef<{ field: HTMLElement; row: HTMLTableRowElement; at: number }>(undefined);
  useEffect(() => {
    const table = body.current;
    const enter = (e: FocusEvent) => {
      const field = e.target as HTMLElement;
      const row = field.closest("tr");
      used.current = row ? { field, row, at: row.sectionRowIndex } : undefined;
    };
    table?.addEventListener("focusin", enter);
    return () => table?.removeEventListener("focusin", enter);
  }, [body]);
  useLayoutEffect(() => {
    const was = used.current;
    const rows = body.current?.rows;
    if (!was || !rows) return;
    if (was.row.isConnected) {
      was.at = was.row.sectionRowIndex;
      return;
    }
    used.current = undefined;
    if (document.activeElement !== document.body) return;
    const same =
      was.field.classList.contains("danger") && rows[was.at]?.querySelector<HTMLElement>(".danger");
    const blank = [...rows].find((row) => row.dataset.column === undefined);
    (same || blank?.querySelector<HTMLElement>("input[data-cell=name]"))?.focus();
  });
}
