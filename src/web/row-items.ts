// 表の行が、どの項目のものか。欄に打った文字を、行の位置ではなく項目に付けるために使う。
// テーブルとビューのカラムには、開いている間の番号がある。ここでは、番号のないものに名前を付ける。
import { useState } from "react";
import { numbersOf } from "../core/compare/lineage.ts";
import type { Model } from "../core/model.ts";

/** カラムの見分け。改名しても、元に戻しても、並べ替えても変わらない */
export const columnItem = (model: Model, owner: string, column: string): string =>
  `column ${numbersOf(model).get(owner)?.columns.get(column)}`;

/** テーブルの見分け。ファイルを開き直したときだけ変わる */
export const tableItem = (model: Model, table: string): string => `table ${numbersOf(model).get(table)?.id}`;

interface Named {
  readonly name: string;
}
export interface Keyed {
  readonly of: Named;
  readonly key: string;
}

/** 見せたことのあるものの見分け。元に戻すと前のものに戻るので、同じ見分けになる */
const keys = new WeakMap<Named, string>();
let count = 0;

/** 改名したものに、前のものの見分けを引き継ぐ */
export function inheritKey(from: Named, to: Named | undefined): void {
  const key = keys.get(from);
  if (key !== undefined && to) keys.set(to, key);
}

/**
 * 前に見せた並びから、見分けを引き継ぐ。変わっていないもの、同じ名前のもの、見せたことのあるもの、の順に探す。
 * どれでもなければ別のもの。同じ位置にあるだけでは、同じものとみなさない
 */
export function carryKeys(before: readonly Keyed[], now: readonly Named[]): Keyed[] {
  const free = new Set(before);
  const found = new Map<number, string>();
  const match = (isSame: (b: Keyed, one: Named) => boolean) => {
    for (const [at, one] of now.entries()) {
      const was = found.has(at) ? undefined : before.find((b) => free.has(b) && isSame(b, one));
      if (!was) continue;
      free.delete(was);
      found.set(at, was.key);
    }
  };
  match((b, one) => b.of === one);
  match((b, one) => b.of.name === one.name);
  const used = new Set(found.values());
  return now.map((of, at) => {
    const known = keys.get(of);
    const key = found.get(at) ?? (known !== undefined && !used.has(known) ? known : `row ${++count}`);
    used.add(key);
    keys.set(of, key);
    return { of, key };
  });
}

const NONE: readonly Keyed[] = [];

/** 番号のない並び(制約、インデックス、型ドメイン)の、行ごとの見分け */
export function useRowItems(list: readonly Named[]): string[] {
  const [state, setState] = useState<{ list?: readonly Named[]; keyed: readonly Keyed[] }>({ keyed: NONE });
  let { keyed } = state;
  if (state.list !== list) {
    keyed = carryKeys(keyed, list);
    setState({ list, keyed });
  }
  return keyed.map(({ key }) => key);
}
