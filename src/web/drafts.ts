// 入力欄に打った、まだ確定していない文字を、項目ごとに持つ。
// 欄の部品に持たせると、行が増減して同じ欄が別の項目のものになったときに、文字が隣の項目に移ってしまう。
import { useLayoutEffect, useSyncExternalStore } from "react";
import type { Text } from "../i18n/message.ts";

export interface Draft {
  text: string;
  /** 打ち始めたときの値。元に戻すなどで値が変わったら、打ちかけの文字は捨てる */
  base: string;
  /** 断られた理由。直すか Esc で取り消すまで、打った文字と一緒に残す */
  rejected?: Text | undefined;
}

const drafts = new Map<string, Draft>();
/** 項目ごとの、その項目を見せている欄の数 */
const shown = new Map<string, number>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 打った文字を置く。undefined なら捨てる */
export function putDraft(item: string, draft: Draft | undefined): void {
  if (drafts.get(item) === draft) return;
  if (draft) drafts.set(item, draft);
  else drafts.delete(item);
  for (const listener of listeners) listener();
}

function show(item: string): () => void {
  shown.set(item, (shown.get(item) ?? 0) + 1);
  return () => {
    const rest = (shown.get(item) ?? 0) - 1;
    if (rest > 0) shown.set(item, rest);
    else shown.delete(item);
    // 行がずれて、同じ項目が別の欄に移っただけなら残す。描き終えても、どの欄にもなければ捨てる
    queueMicrotask(() => {
      if (!shown.has(item)) putDraft(item, undefined);
    });
  };
}

/** その項目に打った文字。item は、画面にあるほかの項目と重ならない名前 */
export function useDraft(item: string, value: string): Draft | undefined {
  const kept = useSyncExternalStore(subscribe, () => drafts.get(item));
  useLayoutEffect(() => show(item), [item]);
  return kept?.base === value ? kept : undefined;
}
