// 差し込む空の行の場所。番号で覚えると、上のカラムが増減したときに、選んだ所からずれる。
// 上にあったカラムで覚え、いちばん近くに残っているものの下に置く。

export interface Known {
  /** 改名しても、元に戻しても変わらない見分け */
  readonly item: string;
  /** 開き直すと見分けが変わるので、そのときは名前で探す */
  readonly name: string;
}

const WAYS: readonly ((a: Known, b: Known) => boolean)[] = [
  (a, b) => a.item === b.item,
  (a, b) => a.name === b.name,
];

/** above は、上にあったカラムを上から順に並べたもの。now の中での、空の行の位置を返す */
export function placeBelow(above: readonly Known[], now: readonly Known[]): number {
  for (const isSame of WAYS) {
    for (const was of above.toReversed()) {
      const at = now.findIndex((one) => isSame(was, one));
      if (at >= 0) return at + 1;
    }
  }
  return 0;
}

/**
 * 次に覚えておく並び。すぐ上のカラムがあれば、今の並びに改める。なければ、元に戻したときに
 * その下へ戻れるよう、前のものを残す。変わらなければ、同じものを返す
 */
export function keepAbove(above: readonly Known[], now: readonly Known[]): readonly Known[] {
  const last = above.at(-1);
  const at = placeBelow(above, now);
  const over = now[at - 1];
  if (!last || !over || !WAYS.some((isSame) => isSame(last, over))) return above;
  const next = now.slice(0, at);
  const isSame =
    next.length === above.length &&
    next.every((one, i) => one.item === above[i]?.item && one.name === above[i].name);
  return isSame ? above : next;
}
