// 表の行が、どの項目のものか。欄に打った文字を、行の位置ではなく項目に付けるために使う。
// テーブルとビューのカラムには、開いている間の番号がある。ここでは、番号のないものに名前を付ける。
import { useId, useState } from "react";
import { numbersOf } from "../core/compare/lineage.ts";
import type { Model } from "../core/model.ts";

/** カラムの見分け。改名しても、元に戻しても、並べ替えても変わらない */
export const columnItem = (model: Model, owner: string, column: string): string =>
  `column ${numbersOf(model).get(owner)?.columns.get(column)}`;

interface Named {
  readonly name: string;
}
export interface Keyed {
  readonly of: Named;
  readonly key: string;
}

/**
 * 前の並びから、見分けを引き継ぐ。1 回の編集で変わるのは、どれか 1 つの追加、削除、改名なので、
 * 変わっていないもの、同じ名前のもの、同じ位置で名前だけが変わったもの、の順に探す
 */
export function carryKeys(before: readonly Keyed[], now: readonly Named[], create: () => string): Keyed[] {
  const free = new Set(before);
  const keys = new Map<number, string>();
  const match = (find: (one: Named, at: number) => Keyed | undefined) => {
    for (const [at, one] of now.entries()) {
      const found = keys.has(at) ? undefined : find(one, at);
      if (!found || !free.delete(found)) continue;
      keys.set(at, found.key);
    }
  };
  match((one) => before.find((b) => free.has(b) && b.of === one));
  match((one) => before.find((b) => free.has(b) && b.of.name === one.name));
  if (before.length === now.length) match((_, at) => before[at]);
  return now.map((of, at) => ({ of, key: keys.get(at) ?? create() }));
}

/** 番号のない並び(制約、インデックス、型ドメイン)の、行ごとの見分け */
export function useRowItems(list: readonly Named[]): string[] {
  const id = useId();
  const [state, setState] = useState<{ list: readonly Named[]; keyed: Keyed[]; count: number }>({
    list: [],
    keyed: [],
    count: 0,
  });
  let current = state;
  if (state.list !== list && (list.length > 0 || state.list.length > 0)) {
    let { count } = state;
    const keyed = carryKeys(state.keyed, list, () => `${id} ${++count}`);
    current = { list, keyed, count };
    setState(current);
  }
  return current.keyed.map(({ key }) => key);
}
