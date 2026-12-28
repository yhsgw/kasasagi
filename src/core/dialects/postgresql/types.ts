// PostgreSQL の型の名前。別名をそろえ、比較と検査ができるようにする。
import { type Message, message } from "../../../i18n/message.ts";
import type { Problem } from "../../issue.ts";

/** 別名 → このツールで使う短い名前 */
const ALIASES = new Map(
  Object.entries({
    int8: "bigint",
    int: "integer",
    int4: "integer",
    int2: "smallint",
    decimal: "numeric",
    dec: "numeric",
    float8: "double precision",
    float: "double precision",
    float4: "real",
    bool: "boolean",
    "character varying": "varchar",
    "char varying": "varchar",
    "national character varying": "varchar",
    character: "char",
    "national character": "char",
    nchar: "char",
    "bit varying": "varbit",
    "timestamp without time zone": "timestamp",
    "timestamp with time zone": "timestamptz",
    "time without time zone": "time",
    "time with time zone": "timetz",
    serial2: "smallserial",
    serial4: "serial",
    serial8: "bigserial",
  }),
);

/** 括弧の指定を取れる型と、値の範囲 */
const MODIFIERS = new Map(
  Object.entries({
    varchar: { count: 1, min: 1, max: 10485760 },
    char: { count: 1, min: 1, max: 10485760 },
    bit: { count: 1, min: 1, max: 83886080 },
    varbit: { count: 1, min: 1, max: 83886080 },
    numeric: { count: 2, min: 1, max: 1000 },
    time: { count: 1, min: 0, max: 6 },
    timetz: { count: 1, min: 0, max: 6 },
    timestamp: { count: 1, min: 0, max: 6 },
    timestamptz: { count: 1, min: 0, max: 6 },
    interval: { count: 1, min: 0, max: 6 },
  }),
);

/** PostgreSQL 15 以降に、はじめからある型(別名をそろえたあとの名前) */
export const BUILTIN_TYPES: ReadonlySet<string> = new Set(
  (
    "bit|boolean|char|bytea|cidr|circle|date|datemultirange|daterange|real|double precision|inet|" +
    "smallint|integer|int4multirange|int4range|bigint|int8multirange|int8range|interval|json|jsonb|" +
    "jsonpath|line|lseg|box|point|macaddr|macaddr8|money|numeric|nummultirange|numrange|oid|path|polygon|text|" +
    "time|timestamp|timestamptz|timetz|tsmultirange|tsquery|tsrange|tstzmultirange|tstzrange|tsvector|" +
    "uuid|varbit|varchar|xid|xid8|xml|name|smallserial|serial|bigserial"
  ).split("|"),
);

export const ALIAS_NAMES: readonly string[] = [...ALIASES.keys()];

interface ParsedType {
  /** 別名をそろえた、括弧と配列を除いた名前 */
  base: string;
  modifier: string | undefined;
  /** "[]" の並び。配列でなければ空文字 */
  array: string;
}

function parseType(type: string): ParsedType {
  const spaced = type.trim().replace(/\s+/g, " ");
  // 引用符つきの名前は、大文字と小文字を区別するので手を加えない
  if (spaced.includes('"')) return { base: spaced, modifier: undefined, array: "" };
  const lower = spaced.toLowerCase();
  const array = (lower.match(/\[\d*\]/g) ?? []).map(() => "[]").join("");
  let rest = lower.replace(/\s*\[\d*\]/g, "");
  let modifier: string | undefined;
  rest = rest.replace(/\s*\(([^()]*)\)/, (_, inner: string) => {
    modifier = inner.replace(/\s/g, "");
    return "";
  });
  let base = ALIASES.get(rest) ?? rest;
  // float(n) は、精度によって real か double precision になる
  if ((rest === "float" || rest === "float8") && modifier !== undefined) {
    base = Number(modifier) <= 24 ? "real" : "double precision";
    modifier = undefined;
  }
  if ((base === "char" || base === "bit") && modifier === undefined) modifier = "1";
  if (base === "numeric" && modifier !== undefined && !modifier.includes(",")) modifier += ",0";
  return { base, modifier, array };
}

/** 書き方の違いをなくした型。同じ型なら、同じ文字列になる */
export function canonicalType(type: string): string {
  const { base, modifier, array } = parseType(type);
  return `${base}${modifier === undefined ? "" : `(${modifier})`}${array}`;
}

export const isSerial = (type: string): boolean => /^(small|big)?serial$/.test(canonicalType(type));
export const isInteger = (type: string): boolean => /^(smallint|integer|bigint)$/.test(canonicalType(type));

/**
 * 型の書き方として受け付けられないときに理由を返す。
 * 型は DDL にそのまま出るので、文の区切りやコメントになる文字は認めない。
 */
export function typeProblem(type: string): Message | undefined {
  if (type.trim() === "") return message("type.empty");
  if (type !== type.trim()) return message("type.spaces");
  if (!/^[\p{L}\p{N}_$ ."(),[\]-]+$/u.test(type) || type.includes("--")) {
    return message("type.characters");
  }
  return undefined;
}

/** serial と identity は採番の指定なので、参照する側では元の整数型にする */
export function referenceType(type: string): string {
  const serial = new Map([
    ["smallserial", "smallint"],
    ["serial", "integer"],
    ["bigserial", "bigint"],
  ]);
  return serial.get(type.toLowerCase()) ?? type;
}

/** 括弧の対応が取れているか。引用符の中は見ない */
function isBalanced(type: string): boolean {
  const open: string[] = [];
  for (const ch of type.replace(/"[^"]*"/g, "")) {
    if (ch === "(" || ch === "[") open.push(ch);
    else if (ch === ")" && open.pop() !== "(") return false;
    else if (ch === "]" && open.pop() !== "[") return false;
  }
  return open.length === 0;
}

/** 型そのものの誤り。DDL を流す前に分かるものだけを返す */
export const typeMistake = (type: string): Message | undefined => findTypeMistake(type)?.text;
export function findTypeMistake(type: string): Problem | undefined {
  if (!isBalanced(type)) return { id: ["typeOpen", type], text: message("type.open", { type }) };
  const { base, modifier } = parseType(type);
  if (!BUILTIN_TYPES.has(base) || modifier === undefined) return undefined;
  const rule = MODIFIERS.get(base);
  if (!rule) return { id: ["typeNoModifier", base], text: message("type.noModifier", { type: base }) };
  const parts = modifier.split(",");
  const numbers = parts.map(Number);
  const first = numbers[0] as number;
  if (parts.length > rule.count || parts.includes("") || !numbers.every(Number.isInteger)) {
    return { id: ["typeModifier", type], text: message("type.modifier", { type }) };
  }
  if (first < rule.min || first > rule.max) {
    return {
      id: ["typeRange", type],
      text: message("type.range", { type, min: rule.min, max: rule.max }),
    };
  }
  return undefined;
}

export function isBuiltin(type: string): boolean {
  const { base } = parseType(type);
  return BUILTIN_TYPES.has(base) || base.startsWith("interval ");
}

/** 数値の型の広さ。狭い型から広い型へは、値を失わずに自動で変換される */
const NUMBER_WIDTH = new Map([
  ["smallint", 0],
  ["integer", 0],
  ["bigint", 0],
  ["numeric", 1],
  ["real", 2],
  ["double precision", 2],
]);

function numberWidth({ base, array }: ParsedType): number | undefined {
  return array === "" ? NUMBER_WIDTH.get(base) : undefined;
}

/**
 * 数値どうしの外部キーで、子の型のほうが広いか。値を比べるには、子の値を親の型に変えられなければならない。
 * 逆向き(親が numeric で子が integer など)は、参照できる。
 */
export function isWiderNumber(parent: string, child: string): boolean {
  const [a, b] = [numberWidth(parseType(parent)), numberWidth(parseType(child))];
  return a !== undefined && b !== undefined && b > a;
}

/** 外部キーの両側の型の相性 */
export function comparable(parent: string, child: string): "same" | "different" | "impossible" {
  const [a, b] = [parseType(parent), parseType(child)];
  if (a.base === b.base && a.array === b.array) return "same";
  if (isWiderNumber(parent, child)) return "impossible";
  const group = (t: ParsedType) => {
    if (t.array !== "" || !BUILTIN_TYPES.has(t.base)) return "unknown";
    if (NUMBER_WIDTH.has(t.base)) return "number";
    if (["text", "varchar", "char", "name"].includes(t.base)) return "text";
    if (["date", "timestamp", "timestamptz"].includes(t.base)) return "date";
    return t.base;
  };
  if (group(a) === "unknown" || group(b) === "unknown") return "different";
  return group(a) === group(b) ? "different" : "impossible";
}
