// 開いている間にほかで変わったファイルを、画面のモデルに反映する。
// 編集と同じように、変わっていないものは前のオブジェクトを使い回す。描き直しと「何が変わったか」は、
// 同じオブジェクトかどうかで決まるので、読み直したモデルをそのまま使うと、全部が変わったことになる。
import { type Message, message } from "../i18n/message.ts";
import { countItems } from "./changes.ts";
import type { Renames } from "./compare/diff.ts";
import { numbersOf, renamesBetween, type Same, sameBetween } from "./compare/lineage.ts";
import type { Pairing } from "./compare/renames.ts";
import { visible } from "./compare/safe-text.ts";
import { placeAdded, placeArrived, placeBack } from "./layout.ts";
import { type Item, itemsOf, type Model, own, type Position, relationKey } from "./model.ts";
import { serializeModel, writeDomain, writeRelation, writeTable, writeView } from "./serialize.ts";
import { alike, keepingEdits, settle, stillThere, type Touch, touched, tracesOf } from "./traces.ts";

type Layout = Model["layout"];

const samePosition = (a: Position | undefined, b: Position | undefined): boolean =>
  a?.x === b?.x && a?.y === b?.y;

/** 書き出した内容。編集のたびに比べるので、変わっていないものを書き出し直さない */
const written = new WeakMap<object, string>();
function textOf<T extends object>(item: T, write: (item: T) => string): string {
  const known = written.get(item);
  if (known !== undefined) return known;
  const text = write(item);
  written.set(item, text);
  return text;
}

/** 同じ名前で内容も同じものは、前のものに置き換える。すべて同じなら、前の並びをそのまま返す */
function keep<T extends object>(
  before: readonly T[],
  after: readonly T[],
  keyOf: (item: T) => string,
  write: (item: T) => string,
): T[] {
  const old = new Map(before.map((item) => [keyOf(item), item]));
  let kept = 0;
  const items = after.map((item) => {
    const was = old.get(keyOf(item));
    if (was === undefined || (was !== item && textOf(was, write) !== textOf(item, write))) return item;
    kept++;
    return was;
  });
  return kept === before.length && kept === after.length ? (before as T[]) : items;
}

const nameOf = (item: { name: string }): string => item.name;

/** after のうち、before と内容の同じところを before のものにする。すべて同じなら before を返す */
export function reuse(before: Model, after: Model): Model {
  const parts = {
    domains: keep(before.domains, after.domains, nameOf, writeDomain),
    tables: keep(before.tables, after.tables, nameOf, writeTable),
    views: keep(before.views, after.views, nameOf, writeView),
    relations: keep(before.relations, after.relations, relationKey, writeRelation),
  };
  const names = Object.keys(after.layout);
  const still =
    names.length === Object.keys(before.layout).length &&
    names.every((n) => samePosition(own(before.layout, n), own(after.layout, n)));
  const same =
    still &&
    parts.domains === before.domains &&
    parts.tables === before.tables &&
    parts.views === before.views &&
    parts.relations === before.relations &&
    before.name === after.name &&
    before.database === after.database &&
    before.schema === after.schema;
  return same ? before : { ...after, ...parts, layout: still ? before.layout : after.layout };
}

/** 図の配置のほかは、同じ内容か */
export function sameDesign(a: Model, b: Model): boolean {
  const design = (m: Model) => serializeModel({ ...m, layout: {} });
  const { layout: _, ...rest } = a;
  const untouched = Object.entries(rest).every(([key, value]) => b[key as keyof Model] === value);
  return untouched || design(a) === design(b);
}

/**
 * ほかで変わったファイルの内容を反映する。saved は、最後に読んだか保存した内容、present は、今の画面の内容。
 * この 2 つの違いは、図の配置だけでなければならない。人が動かした位置は、保存していない編集として残す
 */
export function bring(saved: Model, present: Model, file: Model): { saved: Model; present: Model } {
  const dragged = Object.entries(present.layout).filter(
    ([name, p]) => !samePosition(p, own(saved.layout, name)),
  );
  // 位置の書かれていないものは、今の場所のままにする
  const known: Layout = { ...saved.layout, ...file.layout };
  // 新しいものは、人が動かしたものにも重ねない
  const placed = placeArrived(file, { ...known, ...Object.fromEntries(dragged) }).layout;
  const layout = itemsOf(file).map(({ name }) => [name, own(known, name) ?? own(placed, name)]);
  const base = reuse(saved, { ...file, layout: Object.fromEntries(layout) });
  const moved = dragged.filter(([name, p]) => {
    const position = own(base.layout, name);
    return position !== undefined && !samePosition(p, position);
  });
  if (moved.length === 0) return { saved: base, present: base };
  if (base === saved) return { saved, present };
  return { saved: base, present: { ...base, layout: { ...base.layout, ...Object.fromEntries(moved) } } };
}

/** 反映して、人がまだ確認していないほかの変更 */
export interface Unchecked {
  /** 最後に確認したときの内容。続けて反映しても、別の編集をしても変わらない */
  base: Model;
  /** ほかで変わったところ。古い順。人が戻したり、違いがなくなったりしたものは除いていく */
  touches: readonly Touch[];
  /** テーブルとビューの番号ごとの、最後にほかで変わった位置 */
  moves: ReadonlyMap<number, Move>;
  /** ほかで消えたテーブルとビューの、消える直前の位置。outside は、その位置も、ほかで変わったものか */
  gone: ReadonlyMap<number, { at: Position; outside: boolean }>;
  /** 消えたあとに別の番号で現れて、組になったもの。そのあとで人が改名しても、同じものだと分かる */
  same: Same;
}

interface Move {
  to: Position;
  /** 別のものとして現れたとき。位置が変わったかどうかは、前のものと組になってから決まる */
  came: boolean;
  /** ファイルに書かれておらず、こちらで場所を決めた */
  chosen: boolean;
}

/** 今の名前から、確認したときの名前を引く。その名前のものを人が改名していれば、別のものなので空にする */
function earlierNames(now: Model, base: Model, same?: Same): (name: string) => string {
  const renamed = renamesBetween(now, base, same).tables;
  const taken = new Set(renamed.values());
  return (name) => renamed.get(name) ?? (taken.has(name) ? "" : name);
}

/** 反映した変更を足す。before は反映する前、after は反映したあとの画面の内容、file は読んだファイルの内容 */
export function addUnchecked(
  earlier: Unchecked | undefined,
  before: Model,
  after: Model,
  file: Model = after,
): Unchecked {
  const base = earlier?.base ?? before;
  const [moves, gone] = [new Map(earlier?.moves), new Map(earlier?.gone)];
  const [old, now] = [numbersOf(before), numbersOf(after)];
  const known = sameBetween(before, base, [], earlier?.same);
  for (const [name, { id }] of old) {
    const at = own(before.layout, name);
    if (at && !now.has(name)) gone.set(known.get(id) ?? id, { at, outside: moves.has(id) });
  }
  for (const [name, { id }] of now) {
    const [was, to] = [own(before.layout, name), own(after.layout, name)];
    if (to && !samePosition(was, to))
      moves.set(id, { to, came: !old.has(name), chosen: own(file.layout, name) === undefined });
  }
  const same = sameBetween(after, base, [], known);
  const { touches } = settle([...(earlier?.touches ?? []), ...touched(before, after)], base, same);
  return { base, touches, moves, gone, same };
}

/** ほかで変わったところ。人があとで編集しただけのものは入らない */
export interface OutsideChange {
  /** 今の名前ごとの、テーブルとビューの変わり方。消えたものの名前が今あれば、別の値で引く */
  items: ReadonlyMap<string, { how: "added" | "changed" | "removed"; item: Item }>;
  /** 変わったリレーションの relationKey の値 */
  relations: ReadonlySet<string>;
  domains: boolean;
  settings: boolean;
}

/** 確認していない変更のうち、今も残っているもの */
export interface Remaining {
  /** 残っているものだけの記録。次の編集へ引き継ぐ */
  left: Unchecked;
  /**
   * 選んで戻すときに比べる相手。確認したときの内容だが、ほかの変更と人の編集が 1 つの違いにまとまる所では、
   * 人が変えた項目を今の値にする。そのような所がなければ、left.base と同じオブジェクト
   */
  target: Model;
  change: OutsideChange;
  /** ほかで動いたものと、確認したときの位置。人があとで動かしたものは入らない */
  moved: readonly { item: Item; from: Position }[];
}

/**
 * ほかの変更が、もう 1 つも残っていなければ undefined。人の編集が残っているかどうかは問わない。
 * pairs は、利用者が改名と決めた組。選んで戻す相手を求めるときにだけ渡し、left は引き継がない
 */
export function remainingOf(
  unchecked: Unchecked,
  present: Model,
  pairs: readonly Pairing[] = [],
): Remaining | undefined {
  const { base, moves, gone } = unchecked;
  // 別のものとして現れたものも、同じ名前か、pairs で決めた組なら、前のものと比べる
  const same = sameBetween(present, base, pairs, unchecked.same);
  const settled = settle(unchecked.touches, base, same);
  const outside = new Set(settled.touches.flatMap(({ place }) => [place, alike(place, settled.same)]));
  const now = tracesOf(base, present, renamesBetween(present, base, same));
  const { traces, left } = stillThere(now, outside);
  const touches = settled.touches.filter((t) => left.has(t.place) || left.has(alike(t.place, settled.same)));
  const numbers = numbersOf(present);
  const earlierName = earlierNames(present, base, same);
  const still = new Map<number, Move>();
  const moved = itemsOf(present).flatMap((item) => {
    const id = numbers.get(item.name)?.id ?? 0;
    const move = moves.get(id);
    if (!move || !samePosition(own(present.layout, item.name), move.to)) return [];
    const from = own(base.layout, earlierName(item.name));
    const last = move.came ? gone.get(same.get(id) ?? id) : undefined;
    // 自分で動かした位置のまま現れたのなら、ほかで動いたのではない
    const kept = last && !last.outside && samePosition(last.at, move.to);
    if (from && (kept || samePosition(from, move.to))) return [];
    still.set(id, move);
    return from ? [{ item, from }] : [];
  });
  if (traces.length + moved.length === 0) return undefined;
  const about = (what: string) => traces.some(({ places }) => places.some((p) => p.startsWith(`${what}\n`)));
  const items = traces.flatMap(({ item }) => (item ? [item] : []));
  return {
    left: { base, touches, moves: still, gone, same },
    target: keepingEdits(base, traces, outside),
    change: {
      items: new Map(
        items.map((x) => [
          x.how === "removed" && numbers.has(x.item.name) ? `\n${x.item.name}` : x.item.name,
          x,
        ]),
      ),
      relations: new Set(traces.flatMap(({ relation }) => (relation ? [relation] : []))),
      domains: about("domain"),
      settings: about("setting"),
    },
    moved,
  };
}

/** ほかで動いたものを、確認したときの位置に戻す。人があとで動かしたものは、そのままにする */
export function returnMoved(model: Model, { moved }: Pick<Remaining, "moved">): Model {
  const places = moved.map(({ item, from }): [string, Position] => [item.name, from]);
  return { ...model, layout: { ...model.layout, ...Object.fromEntries(places) } };
}

/**
 * 消えたものを戻すときの置き場所。確認したときの位置に置き、ふさがっていれば、その近くに置く。
 * present は、戻す前の画面の内容。位置の分からないものは、空いた場所に置く。
 * back を渡すと、名前を戻したもののうち、こちらで場所を決めたままのものも、同じように置き直す。
 * 人が動かしたものと、ほかで位置が書かれていたものは、動かさない
 */
export function placeReturned(
  model: Model,
  base: Model,
  present: Model,
  back?: { left: Unchecked; renames: Renames },
): Model {
  const names = new Set(itemsOf(model).map((t) => t.name));
  const numbers = numbersOf(present);
  const again = [...(back?.renames.tables ?? [])].filter(([now, was]) => {
    const move = back?.left.moves.get(numbers.get(now)?.id ?? 0);
    const put = move?.chosen && samePosition(own(present.layout, now), move.to);
    return put && names.has(was) && !names.has(now) && own(base.layout, was) !== undefined;
  });
  const dropped = new Set(again.map(([, was]) => was));
  const layout = Object.fromEntries(Object.entries(model.layout).filter(([name]) => !dropped.has(name)));
  const kept = dropped.size === 0 ? model : { ...model, layout };
  const earlier = earlierNames(present, base, back?.left.same);
  // present にない名前は、戻したばかりのものなので、確認したときの名前と同じ
  return placeAdded(placeBack(kept, base, (name) => (numbers.has(name) ? earlier(name) : name)));
}

const SHOWN = 5;

/** 変わったところを、種類ごとに名前を挙げて表す。消えたものは図に出ないので、必ず文に入れる */
export function describeOutside({ change, moved }: Pick<Remaining, "change" | "moved">): Message[] {
  const { items, relations, domains, settings } = change;
  const list = (how: "added" | "changed" | "removed", key: `outside.${typeof how}`): Message[] => {
    const found = [...items.values()].filter((x) => x.how === how).map(({ item }) => item);
    if (found.length === 0) return [];
    const names = found.slice(0, SHOWN).map((t) => visible(t.logicalName ?? t.name));
    const more = found.length - SHOWN;
    return [message(key, { names: more > 0 ? [...names, message("common.more", { count: more })] : names })];
  };
  return [
    ...list("removed", "outside.removed"),
    ...list("added", "outside.added"),
    ...list("changed", "outside.changed"),
    ...(relations.size > 0 ? [message("change.relationships", { count: relations.size })] : []),
    ...(domains ? [message("change.domains")] : []),
    ...(settings ? [message("change.settings")] : []),
    ...(moved.length > 0
      ? [message("outside.moved", { what: countItems(moved.map(({ item }) => item)) })]
      : []),
  ];
}
