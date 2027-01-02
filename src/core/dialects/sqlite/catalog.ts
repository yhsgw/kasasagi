// SQLite から読んだ定義を、モデルに変換する。DB を開く処理は含まない。
import { compare, freeName, type Model, type ReferentialAction } from "../../model.ts";
import {
  type DefinedColumn,
  type DefinedForeignKey,
  type DefinedTable,
  modelFromTables,
} from "../definition.ts";
import type { Skipped } from "../dialect.ts";
import { compareNotes, type Skip, skipInto } from "../notes.ts";
import type { DefinedView } from "../view-definition.ts";
import { type ParsedTable, parseCreateTable, parseCreateView } from "./parse.ts";
import { canonicalType } from "./types.ts";

export interface SqliteColumn {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  /** 主キーの中での順番。主キーでなければ 0 */
  pk: number;
  /** 2 と 3 は生成列 */
  hidden: number;
}

export interface SqliteIndex {
  name: string;
  unique: number;
  /** c は CREATE INDEX、u は UNIQUE 制約、pk は主キー */
  origin: string;
  partial: number;
  columns: { name: string | null; desc: number; coll: string | null }[];
}

export interface SqliteForeignKey {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string | null;
  on_update: string;
  on_delete: string;
}

export interface SqliteTable {
  name: string;
  /** table、view、virtual、shadow */
  type: string;
  /** WITHOUT ROWID か */
  wr: number;
  strict: number;
  sql: string | null;
  columns: SqliteColumn[];
  indexes: SqliteIndex[];
  foreignKeys: SqliteForeignKey[];
}

export interface SqliteDefinition {
  tables: SqliteTable[];
  triggers: { name: string; table: string }[];
  /** 読むときに分かったこと。飛ばした文など */
  notes: Skipped[];
}

const ACTIONS: Record<string, ReferentialAction | undefined> = {
  RESTRICT: "restrict",
  CASCADE: "cascade",
  "SET NULL": "setNull",
  "SET DEFAULT": "setDefault",
};

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function modelFromSqlite(name: string, found: SqliteDefinition): { model: Model; skipped: Skipped[] } {
  const skipped: Skipped[] = [...found.notes];
  const skip = skipInto(skipped);
  const all = [...found.tables]
    // sqlite_ は SQLite、_cf_ は Cloudflare D1 が内部で使うテーブル
    .filter((t) => !/^(sqlite_|_cf_)/i.test(t.name) && t.type !== "shadow")
    .sort((a, b) => compare(a.name, b.name));
  const tables: DefinedTable[] = [];
  const views: DefinedView[] = [];
  for (const t of all) {
    if (t.type === "view") views.push(convertView(t, skip));
    else if (t.type === "virtual") skip("virtualTable", t.name);
    else tables.push(convertTable(t, all, skip));
  }
  for (const t of found.triggers) {
    const owner = all.find((o) => same(o.name, t.table));
    skip("trigger", `${t.table}.${t.name}`, "", owner?.name);
  }
  const model = modelFromTables("sqlite", name, tables, skipped, views);
  return { model, skipped: skipped.sort(compareNotes) };
}

function convertView(t: SqliteTable, skip: Skip): DefinedView {
  const parsed = parseCreateView(t.sql ?? "");
  if (!parsed) skip("viewDefinition", t.name, { code: "columnsOnly" }, t.name);
  return {
    name: t.name,
    comment: parsed?.comment ?? null,
    sql: parsed?.select ?? null,
    columns: t.columns.map((c) => ({
      name: c.name,
      type: canonicalType(c.type),
      comment: parsed?.columnComments.get(c.name.toLowerCase()) ?? null,
    })),
  };
}

function convertTable(t: SqliteTable, all: readonly SqliteTable[], skip: Skip): DefinedTable {
  const parsed = t.sql === null ? undefined : parseCreateTable(t.sql);
  const keys = t.columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
  const [only] = keys;
  // integer だけの主キーは行の番号の別名で、NULL を入れると採番される
  const rowid = keys.length === 1 && only !== undefined && /^integer$/i.test(only.type) && !t.wr;
  if (t.wr) skip("tableOption", t.name, "WITHOUT ROWID", t.name);
  if (t.strict) skip("tableOption", t.name, "STRICT", t.name);

  const table: DefinedTable = {
    name: t.name,
    comment: parsed?.comment ?? null,
    columns: t.columns.map((c) => {
      const column = convertColumn(t, c, parsed, skip);
      if (c === only && rowid) {
        return {
          ...column,
          notNull: true,
          ...(parsed?.autoincrement ? { identity: "byDefault" as const } : {}),
        };
      }
      if (c.pk > 0 && !c.notnull) {
        skip("primaryKeyOption", `${t.name}.${c.name}`, { code: "nullablePrimaryKey" }, t.name);
        return { ...column, notNull: true };
      }
      return column;
    }),
    foreignKeys: [],
  };
  const primary = parsed?.constraints.find((c) => c.kind === "primary");
  if (keys.length > 0) {
    table.primaryKey = {
      ...(primary?.name === undefined ? {} : { name: primary.name }),
      columns: keys.map((c) => c.name),
    };
  }
  for (const o of parsed?.others ?? []) {
    skip(o.code, o.column === undefined ? t.name : `${t.name}.${o.column}`, o.text, t.name);
  }
  addIndexes(table, t, parsed, skip);
  addForeignKeys(table, t, all, parsed);
  return table;
}

function convertColumn(
  t: SqliteTable,
  c: SqliteColumn,
  parsed: ParsedTable | undefined,
  skip: Skip,
): DefinedColumn {
  const label = `${t.name}.${c.name}`;
  if (c.hidden === 2 || c.hidden === 3) skip("generated", label, "", t.name);
  if (c.type === "") skip("columnOption", label, { code: "untypedColumn" }, t.name);
  return {
    name: c.name,
    type: c.type === "" ? "blob" : canonicalType(c.type),
    comment: parsed?.columnComments.get(c.name.toLowerCase()) ?? null,
    ...(c.notnull ? { notNull: true } : {}),
    ...(c.dflt_value === null ? {} : { default: c.dflt_value }),
  };
}

function addIndexes(table: DefinedTable, t: SqliteTable, parsed: ParsedTable | undefined, skip: Skip): void {
  const names = parsed?.constraints.filter((c) => c.kind === "unique") ?? [];
  const taken: string[] = [];
  for (const i of [...t.indexes].sort((a, b) => compare(a.name, b.name))) {
    const columns = i.columns.map((c) => c.name ?? "");
    if (i.origin === "u") {
      const at = names.findIndex((c) => same(c.columns.join("\n"), columns.join("\n")));
      const [constraint] = at < 0 ? [] : names.splice(at, 1);
      const name = constraint?.name ?? freeName(`${t.name}_${columns.join("_")}_key`, taken);
      taken.push(name);
      table.uniques = [...(table.uniques ?? []), { name, columns }];
    }
    if (i.origin !== "c") continue;
    const label = `${t.name}.${i.name}`;
    if (i.columns.some((c) => c.name === null)) skip("index", label, { code: "expressionIndex" }, t.name);
    else if (i.partial) skip("index", label, { code: "partialIndex" }, t.name);
    else {
      const collations = i.columns.filter((c) => c.coll !== null && !same(c.coll, "BINARY"));
      if (collations.length > 0) {
        skip("indexOption", label, collations.map((c) => `${c.name} COLLATE ${c.coll}`).join(", "), t.name);
      }
      const index = {
        name: i.name,
        ...(i.unique ? { unique: true } : {}),
        columns: i.columns.map((c) => ({
          name: c.name ?? "",
          ...(c.desc ? { order: "desc" as const } : {}),
        })),
      };
      table.indexes = [...(table.indexes ?? []), index];
    }
  }
}

function addForeignKeys(
  table: DefinedTable,
  t: SqliteTable,
  all: readonly SqliteTable[],
  parsed: ParsedTable | undefined,
): void {
  const declared = parsed?.constraints.filter((c) => c.kind === "foreign") ?? [];
  const groups = [...Map.groupBy(t.foreignKeys, (k) => k.id)].sort(([a], [b]) => a - b);
  const keys: DefinedForeignKey[] = [];
  for (const [id, parts] of groups) {
    const ordered = [...parts].sort((a, b) => a.seq - b.seq);
    const first = ordered[0] as SqliteForeignKey;
    const parent = all.find((x) => same(x.name, first.table));
    const columns = ordered.map((k) => t.columns.find((c) => same(c.name, k.from))?.name ?? k.from);
    const parentKey = parent?.columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk) ?? [];
    // PRAGMA の番号は、書いた順の逆になっている
    const named = declared[groups.length - 1 - id];
    const known = named && same(named.columns.join("\n"), columns.join("\n")) ? named.name : undefined;
    const taken = keys.map((k) => k.name);
    keys.push({
      name:
        known !== undefined && !taken.includes(known)
          ? known
          : freeName(`${t.name}_${columns.join("_")}_fkey`, taken),
      columns,
      parent: parent?.name ?? first.table,
      // 参照先のカラムを省くと、主キーを指す
      parentColumns: ordered.map(
        (k, i) =>
          (k.to === null
            ? parentKey[i]?.name
            : (parent?.columns.find((c) => same(c.name, k.to as string))?.name ?? k.to)) ?? "",
      ),
      onDelete: ACTIONS[first.on_delete],
      onUpdate: ACTIONS[first.on_update],
    });
  }
  table.foreignKeys = keys.sort((a, b) => compare(a.name, b.name));
}
