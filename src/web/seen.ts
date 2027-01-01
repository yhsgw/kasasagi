// 何かを始めたときに見ていたもの。答えを待つ間に利用者やほかの人が何かを変えていたら、その答えはもう当てられない。
// 始めたときと今を比べ、古くなったかをここで決める。どれが変わったら古いとみなすかは、使う側が選ぶ。
import { useCallback, useEffect, useRef } from "react";
import type { Model } from "../core/model.ts";
import type { Doc } from "./useDocument.ts";

export interface Seen {
  /** ファイルの版。null は、ファイルがなかったとき */
  readonly revision: string | null;
  /** 図の内容 */
  readonly content: Model;
}

/** 今見ているもの。まだ開いていなければ undefined */
export const seenIn = (doc: Doc | undefined): Seen | undefined =>
  doc && { revision: doc.revision, content: doc.history.present };

/** 挙げたもののどれかが、始めたときから変わったか */
export const hasChanged = (then: Seen | undefined, now: Seen | undefined, ...what: (keyof Seen)[]): boolean =>
  what.some((key) => then?.[key] !== now?.[key]);

/** この部品を使う画面が、まだ開いているか。答えを待つ間に閉じたかを確かめる */
export function useIsOpen(): () => boolean {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return useCallback(() => open.current, []);
}
