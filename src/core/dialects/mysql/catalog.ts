// information_schema から読んだ結果(query.ts の JSON)を、モデルに変換する。MariaDB の読み方は、差し替えて使う。

import * as z from "zod";
import { type Message, message } from "../../../i18n/message.ts";
import type { Model, ReferentialAction } from "../../model.ts";
import { compare } from "../../model.ts";
import {
  type DefinedColumn,
  type DefinedForeignKey,
  type DefinedTable,
  modelFromTables,
} from "../definition.ts";
import type { Skipped } from "../dialect.ts";
import { compareNotes, type Detail, type NoteCode, type Skip, skipInto } from "../notes.ts";
import { type DefinedView, withoutDatabase } from "../view-definition.ts";
import { quoted } from "./ddl.ts";
import { MYSQL, type Product } from "./product.ts";
import { PLAIN_QUERY, QUERY } from "./query.ts";
import { canonicalType, parseType } from "./types.ts";

const Text = z.string().nullable();
const Flag = z.union([z.boolean(), z.number()]).nullable().transform(Boolean);
const rows = <T extends z.ZodRawShape>(shape: T) =>
  z
    .array(z.object(shape))
    .nullable()
    .transform((list) => list ?? []);

const Definition = z.object({
  format: z.string().regex(/^kasasagi-(mysql|mariadb)-1$/),
  version: z.string(),
  database: Text,
  tables: rows({
    name: z.string(),
    type: z.string(),
    engine: Text,
    options: Text,
    comment: Text,
    collation: Text.optional(),
  }),
  columns: rows({
    table: z.string(),
    position: z.number(),
    name: z.string(),
    type: z.string(),
    nullable: z.string(),
    default: Text,
    extra: Text,
    generation: Text,
    comment: Text,
    collated: Flag,
    collation: Text.optional(),
    srid: z.number().nullable().optional(),
  }),
  indexes: rows({
    table: z.string(),
    name: z.string(),
    position: z.number(),
    unique: Flag,
    column: Text,
    expression: Text.default(null),
    order: Text,
    part: z.number().nullable(),
    type: z.string(),
    visible: Text,
    comment: Text,
  }),
  foreignKeys: rows({
    table: z.string(),
    name: z.string(),
    position: z.number(),
    column: z.string(),
    parentSchema: Text,
    parent: z.string(),
    parentColumn: z.string(),
    onDelete: Text,
    onUpdate: Text,
  }),
  // 前の版の問い合わせの結果には、この項目がない
  views: rows({
    name: z.string(),
    definition: Text,
    checkOption: Text,
    security: Text,
    definer: Text,
    algorithm: Text.optional(),
  }).optional(),
  checks: rows({ table: z.string(), name: z.string(), clause: Text, level: Text.optional() }),
  triggers: rows({ table: z.string(), name: z.string() }),
  routines: rows({ name: z.string() }),
  events: rows({ name: z.string() }),
  periods: rows({ table: z.string(), name: z.string(), start: z.string(), end: z.string() }).default([]),
  periodKeys: rows({ table: z.string(), name: z.string() }).default([]),
  // 前の版の問い合わせの結果には、権限の項目がない
  globalGrants: rows({ type: z.string() }).optional(),
  databaseGrants: rows({ database: z.string(), type: z.string() }).optional(),
  partialRevokes: Flag.optional(),
  // 前の版の問い合わせの結果には、知らせるだけの定義の項目がない
  databaseCollation: Text.optional(),
  serverCollation: Text.optional(),
  grantedTables: z.number().optional(),
});
export type Definition = z.infer<typeof Definition> & {
  /** DB に断られて、知らせるだけの定義を除いた問い合わせで読んだ */
  isPlain?: true;
};

/** 見るのに、テーブルを読む権限とは別の権限が要るもの。足りなくてもエラーにならず、見えないだけになる */
export interface Need {
  codes: readonly NoteCode[];
  /** どれか 1 つあれば、すべて見える */
  privileges: readonly string[];
  /** 全体に付いていれば、すべて見えるもの */
  everywhere?: readonly string[];
  /** 足りないときに、調べていないことを知らせる名前。種類か、SQL の書き方 */
  told?: string;
  /** テーブルに付くものなら、調べていないテーブル */
  toldIn?: (found: Definition) => string[];
}
const NEEDS: readonly Need[] = [
  { codes: ["trigger"], privileges: ["TRIGGER"], told: "trigger" },
  { codes: ["event"], privileges: ["EVENT"], told: "event" },
  {
    codes: ["routine"],
    privileges: ["EXECUTE", "CREATE ROUTINE", "ALTER ROUTINE", "SHOW CREATE ROUTINE", "SHOW_ROUTINE"],
    everywhere: ["SELECT"],
    told: "routine",
  },
  // 見える範囲が違うだけで、ふつうの利用者にはいつも足りないので、知らせない
  { codes: ["privileges"], privileges: [], everywhere: ["SELECT"] },
  // SELECT 文が見えないと、その中の知らせも出ない
  { codes: ["viewDatabaseName"], privileges: ["SHOW VIEW"] },
];

/** 知らせるだけの定義のうち、MySQL と MariaDB の両方で調べるもの */
export const TOLD_ONLY_KINDS: readonly NoteCode[] = ["tableCollation", "databaseCollation", "privileges"];

/** 読み取った結果の、製品ごとに違う読み方 */
export interface Source {
  product: Product;
  /** 定義を読む問い合わせ */
  query: string;
  /** 知らせるだけの定義を除いた問い合わせ */
  plainQuery: string;
  /** 知らせるだけの定義の種類 */
  told: readonly NoteCode[];
  /** 版が対応の範囲かどうか。対応しない版は refused に、確かめていない版は note に理由を入れる */
  judgeVersion(version: string): { refused?: Message; note?: Detail };
  /** 共通の形にそろえる。表せないものは skip で知らせる */
  prepare(found: Definition, skip: Skip): Definition;
  defaultOf(c: Definition["columns"][number], skip: (detail: Detail) => void): string | undefined;
  /** information_schema の式を、SQL の書き方に戻す */
  plainExpression(expression: string): string;
  /** 外部キーの動作。ここにないものは、指定がないものとして扱う */
  actions: Record<string, ReferentialAction>;
  /** 使わないインデックスの指定の書き方 */
  unusedIndex: string;
  /** この製品でだけ、別の権限が要るもの */
  needs: readonly Need[];
}

/** 問い合わせの結果の文字列を読む。別のものなら undefined を返す */
export function parseDefinition(text: string): Definition | undefined {
  const start = text.indexOf("{");
  try {
    return Definition.safeParse(JSON.parse(text.slice(start))).data;
  } catch {
    return undefined;
  }
}

/** 確かめている版は、サポートの長い 8.4 と 9.7 */
function judgeVersion(version: string): { refused?: Message; note?: Detail } {
  if (/mariadb/i.test(version)) {
    const number = version.replace(/-.*/, "");
    return {
      refused: message("source.isMariadb", { version: number }),
    };
  }
  const [major = 0, minor = 0] = version.split(".").map((n) => Number.parseInt(n, 10));
  if (major < 8 || (major === 8 && minor < 4)) {
    return { refused: message("source.oldMysql", { version }) };
  }
  if ((major === 8 && minor === 4) || (major === 9 && minor === 7)) return {};
  return { note: { code: "untestedVersion", product: MYSQL.label, version } };
}

export const MYSQL_SOURCE: Source = {
  product: MYSQL,
  query: QUERY,
  plainQuery: PLAIN_QUERY,
  told: [...TOLD_ONLY_KINDS, "srid"],
  judgeVersion,
  prepare: (found) => found,
  defaultOf: (c) => {
    if (c.default === null) return undefined;
    if (/DEFAULT_GENERATED/.test(c.extra ?? "")) return normalizeString(plainExpression(c.default));
    return literalDefault(canonicalType(c.type), c.default);
  },
  plainExpression,
  actions: { RESTRICT: "restrict", CASCADE: "cascade", "SET NULL": "setNull", "SET DEFAULT": "setDefault" },
  unusedIndex: "INVISIBLE",
  needs: [],
};

export function modelFromDefinition(
  source: Source,
  name: string,
  definition: Definition,
): { model: Model; skipped: Skipped[]; partial?: true; unsure?: NoteCode[] } {
  const skipped: Skipped[] = [];
  const skip = skipInto(skipped);

  const found = source.prepare(definition, skip);
  const { note } = source.judgeVersion(found.version);
  if (note) skip("databaseVersion", found.version, note);

  // JSON にまとめた行の順番は決まっていないので、並べ直す
  const byTable = <T extends { table: string }>(items: T[], order: (a: T, b: T) => number) =>
    Map.groupBy([...items].sort(order), (i) => i.table);
  type Part = { name: string; position: number };
  const byName = (a: Part, b: Part) => compare(a.name, b.name) || a.position - b.position;
  // 前の版の問い合わせには、どの項目もない。一部だけ足りないことはない
  const isOld = found.databaseCollation === undefined;
  const unasked = isOld ? source.told : [];
  for (const code of unasked)
    skip("notChecked", code, { code: definition.isPlain ? "queryFailed" : "oldExport" });
  const { databaseCollation: collation, serverCollation, grantedTables: granted } = found;
  if (collation && serverCollation && collation !== serverCollation) skip("databaseCollation", collation);
  if (granted) skip("privileges", "TABLES", { code: "grantedTables", tables: granted });

  const columnsOf = byTable(found.columns, (a, b) => a.position - b.position);
  const indexesOf = byTable(found.indexes, byName);
  const keysOf = byTable(found.foreignKeys, byName);

  const viewsOf = new Map(found.views?.map((v) => [v.name, v]));
  const tables: DefinedTable[] = [];
  const views: DefinedView[] = [];
  for (const t of [...found.tables].sort((a, b) => compare(a.name, b.name))) {
    if (t.type !== "BASE TABLE") {
      const view = viewsOf.get(t.name);
      if (t.type === "SEQUENCE") skip("sequence", t.name);
      else if (view) views.push(convertView(source, view, columnsOf.get(t.name) ?? [], found.database, skip));
      else skip("view", t.name, found.views ? "" : { code: "exportAgain" });
      continue;
    }
    if (/\bpartitioned\b/i.test(t.options ?? "")) {
      skip("partitioning", t.name, { code: "plainTable" }, t.name);
    }
    if (t.engine !== null && !/^innodb$/i.test(t.engine))
      skip("tableOption", t.name, `ENGINE = ${t.engine}`, t.name);
    if (t.collation && collation && t.collation !== collation)
      skip("tableCollation", t.name, `COLLATE ${t.collation}`, t.name);
    const columns = columnsOf.get(t.name) ?? [];
    const table: DefinedTable = {
      name: t.name,
      comment: t.comment,
      columns: columns.map((c) => convertColumn(source, c, skip)),
      foreignKeys: convertForeignKeys(source, t.name, keysOf.get(t.name) ?? [], found.database, skip),
    };
    addIndexes(source, table, indexesOf.get(t.name) ?? [], skip);
    tables.push(table);
  }
  for (const c of found.checks)
    skip("check", `${c.table}.${c.name}`, source.plainExpression(c.clause ?? ""), c.table);
  for (const t of found.triggers) skip("trigger", `${t.table}.${t.name}`, "", t.table);
  for (const r of found.routines) skip("routine", r.name);
  for (const e of found.events) skip("event", e.name);
  for (const [definer, owned] of Map.groupBy(found.views ?? [], (v) => v.definer ?? "")) {
    if (definer !== "") skip("definer", definer, { code: "definerDropped", views: owned.length });
  }
  const model = modelFromTables(source.product.database, name, tables, skipped, views);
  const isPartial = !seesEverything(definition);
  const missing = isPartial
    ? []
    : [...NEEDS, ...source.needs].filter((n) => !isGranted(definition, n.privileges, n.everywhere));
  for (const { told, toldIn } of missing) {
    if (told === undefined) continue;
    if (!toldIn) skip("notChecked", told, { code: "noPrivilege" });
    for (const table of toldIn?.(definition) ?? [])
      skip("notChecked", `${table}.${told}`, { code: "noPrivilege" }, table);
  }
  skipped.sort(compareNotes);
  if (isPartial) return { model, skipped, partial: true };
  const unsure = [...missing.flatMap((n) => n.codes), ...unasked];
  return { model, skipped, ...(unsure.length > 0 ? { unsure } : {}) };
}

/**
 * データベースの全部のテーブルが見えている、と言い切れるか。
 * ロールで得た権限は、ここには出ない。見えていても、確かめられないものとして扱う。
 */
const seesEverything = (found: Definition): boolean => isGranted(found, ["SELECT", "REFERENCES"]);

/** どれかの権限が、データベースの全体に付いている、と言い切れるか。everywhere は、すべてのデータベースに付いているときだけ効く */
function isGranted(
  { database, globalGrants, databaseGrants, partialRevokes }: Definition,
  privileges: readonly string[],
  everywhere: readonly string[] = [],
): boolean {
  const isIn = (names: readonly string[]) => (g: { type: string }) => names.includes(g.type);
  if (!partialRevokes && globalGrants?.some(isIn([...privileges, ...everywhere]))) return true;
  // 名前の模様が重なると、どれか 1 つの指定だけが効く。どれが効いてもよいときだけ、よしとする
  // 一部だけ取り消せる設定では、_ と % は模様ではなく、そのままの名前になる
  const grants = databaseGrants?.filter((g) => !partialRevokes || g.database === database) ?? [];
  const patterns = [...Map.groupBy(grants, (g) => g.database).values()];
  return patterns.length > 0 && patterns.every((p) => p.some(isIn(privileges)));
}

/** MySQL の information_schema の式は、引用符と \ の前に \ が付いている。文字コードの指定も外す */
function plainExpression(expression: string): string {
  return expression
    .replace(/\\(.)/gs, "$1")
    .replace(/(^|[^\w$`'])_(?:utf8mb4|utf8mb3|latin1|ascii|binary|cp932|ujis|sjis)(?=')/g, "$1");
}

function convertView(
  source: Source,
  v: NonNullable<Definition["views"]>[number],
  columns: Definition["columns"],
  database: string | null,
  skip: Skip,
): DefinedView {
  const kind = source.product.database;
  let sql: string | null = v.definition || null;
  if (sql === null) {
    const view = `${quoted(database ?? "")}.${quoted(v.name)}`;
    skip("viewDefinition", v.name, { code: "columnsOnlyGrant", view }, v.name);
  } else if (database !== null) {
    const plain = withoutDatabase(kind, sql, database);
    if (plain === undefined) {
      skip("viewDatabaseName", v.name, { code: "databaseAlias", database }, v.name);
    } else sql = plain;
  }
  if (v.algorithm && v.algorithm !== "UNDEFINED")
    skip("viewOption", v.name, `ALGORITHM = ${v.algorithm}`, v.name);
  return {
    name: v.name,
    comment: null,
    sql,
    columns: columns.map((c) => {
      const type = canonicalType(c.type);
      return { name: c.name, type: source.product.typeNames.get(type) ?? type, comment: c.comment };
    }),
    ...(v.security === "INVOKER" ? { security: "invoker" as const } : {}),
    ...(v.checkOption === "LOCAL" ? { checkOption: "local" as const } : {}),
    ...(v.checkOption === "CASCADED" ? { checkOption: "cascaded" as const } : {}),
  };
}

function convertColumn(source: Source, c: Definition["columns"][number], skip: Skip): DefinedColumn {
  const label = `${c.table}.${c.name}`;
  const extra = c.extra ?? "";
  const canonical = canonicalType(c.type);
  const type = source.product.typeNames.get(canonical) ?? canonical;
  const onUpdate = extra.match(/on update (CURRENT_TIMESTAMP(?:\(\d\))?)/i)?.[1]?.toUpperCase();
  let value: string | undefined;
  if (/\bGENERATED\b/.test(extra) && c.generation) {
    skip("generated", label, `GENERATED ALWAYS AS (${source.plainExpression(c.generation)})`, c.table);
  } else value = source.defaultOf(c, (detail) => skip("default", label, detail, c.table));
  if (onUpdate !== undefined) {
    if (value === undefined) skip("columnOption", label, `ON UPDATE ${onUpdate}`, c.table);
    else value += ` ON UPDATE ${onUpdate}`;
  }
  if (/\bINVISIBLE\b/.test(extra)) skip("columnOption", label, "INVISIBLE", c.table);
  if (c.collated) skip("collation", label, { code: "collationDropped" }, c.table);
  // 0 も、ほかの座標系の値を断る指定。付けていなければ null
  if (typeof c.srid === "number") skip("srid", label, `SRID ${c.srid}`, c.table);
  return {
    name: c.name,
    type,
    comment: c.comment,
    ...(c.nullable === "NO" ? { notNull: true } : {}),
    ...(value === undefined ? {} : { default: value }),
    ...(/auto_increment/i.test(extra) ? { identity: "byDefault" as const } : {}),
  };
}

/** 1 つの文字列だけなら、引用符の書き方をそろえる */
export function normalizeString(value: string): string {
  const string = value.match(/^'((?:[^'\\]|''|\\.)*)'$/s)?.[1];
  return string === undefined ? value : `'${string.replaceAll("\\'", "''")}'`;
}

/** 数値と真偽値のデフォルト。ほかのものなら undefined */
export function plainNumber(base: string, text: string): string | undefined {
  if (base === "boolean" && (text === "0" || text === "1")) return text === "1" ? "true" : "false";
  // 小数は、型の桁数まで 0 で埋めて返ってくる
  if (base === "decimal") return text.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return undefined;
}

function literalDefault(type: string, text: string): string {
  const { base } = parseType(type);
  if (/^b'[01]*'$|^0x[0-9A-Fa-f]+$/.test(text) && /^(bit|(var)?binary)$/.test(base)) return text;
  if (/^(tinyint|smallint|mediumint|int|bigint|float|double|year)$/.test(base)) return text;
  return (
    plainNumber(base, text) ??
    (base === "boolean" ? text : `'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`)
  );
}

function convertForeignKeys(
  source: Source,
  table: string,
  found: Definition["foreignKeys"],
  database: string | null,
  skip: Skip,
): DefinedForeignKey[] {
  const out: DefinedForeignKey[] = [];
  for (const [name, columns] of Map.groupBy(found, (k) => k.name)) {
    const first = columns[0] as (typeof columns)[number];
    if (first.parentSchema !== database) {
      const parent = `${first.parentSchema}.${first.parent}`;
      skip("foreignKey", `${table}.${name}`, { code: "parentMissing", parent }, table);
      continue;
    }
    out.push({
      name,
      columns: columns.map((c) => c.column),
      parent: first.parent,
      parentColumns: columns.map((c) => c.parentColumn),
      onDelete: source.actions[first.onDelete ?? ""],
      onUpdate: source.actions[first.onUpdate ?? ""],
    });
  }
  return out;
}

function addIndexes(source: Source, table: DefinedTable, found: Definition["indexes"], skip: Skip): void {
  for (const [name, columns] of Map.groupBy(found, (i) => i.name)) {
    const first = columns[0] as (typeof columns)[number];
    const label = `${table.name}.${name}`;
    const names = columns.map((c) => c.column ?? "");
    // 条件や式を落とすと意味が変わるので、全体を取り込まない
    let reason: Detail | undefined;
    if (first.type !== "BTREE" && first.type !== "HASH") reason = { code: "indexMethod", method: first.type };
    else if (columns.some((c) => c.expression !== null)) reason = { code: "expressionIndex" };
    else if (columns.some((c) => c.part !== null)) reason = { code: "prefixIndex" };
    // カラムごとの権限しかないと、インデックスは見えても、そのカラムが見えないことがある
    else if (names.some((n) => !table.columns.some((c) => c.name === n))) reason = { code: "hiddenColumn" };
    if (reason !== undefined) {
      skip("index", label, reason, table.name);
      continue;
    }
    if (first.visible === "NO") skip("indexOption", label, source.unusedIndex, table.name);
    if (first.comment) skip("indexOption", label, `COMMENT ${first.comment}`, table.name);
    if (name === "PRIMARY") {
      table.primaryKey = { columns: names };
      continue;
    }
    // 外部キーと一緒に自動で作られたインデックス。DDL を流すと、また作られる
    const automatic = table.foreignKeys.some(
      (f) => f.name === name && f.columns.join("\n") === names.join("\n"),
    );
    if (automatic && !first.unique) continue;
    const descending = columns.some((c) => c.order === "D");
    // ユニーク制約とユニークなインデックスは同じもの
    if (first.unique && !descending) table.uniques = [...(table.uniques ?? []), { name, columns: names }];
    else {
      const index = {
        name,
        ...(first.unique ? { unique: true } : {}),
        columns: columns.map((c) => ({
          name: c.column ?? "",
          ...(c.order === "D" ? { order: "desc" as const } : {}),
        })),
      };
      table.indexes = [...(table.indexes ?? []), index];
    }
  }
}
