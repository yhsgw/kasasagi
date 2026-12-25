// 元に戻す・やり直しの履歴。モデルは書き換えずに作り直すので、参照を並べるだけで済む。
export interface History<T> {
  past: readonly T[];
  present: T;
  future: readonly T[];
}

const LIMIT = 200;

export const startHistory = <T>(present: T): History<T> => ({ past: [], present, future: [] });

/** 編集を加える。merge が真なら直前の編集とまとめ、1 回で戻るようにする */
export function record<T>(h: History<T>, next: T, merge = false): History<T> {
  if (next === h.present) return h;
  if (merge && h.past.length > 0) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present].slice(-LIMIT), present: next, future: [] };
}

export function undo<T>(h: History<T>): History<T> {
  const previous = h.past.at(-1);
  if (previous === undefined) return h;
  return { past: h.past.slice(0, -1), present: previous, future: [h.present, ...h.future] };
}

export function redo<T>(h: History<T>): History<T> {
  const [next, ...rest] = h.future;
  if (next === undefined) return h;
  return { past: [...h.past, h.present], present: next, future: rest };
}
