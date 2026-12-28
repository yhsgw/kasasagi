// 型を、どの DB にも寄らない共通の形を 1 つ挟んで変換する。共通の形は、変換の間だけ使い、保存しない。
import { type Message, message } from "../../i18n/message.ts";
import { canonicalType as bigqueryType } from "../dialects/bigquery/types.ts";
import { dialectOf } from "../dialects/index.ts";
import { MARIADB } from "../dialects/mariadb/product.ts";
import { MYSQL, type Product } from "../dialects/mysql/product.ts";
import { canonicalType as mysqlType } from "../dialects/mysql/types.ts";
import { canonicalType as postgresqlType } from "../dialects/postgresql/types.ts";
import { canonicalType as sqliteType } from "../dialects/sqlite/types.ts";
import type { Database } from "../model.ts";

export type Common =
  | { kind: "integer"; bytes: number; unsigned?: boolean; serial?: boolean }
  | { kind: "decimal"; precision?: number; scale?: number }
  | { kind: "float"; bytes: 4 | 8 }
  | { kind: "string"; length?: number; fixed?: boolean }
  | { kind: "binary"; length?: number; fixed?: boolean }
  /** digits は、秒の小数の桁数。zone は、時差を考えた時刻か */
  | { kind: "time" | "timestamp"; digits: number; zone?: boolean }
  | { kind: "boolean" | "date" | "json" | "uuid" }
  | { kind: "array"; element: Common };

const integer = (bytes: number, more: { serial?: boolean } = {}): Common => ({
  kind: "integer",
  bytes,
  ...more,
});

/** 括弧のない型と、括弧の中の数を受け取る型 */
type Reader = Common | ((n: number[]) => Common | undefined);

const decimal: Reader = ([precision, scale]) =>
  precision === undefined ? { kind: "decimal" } : { kind: "decimal", precision, scale: scale ?? 0 };
const sized =
  (kind: "string" | "binary"): Reader =>
  ([length]) => ({ kind, ...(length === undefined ? {} : { length }) });
const string = sized("string");
const binary = sized("binary");
const fixed =
  (kind: "string" | "binary"): Reader =>
  ([length = 1]) => ({ kind, length, fixed: true });
/** missing は、桁数を省いたときの意味 */
const clock =
  (kind: "time" | "timestamp", missing: number, zone = false): Reader =>
  ([digits = missing]) => ({ kind, digits, ...(zone ? { zone } : {}) });
const float = (bytes: 4 | 8): Reader => ({ kind: "float", bytes });
const plain = (kind: "boolean" | "date" | "json" | "uuid"): Reader => ({ kind });

const MYSQL_READERS: Record<string, Reader> = {
  tinyint: integer(1),
  smallint: integer(2),
  mediumint: integer(3),
  int: integer(4),
  bigint: integer(8),
  serial: { kind: "integer", bytes: 8, unsigned: true, serial: true },
  year: integer(2),
  decimal,
  float: float(4),
  double: float(8),
  boolean: plain("boolean"),
  char: fixed("string"),
  varchar: string,
  tinytext: { kind: "string" },
  text: { kind: "string" },
  mediumtext: { kind: "string" },
  longtext: { kind: "string" },
  binary: fixed("binary"),
  varbinary: binary,
  tinyblob: { kind: "binary" },
  blob: { kind: "binary" },
  mediumblob: { kind: "binary" },
  longblob: { kind: "binary" },
  date: plain("date"),
  time: clock("time", 0),
  datetime: clock("timestamp", 0),
  timestamp: clock("timestamp", 0, true),
  json: plain("json"),
};

const READERS: Record<Database, Record<string, Reader>> = {
  postgresql: {
    smallint: integer(2),
    integer: integer(4),
    bigint: integer(8),
    smallserial: integer(2, { serial: true }),
    serial: integer(4, { serial: true }),
    bigserial: integer(8, { serial: true }),
    numeric: decimal,
    real: float(4),
    "double precision": float(8),
    boolean: plain("boolean"),
    char: fixed("string"),
    varchar: string,
    text: string,
    bytea: binary,
    date: plain("date"),
    time: clock("time", 6),
    timetz: clock("time", 6, true),
    timestamp: clock("timestamp", 6),
    timestamptz: clock("timestamp", 6, true),
    json: plain("json"),
    jsonb: plain("json"),
    uuid: plain("uuid"),
  },
  mysql: MYSQL_READERS,
  mariadb: { ...MYSQL_READERS, uuid: plain("uuid") },
  // SQLite の整数は、型の名前によらず 64 ビットまで入る
  sqlite: {
    ...Object.fromEntries(
      "integer int bigint smallint tinyint mediumint int8 int4 int2".split(" ").map((n) => [n, integer(8)]),
    ),
    numeric: decimal,
    decimal,
    real: float(8),
    double: float(8),
    "double precision": float(8),
    float: float(8),
    boolean: plain("boolean"),
    bool: plain("boolean"),
    char: fixed("string"),
    varchar: string,
    nvarchar: string,
    text: string,
    clob: string,
    blob: binary,
    date: plain("date"),
    time: clock("time", 6),
    datetime: clock("timestamp", 6),
    timestamp: clock("timestamp", 6),
    json: plain("json"),
    uuid: plain("uuid"),
  },
  bigquery: {
    INT64: integer(8),
    NUMERIC: ([p = 38, s = p === 38 ? 9 : 0]) => ({ kind: "decimal", precision: p, scale: s }),
    BIGNUMERIC: decimal,
    FLOAT64: float(8),
    BOOL: plain("boolean"),
    STRING: string,
    BYTES: binary,
    DATE: plain("date"),
    TIME: clock("time", 6),
    DATETIME: clock("timestamp", 6),
    TIMESTAMP: clock("timestamp", 6, true),
    JSON: plain("json"),
  },
};

const CANONICAL: Record<Database, (type: string) => string> = {
  postgresql: postgresqlType,
  mysql: mysqlType,
  mariadb: mysqlType,
  sqlite: sqliteType,
  bigquery: bigqueryType,
};

/** 共通の形にする。ほかの DB に対応するものがない型なら undefined */
export function readType(type: string, from: Database): Common | undefined {
  const text = CANONICAL[from](type);
  const inner = from === "bigquery" ? text.match(/^ARRAY<(.*)>$/)?.[1] : text.match(/^(.*)\[\]$/)?.[1];
  if (inner !== undefined) {
    const element = readType(inner, from);
    // 配列の配列は、BigQuery にない
    return element && element.kind !== "array" ? { kind: "array", element } : undefined;
  }
  const m = text.match(/^([\p{L}_][\p{L}\p{N}_ ]*?)(?:\((\d+(?:, ?\d+)?)\))?( unsigned)?$/u);
  if (!m) return undefined;
  const readers = READERS[from];
  const name = m[1] as string;
  const reader = Object.hasOwn(readers, name) ? readers[name] : undefined;
  const numbers = m[2]?.split(",").map(Number) ?? [];
  const found = typeof reader === "function" ? reader(numbers) : reader;
  return found?.kind === "integer" && m[3] ? { ...found, unsigned: true } : found;
}

export interface Written {
  type: string;
  /** 利用者に確かめてもらうこと */
  check?: Message;
}

const paren = (...n: (number | undefined)[]) => {
  const values = n.filter((x) => x !== undefined);
  return values.length > 0 ? `(${values.join(",")})` : "";
};
const NO_UNSIGNED = message("conversion.noUnsigned");
const NO_OFFSET = message("conversion.noOffset");

/** 共通の形を、その DB の型にする。対応するものがなければ undefined */
const WRITERS: Record<Database, (c: Common, keyed: boolean) => Written | undefined> = {
  postgresql(c) {
    switch (c.kind) {
      case "integer": {
        const bytes = c.unsigned ? c.bytes * 2 : c.bytes;
        const type = bytes <= 2 ? "smallint" : c.bytes === 3 || bytes <= 4 ? "integer" : "bigint";
        return { type, ...(bytes > 8 ? { check: NO_UNSIGNED } : {}) };
      }
      case "decimal":
        return { type: `numeric${paren(c.precision, c.scale)}` };
      case "float":
        return { type: c.bytes === 4 ? "real" : "double precision" };
      case "string":
        return {
          type: c.length === undefined ? "text" : `${c.fixed ? "char" : "varchar"}${paren(c.length)}`,
        };
      case "binary":
        return {
          type: "bytea",
          ...(c.length === undefined ? {} : { check: message("conversion.noLengthLimit") }),
        };
      case "time":
      case "timestamp":
        return { type: `${c.kind}${c.zone ? "tz" : ""}${c.digits === 6 ? "" : paren(c.digits)}` };
      case "json":
        return { type: "jsonb" };
      case "array": {
        const element = WRITERS.postgresql(c.element, false);
        return element && { ...element, type: `${element.type}[]` };
      }
      default:
        return { type: c.kind };
    }
  },
  mysql: (c, keyed) => writeMysql(c, keyed, MYSQL),
  mariadb: (c, keyed) => (c.kind === "uuid" ? { type: "uuid" } : writeMysql(c, keyed, MARIADB)),
  sqlite(c) {
    switch (c.kind) {
      case "integer":
        return { type: "integer", ...(c.unsigned && c.bytes === 8 ? { check: NO_UNSIGNED } : {}) };
      case "decimal":
        return {
          type: c.precision === undefined ? "numeric" : `decimal${paren(c.precision, c.scale)}`,
          check: message("conversion.sqliteDecimal"),
        };
      case "float":
        return { type: "real" };
      case "string":
        return c.length === undefined
          ? { type: "text" }
          : {
              type: `${c.fixed ? "char" : "varchar"}${paren(c.length)}`,
              check: message("conversion.sqliteLength"),
            };
      case "binary":
        return { type: "blob" };
      case "time":
      case "timestamp":
        return {
          type: c.kind === "time" ? "time" : "datetime",
          ...(c.zone ? { check: NO_OFFSET } : {}),
        };
      case "json":
      case "uuid":
        return { type: "text" };
      case "array":
        return undefined;
      default:
        return { type: c.kind };
    }
  },
  bigquery(c) {
    switch (c.kind) {
      case "integer":
        return { type: "INT64", ...(c.unsigned && c.bytes === 8 ? { check: NO_UNSIGNED } : {}) };
      case "decimal": {
        const { precision: p, scale: s = 0 } = c;
        const digits = p === undefined ? "" : s === 0 ? `(${p})` : `(${p}, ${s})`;
        if (p === 38 && s === 9) return { type: "NUMERIC" };
        if (p !== undefined && p >= Math.max(1, s)) {
          if (s <= 9 && p <= s + 29) return { type: `NUMERIC${digits}` };
          if (s <= 38 && p <= s + 38) return { type: `BIGNUMERIC${digits}` };
        }
        return { type: "BIGNUMERIC", check: message("conversion.digitsChange") };
      }
      case "float":
        return { type: "FLOAT64" };
      case "boolean":
        return { type: "BOOL" };
      case "string":
        return { type: `STRING${paren(c.length)}` };
      case "binary":
        return { type: `BYTES${paren(c.length)}` };
      case "time":
        return { type: "TIME", ...(c.zone ? { check: NO_OFFSET } : {}) };
      case "timestamp":
        return { type: c.zone ? "TIMESTAMP" : "DATETIME" };
      case "uuid":
        return { type: "STRING" };
      case "array": {
        const element = WRITERS.bigquery(c.element, false);
        return element && { ...element, type: `ARRAY<${element.type}>` };
      }
      default:
        return { type: c.kind.toUpperCase() };
    }
  },
};

function writeMysql(c: Common, keyed: boolean, { maxScale, timestampLimit }: Product): Written | undefined {
  switch (c.kind) {
    case "integer": {
      const type = { 1: "tinyint", 2: "smallint", 3: "mediumint", 4: "int" }[c.bytes] ?? "bigint";
      return { type: `${type}${c.unsigned ? " unsigned" : ""}` };
    }
    case "decimal": {
      const { precision, scale = 0 } = c;
      if (precision === undefined)
        return { type: "decimal(38,9)", check: message("conversion.digitsChosen") };
      if (precision > 65 || scale > maxScale)
        return { type: `decimal(65,${maxScale})`, check: message("conversion.digitsReduced") };
      return scale > precision ? undefined : { type: `decimal${paren(precision, scale)}` };
    }
    case "float":
      return { type: c.bytes === 4 ? "float" : "double" };
    case "string":
      if (c.length !== undefined && c.length <= 16_383) {
        return { type: `${c.fixed && c.length <= 255 ? "char" : "varchar"}${paren(c.length)}` };
      }
      return keyed ? { type: "varchar(255)", check: message("conversion.keyLength") } : { type: "longtext" };
    case "binary":
      if (c.length !== undefined && c.length <= 65_535) {
        return { type: `${c.fixed && c.length <= 255 ? "binary" : "varbinary"}${paren(c.length)}` };
      }
      return keyed
        ? { type: "varbinary(255)", check: message("conversion.keyLength") }
        : { type: "longblob" };
    case "time":
      return {
        type: `time${paren(c.digits || undefined)}`,
        ...(c.zone ? { check: NO_OFFSET } : {}),
      };
    case "timestamp":
      return c.zone
        ? {
            type: `timestamp${paren(c.digits || undefined)}`,
            check: timestampLimit,
          }
        : { type: `datetime${paren(c.digits || undefined)}` };
    case "uuid":
      return { type: "char(36)", check: message("conversion.asString") };
    case "array":
      return undefined;
    default:
      return { type: c.kind };
  }
}

/** keyed は、キーや索引、外部キーに使うカラムか */
export const writeType = (common: Common, to: Database, keyed: boolean): Written | undefined =>
  WRITERS[to](common, keyed);

/** 直せない型。できるだけそのまま残し、書けない文字があれば、型の名前だけにする */
export function leaveType(type: string, to: Database): string {
  if (dialectOf({ database: to }).typeProblem(type) === undefined) return type;
  return type.match(/[\p{L}_][\p{L}\p{N}_]*/u)?.[0] ?? "unknown";
}
