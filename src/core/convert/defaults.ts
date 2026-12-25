// デフォルトの式の変換。値と、現在時刻などの決まった式だけを直す。
import { isWrapped } from "../dialects/expression.ts";
import type { Database } from "../model.ts";
import { isMysqlFamily } from "./family.ts";
import type { Common } from "./types.ts";

type Value =
  | { kind: "string" | "number"; text: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "null" | "now" | "today" | "uuid" };

const FUNCTIONS: [RegExp, "now" | "today" | "uuid"][] = [
  [/^(now\(\)|(current_timestamp|localtimestamp|current_datetime)(\(\d?\))?|datetime\('now'\))$/i, "now"],
  [/^(current_date(\(\))?|curdate\(\)|date\('now'\))$/i, "today"],
  [/^(gen_random_uuid\(\)|uuid_generate_v4\(\)|uuidv4\(\)|uuid\(\)|generate_uuid\(\))$/i, "uuid"],
];

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"' };

/** 引用符で囲んだ文字列の中身。読めない書き方なら undefined */
function unquote(text: string, from: Database): string | undefined {
  if (from === "postgresql" || from === "sqlite") {
    return /^'(?:[^']|'')*'$/.test(text) ? text.slice(1, -1).replaceAll("''", "'") : undefined;
  }
  const family = isMysqlFamily(from);
  const pattern = family ? /^'(?:[^'\\]|''|\\.)*'$/s : /^(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")$/;
  if (!pattern.test(text)) return undefined;
  let known = true;
  const value = text.slice(1, -1).replace(family ? /''|\\(.)/gs : /\\(.)/g, (_, escaped?: string) => {
    if (escaped === undefined) return "'";
    const found = Object.hasOwn(ESCAPES, escaped) ? ESCAPES[escaped] : undefined;
    if (found === undefined) known = false;
    return found ?? "";
  });
  return known ? value : undefined;
}

function quote(value: string, to: Database): string {
  if (to === "postgresql" || to === "sqlite") return `'${value.replaceAll("'", "''")}'`;
  const escaped = value.replaceAll("\\", "\\\\");
  if (isMysqlFamily(to)) return `'${escaped.replaceAll("'", "''")}'`;
  const text = escaped
    .replaceAll("'", "\\'")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
  return `'${text}'`;
}

function read(expression: string, from: Database): Value | undefined {
  let text = expression.trim();
  while (isWrapped(text, isMysqlFamily(from) ? "backslash" : "doubled")) text = text.slice(1, -1).trim();
  // PostgreSQL は、値のうしろに型を付けて返す
  const cast =
    from === "postgresql" &&
    text.match(/^('(?:[^']|'')*'|-?[\d.]+|\(-?[\d.]+\)|null)::[\p{L}\p{N}_ ()[\],."]+$/iu);
  if (cast) return read(cast[1] as string, from);
  if (/^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(text)) return { kind: "number", text };
  if (/^null$/i.test(text)) return { kind: "null" };
  if (/^(true|false)$/i.test(text)) return { kind: "boolean", value: /^t/i.test(text) };
  const found = FUNCTIONS.find(([pattern]) => pattern.test(text));
  if (found) return { kind: found[1] };
  const string = unquote(text, from);
  return string === undefined ? undefined : { kind: "string", text: string };
}

// 桁数は、カラムと同じでなければならない
const mysqlNow = (c: { digits: number }) =>
  c.digits === 0 ? "CURRENT_TIMESTAMP" : `CURRENT_TIMESTAMP(${c.digits})`;
const NOW: Record<Database, (c: Common & { kind: "timestamp" }) => string> = {
  postgresql: () => "now()",
  mysql: mysqlNow,
  mariadb: mysqlNow,
  sqlite: () => "CURRENT_TIMESTAMP",
  bigquery: (c) => (c.zone ? "CURRENT_TIMESTAMP()" : "CURRENT_DATETIME()"),
};
const TODAY: Record<Database, string> = {
  postgresql: "CURRENT_DATE",
  mysql: "curdate()",
  mariadb: "curdate()",
  sqlite: "CURRENT_DATE",
  bigquery: "CURRENT_DATE()",
};
const UUID: Record<Database, string | undefined> = {
  postgresql: "gen_random_uuid()",
  mysql: "uuid()",
  mariadb: "uuid()",
  // 決まった書き方がない
  sqlite: undefined,
  bigquery: "GENERATE_UUID()",
};

const NUMBER = /^[+-]?\d+(\.\d+)?$/;

/** 直した式。決まった式でなければ undefined */
export function convertDefault(
  expression: string,
  common: Common | undefined,
  from: Database,
  to: Database,
): string | undefined {
  const value = read(expression, from);
  if (!value || !common) return undefined;
  const { kind } = common;
  switch (value.kind) {
    case "null":
      return "NULL";
    case "now":
      if (kind === "date") return TODAY[to];
      return kind === "timestamp" ? NOW[to](common as Common & { kind: "timestamp" }) : undefined;
    case "today":
      return kind === "date" ? TODAY[to] : undefined;
    case "uuid":
      return kind === "uuid" || kind === "string" ? UUID[to] : undefined;
    case "boolean":
      return kind === "boolean" ? String(value.value) : undefined;
    case "number":
      if (kind === "boolean") return /^[01]$/.test(value.text) ? String(value.text === "1") : undefined;
      if (kind === "string") return quote(value.text, to);
      return ["integer", "decimal", "float"].includes(kind) ? value.text : undefined;
    case "string":
      if (kind === "boolean" && /^([01tf]|true|false)$/i.test(value.text))
        return String(/^[1t]/i.test(value.text));
      if (["integer", "decimal", "float"].includes(kind))
        return NUMBER.test(value.text) ? value.text : undefined;
      if (kind === "json" && to === "bigquery") return `JSON ${quote(value.text, to)}`;
      if (kind === "array") return value.text === "{}" && to === "bigquery" ? "[]" : undefined;
      return kind === "boolean" || kind === "binary" ? undefined : quote(value.text, to);
  }
}
