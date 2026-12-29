// 開いている間にほかで変わったファイルを、画面のモデルに反映する。
// 編集と同じように、変わっていないものは前のオブジェクトを使い回す。描き直しと「何が変わったか」は、
// 同じオブジェクトかどうかで決まるので、読み直したモデルをそのまま使うと、全部が変わったことになる。
import { type Message, message } from "../i18n/message.ts";
import { countItems } from "./changes.ts";
import { visible } from "./compare/safe-text.ts";
import { fillLayout, placeAdded } from "./layout.ts";
import { type Item, itemsOf, type Model, own, type Position, relationKey } from "./model.ts";
import { serializeModel, writeDomain, writeRelation, writeTable, writeView } from "./serialize.ts";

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
  // 位置の書かれていないものは、今の場所のままにする
  const known: Layout = {};
  for (const { name } of itemsOf(file)) {
    const position = own(file.layout, name) ?? own(saved.layout, name);
    if (position) known[name] = position;
  }
  const base = reuse(saved, fillLayout({ ...file, layout: known }));
  const moved = Object.entries(present.layout).filter(
    ([name, p]) =>
      !samePosition(p, own(saved.layout, name)) &&
      own(base.layout, name) !== undefined &&
      !samePosition(p, own(base.layout, name)),
  );
  if (moved.length === 0) return { saved: base, present: base };
  if (base === saved) return { saved, present };
  return { saved: base, present: { ...base, layout: { ...base.layout, ...Object.fromEntries(moved) } } };
}

/** ほかの変更で変わったところ。人が見るまでの分をためる */
export interface OutsideChange {
  /** テーブルとビューの名前ごとの、変わり方。moved は、図の位置だけが変わったもの */
  items: ReadonlyMap<string, { how: "added" | "changed" | "moved" | "removed"; item: Item }>;
  /** 変わったリレーションの relationKey の値 */
  relations: ReadonlySet<string>;
  domains: boolean;
  settings: boolean;
}

export function outsideChange(before: Model, after: Model): OutsideChange {
  const items = new Map<string, { how: "added" | "changed" | "moved" | "removed"; item: Item }>();
  const old = new Map(itemsOf(before).map((t) => [t.name, t]));
  for (const item of itemsOf(after)) {
    const was = old.get(item.name);
    old.delete(item.name);
    if (!was) items.set(item.name, { how: "added", item });
    else if (was !== item) items.set(item.name, { how: "changed", item });
    else if (!samePosition(own(before.layout, item.name), own(after.layout, item.name)))
      items.set(item.name, { how: "moved", item });
  }
  for (const [name, item] of old) items.set(name, { how: "removed", item });
  const [left, now] = [new Set(before.relations), new Set(after.relations)];
  const relations = [
    ...after.relations.filter((r) => !left.has(r)),
    ...before.relations.filter((r) => !now.has(r)),
  ];
  return {
    items,
    relations: new Set(relations.map(relationKey)),
    domains: before.domains !== after.domains,
    settings: before.name !== after.name || before.schema !== after.schema,
  };
}

/** 続けて起きた変更を 1 つにまとめる */
export function addChange(first: OutsideChange, next: OutsideChange): OutsideChange {
  const items = new Map(first.items);
  for (const [name, { how, item }] of next.items) {
    const was = items.get(name)?.how;
    if (was === "added" && how === "removed") items.delete(name);
    else if (was === "added") items.set(name, { how: was, item });
    else if (was === "removed" || (was === "changed" && how === "moved"))
      items.set(name, { how: "changed", item });
    else items.set(name, { how, item });
  }
  return {
    items,
    relations: new Set([...first.relations, ...next.relations]),
    domains: first.domains || next.domains,
    settings: first.settings || next.settings,
  };
}

/** 反映して、人がまだ確認していないほかの変更 */
export interface Unchecked {
  /** 最後に確認したときの内容。続けて反映しても、別の編集をしても変わらない */
  base: Model;
  change: OutsideChange;
  /** ほかで変わった位置の、確認したときの値と、最後に反映した値 */
  moves: ReadonlyMap<string, { from: Position; to: Position }>;
}

/** 反映した変更を足す。before は反映する前、after は反映したあとの画面の内容 */
export function addUnchecked(earlier: Unchecked | undefined, before: Model, after: Model): Unchecked {
  const base = earlier?.base ?? before;
  const change = outsideChange(before, after);
  const moves = new Map(earlier?.moves);
  for (const [name, to] of Object.entries(after.layout)) {
    const [from, was] = [own(base.layout, name), own(before.layout, name)];
    if (from && was && !samePosition(was, to)) moves.set(name, { from, to });
  }
  return { base, change: earlier ? addChange(earlier.change, change) : change, moves };
}

/** 確認していない変更のうち、今も残っているもの */
export interface Remaining {
  base: Model;
  /** ほかで変わったところ。人があとで編集しただけのものは入らない */
  change: OutsideChange;
  /** ほかで動いたもの。人があとで動かしたものは入らない */
  moved: readonly Item[];
}

/** 確認したときの内容との違いが、もう残っていなければ undefined */
export function remainingOf({ base, change, moves }: Unchecked, present: Model): Remaining | undefined {
  const now = outsideChange(base, reuse(base, present));
  const items = new Map([...now.items].filter(([, { how }]) => how !== "moved"));
  const moved = itemsOf(present).filter(({ name }) => {
    const move = moves.get(name);
    return move && !samePosition(move.from, move.to) && samePosition(own(present.layout, name), move.to);
  });
  if (items.size + now.relations.size + moved.length === 0 && !now.domains && !now.settings) return undefined;
  const known = ([name]: [string, unknown]) => (change.items.get(name)?.how ?? "moved") !== "moved";
  return {
    base,
    change: {
      items: new Map([...items].filter(known)),
      relations: new Set([...now.relations].filter((key) => change.relations.has(key))),
      domains: change.domains && now.domains,
      settings: change.settings && now.settings,
    },
    moved,
  };
}

/** ほかで動いたものを、確認したときの位置に戻す。人があとで動かしたものは、そのままにする */
export function returnMoved(model: Model, { base }: Pick<Remaining, "base">, names: Iterable<string>): Model {
  const layout = { ...model.layout };
  for (const name of names) {
    const position = own(base.layout, name);
    if (position && Object.hasOwn(layout, name)) layout[name] = position;
  }
  return { ...model, layout };
}

/** 消えたものを戻すときの置き場所。確認したときの位置に置き、分からないものは空いた場所に置く */
export function placeReturned(model: Model, base: Model): Model {
  const known = itemsOf(model).flatMap(({ name }): [string, Position][] => {
    const position = own(model.layout, name) ?? own(base.layout, name);
    return position ? [[name, position]] : [];
  });
  return placeAdded({ ...model, layout: Object.fromEntries(known) });
}

const SHOWN = 5;

/**
 * 変わったところを、種類ごとに名前を挙げて表す。消えたものは図に出ないので、必ず文に入れる。
 * places は、図の位置が変わったもの。省くと、位置だけが変わったもの
 */
export function describeOutside(
  { items, relations, domains, settings }: OutsideChange,
  places?: readonly Item[],
): Message[] {
  const list = (how: "added" | "changed" | "removed", key: `outside.${typeof how}`): Message[] => {
    const found = [...items.values()].filter((x) => x.how === how).map(({ item }) => item);
    if (found.length === 0) return [];
    const names = found.slice(0, SHOWN).map((t) => visible(t.logicalName ?? t.name));
    const more = found.length - SHOWN;
    return [message(key, { names: more > 0 ? [...names, message("common.more", { count: more })] : names })];
  };
  const moved = places ?? [...items.values()].filter((x) => x.how === "moved").map(({ item }) => item);
  return [
    ...list("removed", "outside.removed"),
    ...list("added", "outside.added"),
    ...list("changed", "outside.changed"),
    ...(relations.size > 0 ? [message("change.relationships", { count: relations.size })] : []),
    ...(domains ? [message("change.domains")] : []),
    ...(settings ? [message("change.settings")] : []),
    ...(moved.length > 0 ? [message("outside.moved", { what: countItems(moved) })] : []),
  ];
}
