// モデルから SQLite の DDL を作る。
import {
  type Column,
  compare,
  type Index,
  type Model,
  type ReferentialAction,
  type Relation,
  resolveType,
  type Table,
  type View,
} from "../../model.ts";
import { isWrapped } from "../expression.ts";
import { commentLines, separated, viewStatement, viewStatements } from "../view-ddl.ts";

/** SQLite の語。引用符なしで使えるものもあるが、版で変わることがあるので、すべて囲む */
export const KEYWORDS: ReadonlySet<string> = new Set(
  (
    "abort action add after all alter always analyze and as asc attach autoincrement before begin between by " +
    "cascade case cast check collate column commit conflict constraint create cross current current_date " +
    "current_time current_timestamp database default deferrable deferred delete desc detach distinct do drop each " +
    "else end escape except exclude exclusive exists explain fail filter first following for foreign from full " +
    "generated glob group groups having if ignore immediate in index indexed initially inner insert instead " +
    "intersect into is isnull join key last left like limit match materialized natural no not nothing notnull null " +
    "nulls of offset on or order others outer over partition plan pragma preceding primary query raise range " +
    "recursive references regexp reindex release rename replace restrict returning right rollback row rows " +
    "savepoint select set table temp temporary then ties to transaction trigger unbounded union unique update " +
    "using vacuum values view virtual when where window with within without"
  ).split(" "),
);

/** 識別子。必要なときだけ引用符を付ける */
export function ident(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name) && !KEYWORDS.has(name.toLowerCase())) return name;
  return `"${name.replaceAll('"', '""')}"`;
}

const idents = (names: readonly string[]): string => names.map(ident).join(", ");

const ACTIONS: Record<ReferentialAction, string> = {
  noAction: "NO ACTION",
  restrict: "RESTRICT",
  cascade: "CASCADE",
  setNull: "SET NULL",
  setDefault: "SET DEFAULT",
};

const LITERAL =
  /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|0x[0-9a-f]+|null|true|false|current_(?:date|time|timestamp)|x?'(?:[^']|'')*')$/i;

/** リテラルと現在時刻のほかは、SQLite では括弧で囲む決まり */
const defaultValue = (value: string): string =>
  LITERAL.test(value) || isWrapped(value, "doubled") ? value : `(${value})`;

export function generateDdl(model: Model): string {
  const tables = [...model.tables].sort((a, b) => compare(a.name, b.name));
  const relations = Map.groupBy(
    [...model.relations].sort((a, b) => compare(a.name, b.name)),
    (r) => r.child.table,
  );
  const sections = [
    `-- モデル: ${model.name}\n-- SQLite 用。kasasagi で生成`,
    ...tables.map((t) =>
      [
        createTable(model, t, relations.get(t.name) ?? []),
        ...(t.indexes ?? []).map((i) => createIndex(t.name, i)),
      ].join("\n"),
    ),
    ...viewStatements(model, (v) => createView(model, v)),
  ];
  return `${sections.join("\n\n")}\n`;
}

/**
 * SQLite にはコメントを付ける文がない。CREATE TABLE の中の -- は、DB にそのまま残る。
 * 外部キーは、あとから付けられないので、テーブルと一緒に作る。参照先は、まだなくてもよい。
 */
function createTable(model: Model, t: Table, relations: readonly Relation[]): string {
  const constraints = (t.uniques ?? []).map((u) => `${named(u.name)}UNIQUE (${idents(u.columns)})`);
  if (t.primaryKey && !t.columns.some((c) => isNumbered(t, c))) {
    constraints.unshift(`${named(t.primaryKey.name)}PRIMARY KEY (${idents(t.primaryKey.columns)})`);
  }
  const definitions = [
    ...t.columns.map((c) => ({ comments: commentLines(c), text: columnLine(model, t, c) })),
    ...[...constraints, ...relations.map(foreignKey)].map((text) => ({ comments: [], text })),
  ];
  const lines = definitions.flatMap(({ comments, text }, i) => [
    ...comments,
    `${text}${i < definitions.length - 1 ? "," : ""}`,
  ]);
  const comments = commentLines(t);
  const open = comments.length > 0 ? `${comments.join("\n")}\n(` : "(";
  return `CREATE TABLE ${ident(t.name)} ${open}\n${lines.map((l) => `    ${l}`).join("\n")}\n);`;
}

/** テーブルと同じ場所に書いたコメントが、DB にそのまま残る */
function createView(model: Model, v: View): string {
  const names = separated(v.columns.map((c) => ident(c.name)));
  const comments = commentLines(v);
  return viewStatement(model, v, {
    head: `CREATE VIEW ${ident(v.name)}${comments.length > 0 ? ` ${comments.join("\n")}\n` : ""}`,
    columns: v.columns.flatMap((c, i) => [...commentLines(c), names[i] as string]),
  });
}

/** 自動採番の、1 つのカラムだけの主キーか */
const isNumbered = (t: Table, c: Column): boolean =>
  c.identity !== undefined && t.primaryKey?.columns.length === 1 && t.primaryKey.columns[0] === c.name;

const named = (name: string | undefined): string => (name === undefined ? "" : `CONSTRAINT ${ident(name)} `);

function columnLine(model: Model, t: Table, c: Column): string {
  const parts = [ident(c.name), resolveType(model, c)];
  // 主キーでも、書かなければ NULL が入ってしまう
  if (c.notNull || t.primaryKey?.columns.includes(c.name)) parts.push("NOT NULL");
  if (c.default !== undefined) parts.push(`DEFAULT ${defaultValue(c.default)}`);
  // 自動採番は、カラムと一緒に書いた主キーにしか付けられない
  if (isNumbered(t, c)) parts.push(`${named(t.primaryKey?.name)}PRIMARY KEY`);
  if (c.identity !== undefined) parts.push("AUTOINCREMENT");
  return parts.join(" ");
}

function foreignKey(r: Relation): string {
  const action = (event: string, a: ReferentialAction | undefined) =>
    a === undefined || a === "noAction" ? "" : ` ON ${event} ${ACTIONS[a]}`;
  return (
    `${named(r.name)}FOREIGN KEY (${idents(r.child.columns)}) ` +
    `REFERENCES ${ident(r.parent.table)} (${idents(r.parent.columns)})` +
    `${action("DELETE", r.onDelete)}${action("UPDATE", r.onUpdate)}`
  );
}

function createIndex(table: string, i: Index): string {
  const columns = i.columns.map((c) => `${ident(c.name)}${c.order === "desc" ? " DESC" : ""}`).join(", ");
  return `CREATE ${i.unique ? "UNIQUE " : ""}INDEX ${ident(i.name)} ON ${ident(table)} (${columns});`;
}
