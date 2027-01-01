// DB が自動で付けるユニーク制約を、変換した先に書き足す。書かないと、変換した先では付かない。
// ユニーク制約のない DB では、書いてあるユニーク制約と同じように、落としたことを知らせる。
import { message } from "../../i18n/message.ts";
import { dialectOf } from "../dialects/index.ts";
import { isUniqueType, uniqueKeys } from "../dialects/keys.ts";
import { defaultPrimaryKeyName, fittedName } from "../dialects/postgresql/check.ts";
import { compare, itemsOf, type Model, resolveType, type Unique } from "../model.ts";
import { isSibling } from "./family.ts";
import type { Note } from "./index.ts";

/** draft は、source を変換したもの。テーブルとカラムの名前は同じ */
export function addAutomaticUniques(source: Model, draft: Model, note: Note): Model {
  const dialect = dialectOf(draft);
  // MySQL と MariaDB の間では、型が残るので、変換した先でも付く
  if (isSibling(source.database, draft.database)) return draft;
  const missing = source.tables
    .flatMap((t) => {
      // ユニーク制約のない DB では、インデックスを落としたことは、ユニーク制約とは別に知らせている
      const keys = uniqueKeys(dialect.noIndexes ? { ...t, indexes: undefined } : t);
      return t.columns
        .filter((c) => isUniqueType(source.database, resolveType(source, c)))
        .filter((c) => !keys.some((key) => key.length === 1 && key[0] === c.name))
        .map((c) => ({ table: t.name, column: c.name }));
    })
    // 名前が重なったときに付ける番号を、テーブルの並びによらず同じにする
    .sort((a, b) => compare(a.table, b.table) || compare(a.column, b.column));
  if (missing.length === 0) return draft;
  if (dialect.noIndexes) {
    for (const { table, column } of missing) note("dropped", `${table}.${column}`, message("term.uniques"));
    return draft;
  }

  const freeName = nameChooser(draft);
  const added = new Map<string, Unique[]>();
  for (const { table, column } of missing) {
    const unique = { name: freeName(`${table}_${column}`), columns: [column] };
    added.set(table, [...(added.get(table) ?? []), unique]);
    const { label } = dialectOf(source);
    note("fixed", `${table}.${column}`, message("conversion.uniqueAdded", { database: label }));
  }
  return {
    ...draft,
    tables: draft.tables.map((t) => {
      const more = added.get(t.name);
      return more ? { ...t, uniques: [...(t.uniques ?? []), ...more] } : t;
    }),
  };
}

/** ほかの名前と重ならない、ユニーク制約の名前を決める。書いてある名前は変えない */
function nameChooser(model: Model): (base: string) => string {
  const postgresql = model.database === "postgresql";
  // PostgreSQL は、長い名前を黙って切る。SQLite は、大文字と小文字だけが違う名前を、同じとみなす
  const fit = (base: string, suffix: string) => (postgresql ? fittedName(base, suffix) : `${base}${suffix}`);
  const key = (name: string) => (postgresql ? fittedName(name, "") : name.toLowerCase());
  const used = new Set(
    [
      ...itemsOf(model).flatMap((t) => [t.name, ...(t.indexes ?? []).map((i) => i.name)]),
      ...model.tables.flatMap((t) => [
        t.primaryKey?.name ?? defaultPrimaryKeyName(t.name),
        ...(t.uniques ?? []).map((u) => u.name),
      ]),
      // PostgreSQL では、同じテーブルの外部キーとも重複できない
      ...model.relations.map((r) => r.name),
    ].map(key),
  );
  return (base) => {
    let name = fit(base, "_key");
    for (let n = 2; used.has(key(name)); n++) name = fit(base, `_key_${n}`);
    used.add(key(name));
    return name;
  };
}
