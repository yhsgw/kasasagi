// 開いている間、テーブルとカラムに番号を付けて、名前が変わっても同じものだと分かるようにする。
// 番号は画面のメモリにだけ置き、ファイルには書かない。編集のたびにモデルごとの表を作るので、
// 履歴の古い分が捨てられても、元に戻しても、その時点の番号が分かる。
import { logRenames } from "../edit.ts";
import { type Item, itemsOf, type Model } from "../model.ts";
import type { Renames } from "./diff.ts";
import { type Pairing, pairingsOf, renamesFrom } from "./renames.ts";

export interface Entry {
  id: number;
  /** カラムの名前ごとの番号 */
  columns: ReadonlyMap<string, number>;
}
type Entries = ReadonlyMap<string, Entry>;

const entriesOf = new WeakMap<Model, Entries>();
let count = 0;

/** 前の番号を引き継ぎ、知らない名前には新しい番号を付ける */
function number(model: Model, before: Entries): Entries {
  return new Map(
    itemsOf(model).map((t) => {
      const old = before.get(t.name);
      const same = old?.columns.size === t.columns.length && t.columns.every((c) => old.columns.has(c.name));
      if (old && same) return [t.name, old];
      const columns = new Map(t.columns.map((c) => [c.name, old?.columns.get(c.name) ?? ++count]));
      return [t.name, { id: old?.id ?? ++count, columns }];
    }),
  );
}

/** 開いたモデルに番号を付ける */
export function startLineage(model: Model): Model {
  entriesOf.set(model, number(model, new Map()));
  return model;
}

/** テーブルとビューの名前ごとの番号。まだ付けていなければ付ける */
export const numbersOf = (model: Model): Entries =>
  entriesOf.get(model) ?? (entriesOf.get(startLineage(model)) as Entries);

/** 編集を行い、変わった名前へ番号を移す。編集が断られたら、そのまま投げる */
export function follow(model: Model, change: (model: Model) => Model): Model {
  const { result, renamed } = logRenames(() => change(model));
  if (result === model) return result;
  const before = entriesOf.get(model) ?? new Map<string, Entry>();
  if (result.tables === model.tables && result.views === model.views) {
    entriesOf.set(result, before);
    return result;
  }
  const moved = new Map(before);
  for (const { item, from, to } of renamed) {
    if (item === undefined) {
      const entry = moved.get(from);
      moved.delete(from);
      if (entry) moved.set(to, entry);
      continue;
    }
    const entry = moved.get(item);
    if (!entry) continue;
    const columns = new Map(entry.columns);
    const id = columns.get(from);
    columns.delete(from);
    if (id !== undefined) columns.set(to, id);
    moved.set(item, { ...entry, columns });
  }
  entriesOf.set(result, number(result, moved));
  return result;
}

/** 前に開いていたときの編集を、model の続きとして出す。renamed は、その間に改名したテーブルとビューの、前と今の名前 */
export function followAs(model: Model, next: Model, renamed: readonly (readonly [string, string])[]): Model {
  if (next === model) return next;
  const before = numbersOf(model);
  const gone = new Set(renamed.map(([from]) => from));
  const moved = new Map([...before].filter(([name]) => !gone.has(name)));
  for (const [from, to] of renamed) {
    const entry = before.get(from);
    if (entry) moved.set(to, entry);
  }
  entriesOf.set(next, number(next, moved));
  return next;
}

/** 番号は違っても、同じものとみなすもの。新しい番号から、前の番号を引く。カラムの番号も入る */
export type Same = ReadonlyMap<number, number>;

/**
 * 消えたあとに別の番号で現れたものを、前のものと組にする。同じ名前のものと、利用者が改名と決めたもの。
 * known は、すでに組にしたもの。前のものが now にまだあれば、組にしない
 */
export function sameBetween(now: Model, before: Model, pairs: readonly Pairing[], known?: Same): Same {
  const [current, old] = [numbersOf(now), numbersOf(before)];
  const shared = new Set(old.values());
  // 別の番号のものがなければ、組にするものもない。編集のたびに呼ぶので、先に確かめる
  if ([...current.values()].every((entry) => shared.has(entry))) return known ?? new Map();
  const same = new Map(known);
  const renames = renamesFrom([...pairingsOf(renamesBetween(now, before, known)), ...pairs], now, before);
  type Ids = readonly (readonly [string, number])[];
  const join = (ids: Ids, earlier: ReadonlyMap<string, number>, names?: ReadonlyMap<string, string>) => {
    const taken = new Set([...earlier.values()]);
    const alive = new Set(ids.map(([, id]) => same.get(id) ?? id));
    for (const [name, id] of ids) {
      const was = earlier.get(names?.get(name) ?? name);
      if (was !== undefined && !taken.has(id) && !same.has(id) && !alive.has(was)) same.set(id, was);
    }
  };
  const idsOf = (entries: Entries): Ids => [...entries].map(([name, { id }]) => [name, id]);
  join(idsOf(current), new Map(idsOf(old)), renames.tables);
  const byId = new Map([...old.values()].map((entry) => [entry.id, entry]));
  for (const [name, entry] of current) {
    const was = byId.get(same.get(entry.id) ?? entry.id);
    if (was && was !== entry) join([...entry.columns], was.columns, renames.columns.get(name));
  }
  return same;
}

/** 番号の決まったもののうち、drop が真を返すものを除く。残りの番号は変えない */
export function lessOf(model: Model, drop: (id: number) => boolean): Model {
  const entries = numbersOf(model);
  const gone = (item: string, column?: string): boolean => {
    const entry = entries.get(item);
    const id = column === undefined ? entry?.id : entry?.columns.get(column);
    return id !== undefined && drop(id);
  };
  if (![...entries.values()].some((e) => drop(e.id) || [...e.columns.values()].some(drop))) return model;
  const trim = <T extends Item>(items: readonly T[]): T[] =>
    items
      .filter((t) => !gone(t.name))
      .map((t) => ({ ...t, columns: t.columns.filter((c) => !gone(t.name, c.name)) }));
  const relations = model.relations.filter((r) => !gone(r.child.table));
  const result = { ...model, tables: trim(model.tables), views: trim(model.views), relations };
  entriesOf.set(result, number(result, entries));
  return result;
}

/**
 * before から now までの間に、名前の変わったもの。どちらも、開いている間のモデル。
 * same を渡すと、組にしたものも、同じものとみなす
 */
export function renamesBetween(now: Model, before: Model, same?: Same): Renames {
  const idOf = (id: number) => same?.get(id) ?? id;
  const tables = new Map<string, string>();
  const columns = new Map<string, Map<string, string>>();
  const [current, old] = [entriesOf.get(now), entriesOf.get(before)];
  if (!current || !old || current === old) return { tables, columns };
  const byId = new Map([...old].map(([name, entry]) => [idOf(entry.id), { name, entry }]));
  for (const [name, entry] of current) {
    const was = byId.get(idOf(entry.id));
    if (!was || (was.name === name && was.entry === entry)) continue;
    if (was.name !== name) tables.set(name, was.name);
    const names = new Map([...was.entry.columns].map(([column, id]) => [idOf(id), column]));
    const changed = [...entry.columns].flatMap(([column, id]): [string, string][] => {
      const from = names.get(idOf(id));
      return from === undefined || from === column ? [] : [[column, from]];
    });
    if (changed.length > 0) columns.set(name, new Map(changed));
  }
  return { tables, columns };
}
