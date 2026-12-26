// モデルから MySQL と MariaDB の DDL を作る。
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
import { commentText } from "../comment.ts";
import { isWrapped } from "../expression.ts";
import { checkClause, describe, separated, viewStatement, viewStatements } from "../view-ddl.ts";
import type { Product } from "./product.ts";
import { isLarge, parseType } from "./types.ts";

/** 識別子。必要なときだけ引用符を付ける */
export function ident(name: string, { reserved }: Pick<Product, "reserved">): string {
  if (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name) && !reserved.has(name.toLowerCase())) return name;
  return quoted(name);
}
export const quoted = (name: string): string => `\`${name.replaceAll("`", "``")}\``;

const literal = (text: string): string => `'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;

const ACTIONS: Record<ReferentialAction, string> = {
  noAction: "NO ACTION",
  restrict: "RESTRICT",
  cascade: "CASCADE",
  setNull: "SET NULL",
  setDefault: "SET DEFAULT",
};

const LITERAL =
  /^(?:[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?|null|true|false|0x[0-9a-f]+|[bx]?'(?:[^'\\]|''|\\.)*')$/is;
const NOW = /^(?:current_timestamp|now|localtime|localtimestamp)\s*(?:\(\s*(\d?)\s*\))?$/i;
const ON_UPDATE =
  /\s*\bon\s+update\s+((?:current_timestamp|now|localtime|localtimestamp)\s*(?:\(\s*\d?\s*\))?)$/i;

export interface ParsedDefault {
  value: string;
  /** ON UPDATE の後ろの式。日時のカラムで使う */
  onUpdate: string | undefined;
}

export function parseDefault(text: string): ParsedDefault {
  const found = text.match(ON_UPDATE);
  return { value: found ? text.slice(0, found.index) : text, onUpdate: found?.[1] };
}

/** 現在時刻の式なら、小数点以下の桁数 */
export function nowPrecision(expression: string): number | undefined {
  const found = expression.match(NOW);
  return found ? Number(found[1] ?? 0) : undefined;
}

/** 数値、文字列、現在時刻だけの、どちらの DB でも同じ意味になる値か */
export function isPlainDefault(text: string): boolean {
  const { value } = parseDefault(text);
  return LITERAL.test(value) || nowPrecision(value) !== undefined;
}

/** リテラルと現在時刻のほかは、括弧で囲む決まり */
function defaultClause(type: string, text: string): string {
  const { value, onUpdate } = parseDefault(text);
  const { base, modifier } = parseType(type);
  const isNow = /^(datetime|timestamp)$/.test(base) && nowPrecision(value) === Number(modifier ?? 0);
  const bare =
    isNow ||
    (LITERAL.test(value) && (!isLarge(type) || /^null$/i.test(value))) ||
    isWrapped(value, "backslash");
  return `DEFAULT ${bare ? value : `(${value})`}${onUpdate === undefined ? "" : ` ON UPDATE ${onUpdate}`}`;
}

/** 名前の書き方。引用符が要る語は、DB によって違う */
interface Names {
  ident(name: string): string;
  idents(names: readonly string[]): string;
  /** データベース名を付けたテーブル名 */
  table(name: string): string;
}

/** 外部キーを付ける順番 */
export const relationsInOrder = (model: Model): Relation[] =>
  [...model.relations].sort((a, b) => compare(a.child.table, b.child.table) || compare(a.name, b.name));

export function generateDdl(model: Model, product: Product): string {
  const { schema } = model;
  const id = (name: string) => ident(name, product);
  const names: Names = {
    ident: id,
    idents: (list) => list.map(id).join(", "),
    table: (name) => (schema === undefined ? id(name) : `${id(schema)}.${id(name)}`),
  };
  const tables = [...model.tables].sort((a, b) => compare(a.name, b.name));
  const relations = relationsInOrder(model);
  const sections = [
    `-- モデル: ${model.name}\n-- ${product.label} ${product.versions} 用。kasasagi で生成`,
    schema === undefined ? "" : `CREATE DATABASE IF NOT EXISTS ${id(schema)};`,
    ...tables.map((t) => createTable(model, t, names)),
    // テーブルの順番や循環を気にせずに済むよう、外部キーは最後にまとめて付ける
    relations.map((r) => addForeignKey(r, names)).join("\n"),
    // SELECT 文の中の名前は書き換えないので、データベースを省いた名前の探し先を決めてから作る
    model.views.length === 0 || schema === undefined ? "" : `USE ${id(schema)};`,
    ...viewStatements(model, (v) => createView(model, v, names)),
  ];
  return `${sections.filter((s) => s !== "").join("\n\n")}\n`;
}

/** 自動採番にはキーが要るので、インデックスもテーブルと一緒に作る */
function createTable(model: Model, t: Table, names: Names): string {
  const lines = t.columns.map((c) => columnLine(model, c, names));
  if (t.primaryKey) lines.push(`PRIMARY KEY (${names.idents(t.primaryKey.columns)})`);
  for (const u of t.uniques ?? [])
    lines.push(`CONSTRAINT ${names.ident(u.name)} UNIQUE (${names.idents(u.columns)})`);
  for (const i of t.indexes ?? []) lines.push(indexLine(i, names));
  const text = commentText(t);
  const comment = text === undefined ? "" : ` COMMENT = ${literal(text)}`;
  return `CREATE TABLE ${names.table(t.name)} (\n${lines.map((l) => `    ${l}`).join(",\n")}\n)${comment};`;
}

/** ビューにはコメントを付けられないので、作る文の前に書いておく */
function createView(model: Model, v: View, { ident, table }: Names): string {
  const security = v.security ? "SQL SECURITY INVOKER " : "";
  const statement = viewStatement(model, v, {
    head: `CREATE ${security}VIEW ${table(v.name)}`,
    columns: separated(v.columns.map((c) => ident(c.name))),
    tail: checkClause(v),
  });
  return describe(v) + statement;
}

function columnLine(model: Model, c: Column, { ident }: Names): string {
  const type = resolveType(model, c);
  const parts = [ident(c.name), type];
  // TIMESTAMP の扱いが設定で変わらないよう、NULL を許すことも書く
  if (c.notNull) parts.push("NOT NULL");
  else if (parseType(type).base === "timestamp") parts.push("NULL");
  if (c.default !== undefined) parts.push(defaultClause(type, c.default));
  if (c.identity !== undefined) parts.push("AUTO_INCREMENT");
  const text = commentText(c);
  if (text !== undefined) parts.push(`COMMENT ${literal(text)}`);
  return parts.join(" ");
}

function indexLine(i: Index, { ident }: Names): string {
  const columns = i.columns.map((c) => `${ident(c.name)}${c.order === "desc" ? " DESC" : ""}`).join(", ");
  return `${i.unique ? "UNIQUE " : ""}INDEX ${ident(i.name)} (${columns})`;
}

function addForeignKey(r: Relation, { ident, idents, table }: Names): string {
  const action = (event: string, a: ReferentialAction | undefined) =>
    a === undefined || a === "noAction" ? "" : ` ON ${event} ${ACTIONS[a]}`;
  return (
    `ALTER TABLE ${table(r.child.table)}\n` +
    `    ADD CONSTRAINT ${ident(r.name)} FOREIGN KEY (${idents(r.child.columns)})\n` +
    `    REFERENCES ${table(r.parent.table)} (${idents(r.parent.columns)})` +
    `${action("DELETE", r.onDelete)}${action("UPDATE", r.onUpdate)};`
  );
}
