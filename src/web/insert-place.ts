// 差し込む空の行の場所。番号で覚えると、上のカラムが増減したときに、選んだ所からずれる。
// 上にあったカラムの見分けを、上から順に覚え、いちばん近くに残っているものの下に置く。

/** now の中での、空の行の位置 */
export function placeBelow(above: readonly string[], now: readonly string[]): number {
  return now.indexOf(above.findLast((item) => now.includes(item)) ?? "") + 1;
}

/**
 * 上のカラムが増えたか動いたら、今の並びで覚え直す。消えただけなら、元に戻したときにその下へ戻れるよう、
 * 消えたものも残す。変わらなければ、同じものを返す
 */
export function renewAbove(above: readonly string[], now: readonly string[]): readonly string[] {
  const current = now.slice(0, placeBelow(above, now));
  const left = above.filter((item) => now.includes(item));
  return left.length === current.length && left.every((item, i) => item === current[i]) ? above : current;
}
