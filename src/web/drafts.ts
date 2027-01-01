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
type Drafts = ReadonlyMap<string, Draft>;

/** 変えるたびに作り直すので、ある時点のものを持っておける */
let drafts: Drafts = new Map();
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
  const next = new Map(drafts);
  if (draft) next.set(item, draft);
  else next.delete(item);
  drafts = next;
  for (const listener of listeners) listener();
}

/** 打ちかけの文字を、すべて捨てる */
export function discardDrafts(): void {
  for (const item of drafts.keys()) putDraft(item, undefined);
}

/** 空の行が項目になって、値が変わったときに、残っている文字をその値から打ち始めたものとして残す */
export function rebaseDraft(item: string, base: string): void {
  const draft = drafts.get(item);
  if (draft && draft.base !== base) putDraft(item, { ...draft, base });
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

/**
 * その項目に打った文字。item は、画面にあるほかの項目と重ならない名前。
 * isFixed は、欄を変えられないか。直すことも取り消すこともできないので、文字を残さない
 */
export function useDraft(item: string, value: string, isFixed = false): Draft | undefined {
  const read = () => drafts.get(item);
  // 画面のない所でも描けるよう、同じ読み方を 2 つとも渡す
  const kept = useSyncExternalStore(subscribe, read, read);
  useLayoutEffect(() => show(item), [item]);
  const isOutdated = kept !== undefined && (isFixed || kept.base !== value);
  // 隠すだけにすると、やり直して値が戻ったときに、捨てた文字がまた出る
  useLayoutEffect(() => {
    if (isOutdated) putDraft(item, undefined);
  }, [item, isOutdated]);
  return isOutdated ? undefined : kept;
}

/** 今ある、打ちかけの文字。あとで hasTypedSince に渡す */
export const draftsNow = (): Drafts => drafts;

/** そのときからあとに、文字を打って、まだ確定していないか。取り消した文字と、前から残っている文字は数えない */
export const hasTypedSince = (then: Drafts): boolean =>
  [...drafts].some(
    ([item, { text, base, rejected }]) =>
      (text !== base || rejected !== undefined) && then.get(item)?.text !== text,
  );
