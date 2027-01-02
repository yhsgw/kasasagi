// まだ確定していない文字の届け出先。TextField が、打ちかけの文字と断られた理由をここに届け、
// 保存、ほかの変更の反映、「元に戻す」は、画面の要素を探さずに、ここを見て決める。
// 届くのは、画面を描き直したとき。欄を離れて断られても、描き直すまでは、ここには出ない。

/** 欄に残っている文字のようす。確定した欄では、unfinished が false で、rejected はない */
export interface FieldState {
  /** 打ったが、まだ確定していない文字があるか */
  unfinished: boolean;
  /** 断られた理由。見ている人の言語の文 */
  rejected: string | undefined;
}

/** いま画面にある TextField のすべて */
const fields = new Map<HTMLElement, FieldState>();
/** 断られた文字がなくなるのを待っている欄と、なくなったらすること */
const awaited = new Map<() => void, HTMLElement>();

/** 描き直す間は、取り消してから届け直すので、終わってから見る */
function look(): void {
  if (awaited.size === 0) return;
  queueMicrotask(() => {
    for (const [act, field] of [...awaited]) {
      if (fields.get(field)?.rejected !== undefined) continue;
      awaited.delete(act);
      act();
    }
  });
}

/** その欄の断られた文字がなくなったら、1 回だけ act を呼ぶ。返した関数で、待つのをやめる */
export function onceSettled(field: HTMLElement, act: () => void): () => void {
  awaited.set(act, field);
  look();
  return () => void awaited.delete(act);
}

/** 欄のようすを届ける。欄がなくなるか、ようすが変わる前に、返した関数で取り消す */
export function reportField(field: HTMLElement, state: FieldState): () => void {
  fields.set(field, state);
  look();
  return () => {
    // 同じ欄が届け直したあとなら、新しいほうを残す
    if (fields.get(field) === state) fields.delete(field);
    look();
  };
}

/** その欄のようす。TextField でなければ undefined */
export const fieldState = (field: HTMLElement): FieldState | undefined => fields.get(field);

/** 打ちかけか断られた文字が、どこかの欄に残っているか */
export const hasUnsettled = (): boolean =>
  [...fields.values()].some((s) => s.unfinished || s.rejected !== undefined);

export const hasRejected = (): boolean => firstRejected() !== undefined;

/** 断られた文字が残っている欄。いくつもあれば、画面の並びで先のもの */
export function firstRejected(): { field: HTMLElement; reason: string } | undefined {
  let first: { field: HTMLElement; reason: string } | undefined;
  for (const [field, { rejected }] of fields) {
    if (rejected === undefined) continue;
    const isBefore = first && field.compareDocumentPosition(first.field) & field.DOCUMENT_POSITION_FOLLOWING;
    if (!first || isBefore) first = { field, reason: rejected };
  }
  return first;
}
