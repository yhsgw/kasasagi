// 開いている間にほかで変わったファイルを、画面のモデルに反映する。
// 編集と同じように、変わっていないものは前のオブジェクトを使い回す。描き直しと「何が変わったか」は、
// 同じオブジェクトかどうかで決まるので、読み直したモデルをそのまま使うと、全部が変わったことになる。
import { type Message, message } from "../i18n/message.ts";
import { countItems } from "./changes.ts";
import type { Renames } from "./compare/diff.ts";
import { numbersOf, renamesBetween, sameBetween } from "./compare/lineage.ts";
import type { Pairing } from "./compare/renames.ts";
import { visible } from "./compare/safe-text.ts";
import { placeAdded, placeArrived, placeBack } from "./layout.ts";
import { type Item, itemsOf, type Model, own, type Position, relationKey } from "./model.ts";
import { serializeModel, writeDomain, writeRelation, writeTable, writeView } from "./serialize.ts";
import { keepingEdits, settle, stillThere, type Touched, touch, tracesOf } from "./traces.ts";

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
  /** ほかで変わった場所。人が戻したり、違いがなくなったりしたものは除いていく */
  touched: Touched;
  /**
   * テーブルとビューの番号ごとの、最後にほかで変わった位置。別のものとして現れたものは、そのとき置いた位置。
   * あとで前のものと組になることがある。chosen は、ファイルに書かれておらず、こちらで場所を決めたとき
   */
  moves: ReadonlyMap<number, { to: Position; chosen: boolean }>;
}

/** 今の名前から、確認したときの名前を引く。その名前のものを人が改名していれば、別のものなので空にする */
function earlierNames(now: Model, base: Model): (name: string) => string {
  const renamed = renamesBetween(now, base).tables;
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
  const moves = new Map(earlier?.moves);
  for (const [name, { id }] of numbersOf(after)) {
    const [was, to] = [own(before.layout, name), own(after.layout, name)];
    if (to && !samePosition(was, to)) moves.set(id, { to, chosen: own(file.layout, name) === undefined });
  }
  return { base, touched: touch(earlier?.touched ?? new Map(), base, before, after), moves };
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
  { base, touched, moves }: Unchecked,
  present: Model,
  pairs: readonly Pairing[] = [],
): Remaining | undefined {
  // 別のものとして現れたものも、同じ名前か、pairs で決めた組なら、前のものと比べる
  const same = sameBetween(present, base, pairs);
  const settled = settle(touched, base, same);
  const now = tracesOf(base, present, renamesBetween(present, base, same));
  const { traces, left } = stillThere(now, new Set(settled.keys()));
  const numbers = numbersOf(present);
  const earlierName = earlierNames(present, base);
  const still = new Map<number, { to: Position; chosen: boolean }>();
  const moved = itemsOf(present).flatMap((item) => {
    const id = numbers.get(item.name)?.id ?? 0;
    const move = moves.get(id);
    if (!move || !samePosition(own(present.layout, item.name), move.to)) return [];
    const from = own(base.layout, earlierName(item.name));
    if (samePosition(from, move.to)) return [];
    still.set(id, move);
    return from ? [{ item, from }] : [];
  });
  if (traces.length + moved.length === 0) return undefined;
  const about = (what: string) => traces.some(({ places }) => places.some((p) => p.startsWith(`${what}\n`)));
  const items = traces.flatMap(({ item }) => (item ? [item] : []));
  return {
    left: { base, touched: new Map([...settled].filter(([place]) => left.has(place))), moves: still },
    target: keepingEdits(base, traces, new Set(settled.keys())),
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
  back?: { moves: Unchecked["moves"]; renames: Renames },
): Model {
  const names = new Set(itemsOf(model).map((t) => t.name));
  const numbers = numbersOf(present);
  const again = [...(back?.renames.tables ?? [])].filter(([now, was]) => {
    const move = back?.moves.get(numbers.get(now)?.id ?? 0);
    const put = move?.chosen && samePosition(own(present.layout, now), move.to);
    return put && names.has(was) && !names.has(now) && own(base.layout, was) !== undefined;
  });
  const dropped = new Set(again.map(([, was]) => was));
  const layout = Object.fromEntries(Object.entries(model.layout).filter(([name]) => !dropped.has(name)));
  const kept = dropped.size === 0 ? model : { ...model, layout };
  return placeAdded(placeBack(kept, base, earlierNames(present, base)));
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
