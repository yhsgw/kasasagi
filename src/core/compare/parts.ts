// 1 つの違いにまとめて出す項目を、別々に扱うための部品。
// 一覧では、論理名とコメントなどを 1 行で見せる。ほかの変更と自分の編集が同じ行に入ったときに、
// 項目ごとに見分けて、片方だけを戻せるようにする。
import { defaultPrimaryKeyName } from "../dialects/postgresql/check.ts";
import {
  type Column,
  type Index,
  type Item,
  isIndex,
  itemsOf,
  type Model,
  type PrimaryKey,
  type Relation,
  type Table,
  type Unique,
  type View,
} from "../model.ts";
import type { Difference, Names, Renames } from "./diff.ts";
import { pairingsOf, renamesFrom } from "./renames.ts";

/** 違いの中の、値の違う項目 */
export interface Part {
  field: string;
  /** 前のモデルのこの項目だけを、今の値にする。前のモデルの名前で書けないときは、変えない */
  keep(before: Model): Model;
}

type Key = Unique | Index;
type Described = Pick<Item, "logicalName" | "comment">;

/**
 * before と after を比べた違いから、項目を取り出す。項目に分けられない違いなら空。
 * renames は、開いている間の編集から求めた改名で、names は、それを使って比べた結果
 */
export function partsBetween(
  before: Model,
  after: Model,
  renames: Renames,
  names: Names,
): (d: Difference) => Part[] {
  const [was, is] = [before, after].map((m) => new Map(itemsOf(m).map((t) => [t.name, t])));
  const mysql = after.database === "mysql" || after.database === "mariadb";
  const earlierTables = new Map([...names.tables].map(([from, to]) => [to, from]));
  // 一覧では、前の名前が今もほかのものに使われていると、改名とはみなさず、同じ名前のものを組にする
  const listed = renamesFrom(pairingsOf(renames), after, before);
  /** 今の名前から、前の名前を引く。前はその名前が別のものを指していたか、一覧での組と違えば undefined */
  const tableBefore = (name: string): string | undefined => {
    const from = earlierTables.get(name) ?? (names.tables.has(name) ? undefined : name);
    return from === (listed.tables.get(name) ?? name) ? from : undefined;
  };
  const columnBefore = (table: string, name: string): string | undefined => {
    const known = names.columns.get(table);
    const [earlier] = [...(known ?? [])].find(([, to]) => to === name) ?? [];
    const from = earlier ?? (known?.has(name) ? undefined : name);
    return from === (listed.columns.get(table)?.get(name) ?? name) ? from : undefined;
  };

  const inItem =
    (name: string | undefined, change: (t: Item) => Item) =>
    (m: Model): Model => {
      const at = <T extends Item>(list: T[]) => list.map((t) => (t.name === name ? (change(t) as T) : t));
      return { ...m, tables: at<Table>(m.tables), views: at<View>(m.views) };
    };

  const description = (d: Difference): Part[] => {
    const isColumn = d.object === "column";
    const table = isColumn ? (d.table as string) : d.name;
    const from = tableBefore(table);
    const column = isColumn ? columnBefore(table, d.name) : undefined;
    const find = (t: Item | undefined, name: string | undefined): Described | undefined =>
      isColumn ? t?.columns.find((c) => c.name === name) : t;
    const [mine, theirs] = [find(is?.get(table), d.name), find(was?.get(from ?? ""), column)];
    if (!mine || !theirs) return [];
    return (["logicalName", "comment"] as const)
      .filter((field) => mine[field] !== theirs[field])
      .map((field) => {
        const patch = { [field]: mine[field] };
        const change = (t: Item): Item => {
          if (!isColumn) return { ...t, ...patch };
          const columns = t.columns.map((c) => (c.name === column ? { ...c, ...patch } : c));
          return { ...t, columns: columns as Column[] } as Item;
        };
        return { field, keep: inItem(from, change) };
      });
  };

  /** 今のリレーションの両端を、前の名前で書く */
  const endBefore = ({ table, columns }: Relation["child"]): Relation["child"] | undefined => {
    const from = tableBefore(table);
    const found = columns.map((c) => columnBefore(table, c));
    return from === undefined || found.includes(undefined)
      ? undefined
      : { table: from, columns: found as string[] };
  };
  const relation = (d: Difference): Part[] => {
    const [mine, theirs] = [d.mine as Relation, d.theirs as Relation];
    const keep = (patch: Partial<Relation> | undefined) => (m: Model) =>
      patch
        ? { ...m, relations: m.relations.map((r) => (sameRelation(r, theirs) ? { ...r, ...patch } : r)) }
        : m;
    const parts: Part[] = [];
    const [parent, child] = [endBefore(mine.parent), endBefore(mine.child)];
    const ends = parent && child ? { parent, child } : undefined;
    if (!ends || pairsOf(ends) !== pairsOf(theirs)) parts.push({ field: "ends", keep: keep(ends) });
    for (const field of ["onDelete", "onUpdate"] as const)
      if ((mine[field] ?? "noAction") !== (theirs[field] ?? "noAction"))
        parts.push({ field, keep: keep({ [field]: mine[field] }) });
    return parts;
  };

  const primaryKey = (d: Difference): Part[] => {
    const table = d.table as string;
    const [mine, theirs] = [d.mine as PrimaryKey, d.theirs as PrimaryKey];
    const columns = mine.columns.map((c) => columnBefore(table, c));
    const keep = (patch: Partial<PrimaryKey> | undefined) =>
      inItem(tableBefore(table), (t) =>
        "primaryKey" in t && t.primaryKey && patch ? { ...t, primaryKey: { ...t.primaryKey, ...patch } } : t,
      );
    const nameOf = ({ name }: PrimaryKey) =>
      after.database === "postgresql" && name === defaultPrimaryKeyName(table) ? undefined : name;
    const parts: Part[] = [];
    if (columns.join("\n") !== theirs.columns.join("\n"))
      parts.push({
        field: "columns",
        keep: keep(columns.includes(undefined) ? undefined : { columns: columns as string[] }),
      });
    if (nameOf(mine) !== nameOf(theirs)) parts.push({ field: "name", keep: keep({ name: mine.name }) });
    return parts;
  };

  const kindOf = (key: Key): "constraint" | "unique" | "index" => {
    if (!isIndex(key)) return mysql ? "unique" : "constraint";
    return key.unique ? "unique" : "index";
  };
  const key = (d: Difference): Part[] => {
    const table = d.table as string;
    const [mine, theirs] = [d.mine as Key, d.theirs as Key];
    const columns = orderedColumns(mine).map((c) => ({ ...c, name: columnBefore(table, c.name) }));
    const usable = columns.every((c) => c.name !== undefined);
    const keep = (next: Key | undefined) =>
      inItem(tableBefore(table), (t) => (next ? withKey(t, theirs, next) : t));
    const parts: Part[] = [];
    if (textOf(columns) !== textOf(orderedColumns(theirs)))
      parts.push({
        field: "columns",
        keep: keep(usable ? keyLike(theirs, theirs.name, columns as Index["columns"]) : undefined),
      });
    if (kindOf(mine) !== kindOf(theirs))
      parts.push({ field: "kind", keep: keep(keyLike(mine, theirs.name, orderedColumns(theirs))) });
    return parts;
  };

  return (d) => {
    if (d.op !== "change") return [];
    if (d.field === "description" && d.object !== "domain") return description(d);
    if (d.field !== undefined) return [];
    if (d.object === "relation") return relation(d);
    if (d.object === "primaryKey") return primaryKey(d);
    return d.object === "unique" || d.object === "index" ? key(d) : [];
  };
}

const sameRelation = (a: Relation, b: Relation): boolean =>
  a.name === b.name && a.child.table === b.child.table;
const pairsOf = ({ parent, child }: Pick<Relation, "parent" | "child">): string =>
  JSON.stringify([
    parent.table,
    child.table,
    child.columns.map((c, i) => `${c}\n${parent.columns[i]}`).sort(),
  ]);

const orderedColumns = (key: Key): Index["columns"] =>
  isIndex(key) ? key.columns : key.columns.map((name) => ({ name }));
const textOf = (columns: readonly { name: string | undefined; order?: string | undefined }[]): string =>
  columns.map((c) => `${c.name}${c.order === "desc" ? " desc" : ""}`).join("\n");

/** like と同じ種類のキー。制約に書けない降順があれば undefined */
function keyLike(like: Key, name: string, columns: Index["columns"]): Key | undefined {
  if (isIndex(like)) return { ...like, name, columns };
  if (columns.some((c) => c.order === "desc")) return undefined;
  return { name, columns: columns.map((c) => c.name) };
}

/** キーを、同じ場所で入れ替える。制約とインデックスは、一覧が別なので、末尾に足す */
function withKey(t: Item, old: Key, next: Key): Item {
  const swap = <T extends Key>(list: readonly T[] | undefined, isHere: (key: Key) => key is T): T[] => {
    const kept = (list ?? []).flatMap((k): T[] => {
      if (!isHere(old) || k.name !== old.name) return [k];
      return isHere(next) ? [next] : [];
    });
    return isHere(next) && !isHere(old) ? [...kept, next] : kept;
  };
  const indexes = swap<Index>(t.indexes, isIndex);
  if ("sql" in t) return { ...t, indexes };
  return { ...t, indexes, uniques: swap<Unique>(t.uniques, (k): k is Unique => !isIndex(k)) };
}
