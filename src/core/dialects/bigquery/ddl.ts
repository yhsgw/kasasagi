// モデルから BigQuery の DDL(GoogleSQL)を作る。
import { type Column, compare, type Model, type Relation, resolveType, type Table } from "../../model.ts";
import { commentText } from "../comment.ts";

/** 引用符なしでは使えない語 */
const RESERVED: ReadonlySet<string> = new Set(
  (
    "all and any array as asc assert_rows_modified at between by case cast collate contains create cross cube " +
    "current default define desc distinct else end enum escape except exclude exists extract false fetch " +
    "following for from full graph_table group grouping groups hash having if ignore in inner intersect interval " +
    "into is join lateral left like limit lookup merge natural new no not null nulls of on or order outer over " +
    "partition preceding proto qualify range recursive respect right rollup rows select set some struct " +
    "tablesample then to treat true unbounded union unnest using when where window with within"
  ).split(" "),
);

/** 識別子。必要なときだけ引用符を付ける */
export function ident(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.has(name.toLowerCase())) return name;
  return `\`${name.replaceAll("\\", "\\\\").replaceAll("`", "\\`")}\``;
}

const idents = (names: readonly string[]): string => names.map(ident).join(", ");

/** 文字列。改行も 1 行に書ける */
const literal = (text: string): string =>
  `"${text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")}"`;

const description = (item: Table | Column): string | undefined => {
  const text = commentText(item);
  return text === undefined ? undefined : `OPTIONS(description=${literal(text)})`;
};

export function generateDdl(model: Model): string {
  const tables = [...model.tables].sort((a, b) => compare(a.name, b.name));
  const relations = [...model.relations].sort(
    (a, b) => compare(a.child.table, b.child.table) || compare(a.name, b.name),
  );
  const path = (table: string) =>
    model.schema === undefined ? ident(table) : `${ident(model.schema)}.${ident(table)}`;
  const sections = [
    `-- モデル: ${model.name}\n-- BigQuery 用(試験的)。kasasagi で生成`,
    ...tables.map((t) => createTable(model, t, path(t.name))),
    ...(relations.length > 0 ? [relations.map((r) => addForeignKey(r, path)).join("\n")] : []),
  ];
  return `${sections.join("\n\n")}\n`;
}

function createTable(model: Model, t: Table, path: string): string {
  const lines = t.columns.map((c) => columnLine(model, t, c));
  if (t.primaryKey) lines.push(`PRIMARY KEY (${idents(t.primaryKey.columns)}) NOT ENFORCED`);
  const clauses = [
    `CREATE TABLE ${path} (\n${lines.map((l) => `    ${l}`).join(",\n")}\n)`,
    t.partitionBy !== undefined && `PARTITION BY ${t.partitionBy}`,
    t.clusterBy !== undefined && `CLUSTER BY ${idents(t.clusterBy)}`,
    description(t),
  ];
  return `${clauses.filter((c) => typeof c === "string").join("\n")};`;
}

function columnLine(model: Model, t: Table, c: Column): string {
  const parts = [ident(c.name), resolveType(model, c)];
  if (c.default !== undefined) parts.push(`DEFAULT ${c.default}`);
  if (c.identity !== undefined) {
    parts.push(`GENERATED ${c.identity === "always" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY()`);
  }
  if (c.notNull || t.primaryKey?.columns.includes(c.name)) parts.push("NOT NULL");
  const text = description(c);
  if (text !== undefined) parts.push(text);
  return parts.join(" ");
}

/** 参照先の主キーが要るので、すべてのテーブルを作ってから付ける */
const addForeignKey = (r: Relation, path: (table: string) => string): string =>
  `ALTER TABLE ${path(r.child.table)} ADD CONSTRAINT ${ident(r.name)} ` +
  `FOREIGN KEY (${idents(r.child.columns)}) ` +
  `REFERENCES ${path(r.parent.table)} (${idents(r.parent.columns)}) NOT ENFORCED;`;
