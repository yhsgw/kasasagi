// 開いている間、テーブルとカラムに番号を付けて、名前が変わっても同じものだと分かるようにする。
// 番号は画面のメモリにだけ置き、ファイルには書かない。編集のたびにモデルごとの表を作るので、
// 履歴の古い分が捨てられても、元に戻しても、その時点の番号が分かる。
import { logRenames } from "../edit.ts";
import { itemsOf, type Model } from "../model.ts";
import type { Renames } from "./diff.ts";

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

/** before から now までの間に、名前の変わったもの。どちらも、開いている間のモデル */
export function renamesBetween(now: Model, before: Model): Renames {
  const tables = new Map<string, string>();
  const columns = new Map<string, Map<string, string>>();
  const [current, old] = [entriesOf.get(now), entriesOf.get(before)];
  if (!current || !old || current === old) return { tables, columns };
  const byId = new Map([...old].map(([name, entry]) => [entry.id, { name, entry }]));
  for (const [name, entry] of current) {
    const was = byId.get(entry.id);
    if (!was || (was.name === name && was.entry === entry)) continue;
    if (was.name !== name) tables.set(name, was.name);
    const names = new Map([...was.entry.columns].map(([column, id]) => [id, column]));
    const changed = [...entry.columns].flatMap(([column, id]): [string, string][] => {
      const from = names.get(id);
      return from === undefined || from === column ? [] : [[column, from]];
    });
    if (changed.length > 0) columns.set(name, new Map(changed));
  }
  return { tables, columns };
}
