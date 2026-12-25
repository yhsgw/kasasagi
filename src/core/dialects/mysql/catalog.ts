// information_schema から読んだ結果(query.ts の JSON)を、モデルに変換する。
import * as z from "zod";
import type { Model, ReferentialAction } from "../../model.ts";
import { compare } from "../../model.ts";
import {
  type DefinedColumn,
  type DefinedForeignKey,
  type DefinedTable,
  modelFromTables,
} from "../definition.ts";
import type { Skipped } from "../dialect.ts";
import { RESULT_MARK } from "./query.ts";
import { canonicalType, parseType } from "./types.ts";

const Text = z.string().nullable();
const Flag = z.union([z.boolean(), z.number()]).nullable().transform(Boolean);
const rows = <T extends z.ZodRawShape>(shape: T) =>
  z
    .array(z.object(shape))
    .nullable()
    .transform((list) => list ?? []);

const Definition = z.object({
  format: z.literal(RESULT_MARK),
  version: z.string(),
  database: Text,
  tables: rows({ name: z.string(), type: z.string(), engine: Text, options: Text, comment: Text }),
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
  }),
  indexes: rows({
    table: z.string(),
    name: z.string(),
    position: z.number(),
    unique: Flag,
    column: Text,
    expression: Text,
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
  checks: rows({ table: z.string(), name: z.string(), clause: Text }),
  triggers: rows({ table: z.string(), name: z.string() }),
  routines: rows({ name: z.string() }),
  events: rows({ name: z.string() }),
});
export type Definition = z.infer<typeof Definition>;

/** 問い合わせの結果の文字列を読む。別のものなら undefined を返す */
export function parseDefinition(text: string): Definition | undefined {
  const start = text.indexOf("{");
  try {
    return Definition.safeParse(JSON.parse(text.slice(start))).data;
  } catch {
    return undefined;
  }
}

/**
 * 版が対応の範囲かどうか。古い版は refused に、確かめていない版は note に理由を入れる。
 * 確かめているのは、サポートの長い 8.4 と 9.7。
 */
export function judgeVersion(version: string): { refused?: string; note?: string } {
  if (/mariadb/i.test(version))
    return { refused: "接続先は MariaDB です。対応しているのは MySQL 8.4 と 9.7 です" };
  const [major = 0, minor = 0] = version.split(".").map((n) => Number.parseInt(n, 10));
  if (major < 8 || (major === 8 && minor < 4)) {
    return { refused: `接続先は MySQL ${version} です。対応しているのは 8.4 と 9.7 です` };
  }
  if ((major === 8 && minor === 4) || (major === 9 && minor === 7)) return {};
  return { note: `MySQL ${version} では、動作を確かめていません。取り込んだ内容を確認してください` };
}

const ACTIONS: Record<string, ReferentialAction | undefined> = {
  RESTRICT: "restrict",
  CASCADE: "cascade",
  "SET NULL": "setNull",
  "SET DEFAULT": "setDefault",
};

export function modelFromDefinition(name: string, found: Definition): { model: Model; skipped: Skipped[] } {
  const skipped: Skipped[] = [];
  const skip = (kind: string, target: string, detail = "") => skipped.push({ kind, name: target, detail });

  const { note } = judgeVersion(found.version);
  if (note) skip("DB の版", found.version, note);

  // JSON にまとめた行の順番は決まっていないので、並べ直す
  const byTable = <T extends { table: string }>(items: T[], order: (a: T, b: T) => number) =>
    Map.groupBy([...items].sort(order), (i) => i.table);
  type Part = { name: string; position: number };
  const byName = (a: Part, b: Part) => compare(a.name, b.name) || a.position - b.position;
  const columnsOf = byTable(found.columns, (a, b) => a.position - b.position);
  const indexesOf = byTable(found.indexes, byName);
  const keysOf = byTable(found.foreignKeys, byName);

  const tables: DefinedTable[] = [];
  for (const t of [...found.tables].sort((a, b) => compare(a.name, b.name))) {
    if (t.type !== "BASE TABLE") {
      skip("ビュー", t.name);
      continue;
    }
    if (/\bpartitioned\b/i.test(t.options ?? "")) {
      skip("パーティションの定義", t.name, "普通のテーブルとして取り込みました");
    }
    if (t.engine !== null && !/^innodb$/i.test(t.engine))
      skip("テーブルの指定", t.name, `ENGINE = ${t.engine}`);
    const columns = columnsOf.get(t.name) ?? [];
    const table: DefinedTable = {
      name: t.name,
      comment: t.comment,
      columns: columns.map((c) => convertColumn(c, skip)),
      foreignKeys: convertForeignKeys(t.name, keysOf.get(t.name) ?? [], found.database, skip),
    };
    addIndexes(table, indexesOf.get(t.name) ?? [], skip);
    tables.push(table);
  }
  for (const c of found.checks) skip("CHECK 制約", `${c.table}.${c.name}`, plainExpression(c.clause ?? ""));
  for (const t of found.triggers) skip("トリガー", `${t.table}.${t.name}`);
  for (const r of found.routines) skip("関数・プロシージャ", r.name);
  for (const e of found.events) skip("イベント", e.name);
  const model = modelFromTables("mysql", name, tables, skipped);
  return { model, skipped: skipped.sort((a, b) => compare(a.kind, b.kind) || compare(a.name, b.name)) };
}

type Skip = (kind: string, target: string, detail?: string) => void;

/** information_schema の式は、引用符と \ の前に \ が付いている。文字コードの指定も外す */
function plainExpression(expression: string): string {
  return expression
    .replace(/\\(.)/gs, "$1")
    .replace(/(^|[^\w$`'])_(?:utf8mb4|utf8mb3|latin1|ascii|binary|cp932|ujis|sjis)(?=')/g, "$1");
}

function convertColumn(c: Definition["columns"][number], skip: Skip): DefinedColumn {
  const label = `${c.table}.${c.name}`;
  const extra = c.extra ?? "";
  const type = canonicalType(c.type);
  const onUpdate = extra.match(/on update (CURRENT_TIMESTAMP(?:\(\d\))?)/i)?.[1];
  let value: string | undefined;
  if (/\bGENERATED\b/.test(extra) && c.generation) {
    skip("生成列の式", label, `GENERATED ALWAYS AS (${plainExpression(c.generation)})`);
  } else if (c.default !== null) {
    value = /DEFAULT_GENERATED/.test(extra) ? expressionDefault(c.default) : literalDefault(type, c.default);
  }
  if (onUpdate !== undefined) {
    if (value === undefined) skip("カラムの指定", label, `ON UPDATE ${onUpdate}`);
    else value += ` ON UPDATE ${onUpdate}`;
  }
  if (/\bINVISIBLE\b/.test(extra)) skip("カラムの指定", label, "INVISIBLE");
  if (c.collated) skip("照合順序", label, "COLLATE の指定は取り込みません");
  return {
    name: c.name,
    type,
    comment: c.comment,
    ...(c.nullable === "NO" ? { notNull: true } : {}),
    ...(value === undefined ? {} : { default: value }),
    ...(/auto_increment/i.test(extra) ? { identity: "byDefault" as const } : {}),
  };
}

function expressionDefault(text: string): string {
  const value = plainExpression(text);
  // 1 つの文字列だけなら、引用符の書き方をそろえる
  const string = value.match(/^'((?:[^'\\]|''|\\.)*)'$/s)?.[1];
  return string === undefined ? value : `'${string.replaceAll("\\'", "''")}'`;
}

function literalDefault(type: string, text: string): string {
  const { base } = parseType(type);
  if (base === "boolean" && (text === "0" || text === "1")) return text === "1" ? "true" : "false";
  if (/^b'[01]*'$|^0x[0-9A-Fa-f]+$/.test(text) && /^(bit|(var)?binary)$/.test(base)) return text;
  // 小数は、型の桁数まで 0 で埋めて返ってくる
  if (base === "decimal") return text.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  if (/^(tinyint|smallint|mediumint|int|bigint|float|double|boolean|year)$/.test(base)) return text;
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

function convertForeignKeys(
  table: string,
  found: Definition["foreignKeys"],
  database: string | null,
  skip: Skip,
): DefinedForeignKey[] {
  const out: DefinedForeignKey[] = [];
  for (const [name, columns] of Map.groupBy(found, (k) => k.name)) {
    const first = columns[0] as (typeof columns)[number];
    if (first.parentSchema !== database) {
      skip(
        "外部キー",
        `${table}.${name}`,
        `参照先の ${first.parentSchema}.${first.parent} が、取り込みの対象にありません`,
      );
      continue;
    }
    out.push({
      name,
      columns: columns.map((c) => c.column),
      parent: first.parent,
      parentColumns: columns.map((c) => c.parentColumn),
      onDelete: ACTIONS[first.onDelete ?? ""],
      onUpdate: ACTIONS[first.onUpdate ?? ""],
    });
  }
  return out;
}

function addIndexes(table: DefinedTable, found: Definition["indexes"], skip: Skip): void {
  for (const [name, columns] of Map.groupBy(found, (i) => i.name)) {
    const first = columns[0] as (typeof columns)[number];
    const label = `${table.name}.${name}`;
    const names = columns.map((c) => c.column ?? "");
    // 条件や式を落とすと意味が変わるので、全体を取り込まない
    let reason: string | undefined;
    if (first.type !== "BTREE" && first.type !== "HASH") reason = `${first.type} インデックス`;
    else if (columns.some((c) => c.expression !== null)) reason = "式インデックス";
    else if (columns.some((c) => c.part !== null)) reason = "カラムの先頭だけのインデックス";
    if (reason !== undefined) {
      skip("インデックス", label, reason);
      continue;
    }
    if (first.visible === "NO") skip("インデックスの指定", label, "INVISIBLE");
    if (first.comment) skip("インデックスの指定", label, `COMMENT ${first.comment}`);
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
    // MySQL では、ユニーク制約とユニークなインデックスは同じもの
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
