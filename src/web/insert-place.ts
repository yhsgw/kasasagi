// 差し込む空の行の場所。番号で覚えると、上のカラムが増減したときに、選んだ所からずれる。
// 上にあったカラムで覚え、いちばん近くに残っているものの下に置く。

export interface Known {
  /** 改名しても、元に戻しても変わらない見分け。ほかの変更で消えて戻ったときと、開き直したときは変わる */
  readonly item: string;
  readonly name: string;
}

export interface Place {
  /** 上にあったカラム。上から順。今は消えているものも、戻ったときのために残す */
  readonly above: readonly Known[];
  /** これまでに見せたカラムの見分け */
  readonly seen: ReadonlySet<string>;
  /** 空の行がカラムになった位置。次に描くときに、そのカラムの下へ移る */
  readonly added?: number;
}

/** at は、上にあるカラムの数 */
export const startPlace = (now: readonly Known[], at: number): Place => ({
  above: now.slice(0, at),
  seen: new Set(now.map(({ item }) => item)),
});

/**
 * 前に見せたカラムが、今どこにあるか。見分けで見つからなければ、初めて見るものの中から、同じ名前のものを探す。
 * 前から見せているカラムが同じ名前に変わっても、別のものなので、選ばない
 */
function findNow(was: Known, now: readonly Known[], seen: ReadonlySet<string>): number {
  const at = now.findIndex(({ item }) => item === was.item);
  return at >= 0 ? at : now.findIndex(({ item, name }) => name === was.name && !seen.has(item));
}

/** 今の並びの中での、空の行の位置 */
export function placeIn({ above, seen }: Place, now: readonly Known[]): number {
  for (const was of above.toReversed()) {
    const at = findNow(was, now, seen);
    if (at >= 0) return at + 1;
  }
  return 0;
}

/** 今の並びに合わせて覚え直す。変わらなければ、同じものを返す */
export function renewPlace(place: Place, now: readonly Known[]): Place {
  const added = place.added === undefined ? undefined : now[place.added];
  const above = added ? [...place.above, added] : place.above;
  const { seen } = place;
  const last = above.at(-1);
  // すぐ上のカラムが消えている間は、戻ったときにその下へ戻れるよう、並びを変えず、残っているものだけを新しくする
  const isThere = last !== undefined && findNow(last, now, seen) >= 0;
  const next = isThere
    ? mergeAbove(above, now.slice(0, placeIn({ above, seen }, now)), now, seen)
    : above.map((was) => now[findNow(was, now, seen)] ?? was);
  const isSame =
    place.added === undefined &&
    next.length === place.above.length &&
    next.every((one, i) => one.item === place.above[i]?.item && one.name === place.above[i].name);
  const isSeen = now.every(({ item }) => seen.has(item));
  if (isSame && isSeen) return place;
  return {
    above: isSame ? place.above : next,
    seen: isSeen ? seen : new Set([...seen, ...now.map(({ item }) => item)]),
  };
}

/** 今ある上のカラムに、消えているものを、前にすぐ上にあったものの下に置いて加える */
function mergeAbove(
  above: readonly Known[],
  current: readonly Known[],
  now: readonly Known[],
  seen: ReadonlySet<string>,
): Known[] {
  const gone = new Map<string | undefined, Known[]>();
  let over: string | undefined;
  for (const was of above) {
    const at = findNow(was, now, seen);
    if (at >= 0) over = now[at]?.item;
    else gone.set(over, [...(gone.get(over) ?? []), was]);
  }
  return [...(gone.get(undefined) ?? []), ...current.flatMap((one) => [one, ...(gone.get(one.item) ?? [])])];
}
