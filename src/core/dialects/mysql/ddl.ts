// モデルから MySQL の DDL を作る。
import {
  type Column,
  compare,
  type Index,
  type Model,
  type ReferentialAction,
  type Relation,
  resolveType,
  type Table,
} from "../../model.ts";
import { commentText } from "../comment.ts";
import { isLarge, parseType } from "./types.ts";

/** 引用符なしではテーブル名やカラム名に使えない語(MySQL 9.7 の information_schema.KEYWORDS から) */
export const RESERVED: ReadonlySet<string> = new Set(
  (
    "accessible add all alter analyze and as asc asensitive before between bigint binary blob both by call " +
    "cascade case change char character check collate column condition constraint continue convert create cross " +
    "cube cume_dist current_date current_time current_timestamp current_user cursor database databases day_hour " +
    "day_microsecond day_minute day_second dec decimal declare default delayed delete dense_rank desc describe " +
    "deterministic distinct distinctrow div double drop dual each else elseif empty enclosed escaped except " +
    "exists exit explain external false fetch first_value float float4 float8 for force foreign from fulltext " +
    "function generated get grant group grouping groups having high_priority hour_microsecond hour_minute " +
    "hour_second if ignore in index infile inner inout insensitive insert int int1 int2 int3 int4 int8 integer " +
    "intersect interval into io_after_gtids io_before_gtids is iterate join json_table key keys kill lag " +
    "last_value lateral lead leading leave left library like limit linear lines load localtime localtimestamp " +
    "lock long longblob longtext loop low_priority manual master_bind master_ssl_verify_server_cert match maxvalue " +
    "mediumblob mediumint mediumtext middleint minute_microsecond minute_second mod modifies natural not " +
    "no_write_to_binlog nth_value ntile null numeric of on optimize optimizer_costs option optionally or order " +
    "out outer outfile over parallel partition percent_rank precision primary procedure purge qualify range rank " +
    "read reads read_write real recursive references regexp release rename repeat replace require resignal " +
    "restrict return revoke right rlike row rows row_number schema schemas second_microsecond select sensitive " +
    "separator set show signal smallint spatial specific sql sqlexception sqlstate sqlwarning sql_big_result " +
    "sql_calc_found_rows sql_small_result ssl starting stored straight_join system table tablesample terminated " +
    "then tinyblob tinyint tinytext to trailing trigger true undo union unique unlock unsigned update usage use " +
    "using utc_date utc_time utc_timestamp values varbinary varchar varcharacter varying virtual when where " +
    "while window with write xor year_month zerofill"
  ).split(" "),
);

/** 識別子。必要なときだけ引用符を付ける */
export function ident(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name) && !RESERVED.has(name.toLowerCase())) return name;
  return `\`${name.replaceAll("`", "``")}\``;
}

const literal = (text: string): string => `'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
const idents = (names: readonly string[]): string => names.map(ident).join(", ");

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

/** 式の全体が、1 組の括弧で囲まれているか */
export function isWrapped(expression: string): boolean {
  let depth = 0;
  for (const m of expression.matchAll(/'(?:[^'\\]|''|\\.)*'|[()]|[^'()]+/gs)) {
    if (m[0] === "(") depth++;
    else if (m[0] === ")") depth--;
    if (depth === 0) return m[0] === ")" && m.index === expression.length - 1;
  }
  return false;
}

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

/** リテラルと現在時刻のほかは、MySQL では括弧で囲む決まり */
function defaultClause(type: string, text: string): string {
  const { value, onUpdate } = parseDefault(text);
  const { base, modifier } = parseType(type);
  const isNow = /^(datetime|timestamp)$/.test(base) && nowPrecision(value) === Number(modifier ?? 0);
  const bare =
    isNow || (LITERAL.test(value) && (!isLarge(type) || /^null$/i.test(value))) || isWrapped(value);
  return `DEFAULT ${bare ? value : `(${value})`}${onUpdate === undefined ? "" : ` ON UPDATE ${onUpdate}`}`;
}

export function generateDdl(model: Model): string {
  const { schema } = model;
  const qualify = (name: string) => (schema === undefined ? ident(name) : `${ident(schema)}.${ident(name)}`);
  const tables = [...model.tables].sort((a, b) => compare(a.name, b.name));
  const relations = [...model.relations].sort(
    (a, b) => compare(a.child.table, b.child.table) || compare(a.name, b.name),
  );
  const sections = [
    `-- モデル: ${model.name}\n-- MySQL 9.7、8.4 用。kasasagi で生成`,
    schema === undefined ? "" : `CREATE DATABASE IF NOT EXISTS ${ident(schema)};`,
    ...tables.map((t) => createTable(model, t, qualify)),
    // テーブルの順番や循環を気にせずに済むよう、外部キーは最後にまとめて付ける
    relations.map((r) => addForeignKey(r, qualify)).join("\n"),
  ];
  return `${sections.filter((s) => s !== "").join("\n\n")}\n`;
}

type Qualify = (name: string) => string;

/** 自動採番にはキーが要るので、インデックスもテーブルと一緒に作る */
function createTable(model: Model, t: Table, qualify: Qualify): string {
  const lines = t.columns.map((c) => columnLine(model, c));
  if (t.primaryKey) lines.push(`PRIMARY KEY (${idents(t.primaryKey.columns)})`);
  for (const u of t.uniques ?? []) lines.push(`CONSTRAINT ${ident(u.name)} UNIQUE (${idents(u.columns)})`);
  for (const i of t.indexes ?? []) lines.push(indexLine(i));
  const text = commentText(t);
  const comment = text === undefined ? "" : ` COMMENT = ${literal(text)}`;
  return `CREATE TABLE ${qualify(t.name)} (\n${lines.map((l) => `    ${l}`).join(",\n")}\n)${comment};`;
}

function columnLine(model: Model, c: Column): string {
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

function indexLine(i: Index): string {
  const columns = i.columns.map((c) => `${ident(c.name)}${c.order === "desc" ? " DESC" : ""}`).join(", ");
  return `${i.unique ? "UNIQUE " : ""}INDEX ${ident(i.name)} (${columns})`;
}

function addForeignKey(r: Relation, qualify: Qualify): string {
  const action = (event: string, a: ReferentialAction | undefined) =>
    a === undefined || a === "noAction" ? "" : ` ON ${event} ${ACTIONS[a]}`;
  return (
    `ALTER TABLE ${qualify(r.child.table)}\n` +
    `    ADD CONSTRAINT ${ident(r.name)} FOREIGN KEY (${idents(r.child.columns)})\n` +
    `    REFERENCES ${qualify(r.parent.table)} (${idents(r.parent.columns)})` +
    `${action("DELETE", r.onDelete)}${action("UPDATE", r.onUpdate)};`
  );
}
