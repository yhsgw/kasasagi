// PostgreSQL で、必ず成功すると言える型とデフォルトだけを見分ける。分からないものは、認めない。
import { canonicalType, isSerial, referenceType } from "../dialects/postgresql/types.ts";

const INTEGERS = new Map([
  ["smallint", 2n ** 15n],
  ["integer", 2n ** 31n],
  ["bigint", 2n ** 63n],
]);
const WIDTHS = [...INTEGERS.keys()];

function sizeOf(type: string): { base: string; numbers: number[] } {
  const [, base = type, inner] = type.match(/^([^()]*)\(([\d,]+)\)$/) ?? [];
  return { base, numbers: inner?.split(",").map(Number) ?? [] };
}

/**
 * 値を変えずに広げられる型の組か。ここにない組は、広がるように見えても認めない。
 * quick は定義だけが変わるもの、rewrite は表の全部の行を書き直すもの
 */
export function widening(from: string, to: string): "quick" | "rewrite" | undefined {
  if (isSerial(from) !== isSerial(to)) return undefined;
  const [a, b] = [from, to].map((t) => sizeOf(referenceType(canonicalType(t)))) as [
    ReturnType<typeof sizeOf>,
    ReturnType<typeof sizeOf>,
  ];
  const [x, y] = [WIDTHS.indexOf(a.base), WIDTHS.indexOf(b.base)];
  if (x >= 0 && y > x) return "rewrite";
  if (a.base === "varchar") {
    if (b.base === "text") return "quick";
    if (b.base !== "varchar" || a.numbers.length === 0) return undefined;
    return b.numbers.length === 0 || (b.numbers[0] as number) > (a.numbers[0] as number)
      ? "quick"
      : undefined;
  }
  if (a.base === "numeric" && b.base === "numeric" && a.numbers.length === 2) {
    const [[p, s], [q, t]] = [a.numbers, b.numbers] as [[number, number], [number, number]];
    // 小数の桁を変えると、値の表し方が変わる
    return b.numbers.length === 0 || (s === t && q > p) ? "quick" : undefined;
  }
  return undefined;
}

const isDate = (text: string): boolean => {
  const [y, m, d] = (text.match(/^(\d{4})-(\d\d)-(\d\d)$/)?.slice(1) ?? []).map(Number);
  if (!y || !m || !d) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  // 100 年より前の年は、別の年として読まれる
  return y >= 1000 && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** 文字で書いた値を、その型で必ず読めるか */
function reads(text: string, type: string): boolean {
  const { base, numbers } = sizeOf(type);
  const integer = INTEGERS.get(base);
  if (integer !== undefined) {
    if (!/^-?\d{1,19}$/.test(text)) return false;
    const value = BigInt(text);
    return value < integer && value >= -integer;
  }
  switch (base) {
    case "numeric": {
      const [, whole = "", fraction = ""] = text.match(/^-?(\d{1,100})(?:\.(\d{1,100}))?$/) ?? [];
      if (whole === "") return false;
      const [precision, scale] = numbers;
      if (precision === undefined || scale === undefined) return true;
      return fraction.length <= scale && whole.replace(/^0+/, "").length <= precision - scale;
    }
    case "real":
    case "double precision":
      return /^-?\d{1,15}(\.\d{1,15})?$/.test(text);
    case "text":
      return true;
    case "varchar":
    case "char":
      return numbers[0] === undefined || [...text].length <= numbers[0];
    case "boolean":
      return /^(t|f|true|false)$/.test(text);
    case "uuid":
      return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text);
    case "date":
      return isDate(text);
    case "timestamp":
    case "timestamptz": {
      const [, date = "", zone = ""] =
        text.match(
          /^(\S+)(?: (?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?([+-](?:0\d|1[0-4]))?)?$/,
        ) ?? [];
      return isDate(date) && (zone === "" || base === "timestamptz");
    }
    case "json":
    case "jsonb":
      try {
        JSON.parse(text);
        return true;
      } catch {
        return false;
      }
    default:
      return type.endsWith("[]") && text === "{}";
  }
}

/** どの行でも同じ値で、その型に必ず入るデフォルトか */
export function isConstant(expression: string, given: string): boolean {
  const type = canonicalType(given);
  const text = expression.trim();
  if (/^-?\d+(\.\d+)?$/.test(text))
    return /^(smallint|integer|bigint|numeric|real|double precision)\b/.test(type) && reads(text, type);
  if (/^(true|false)$/i.test(text)) return type === "boolean";
  // 逆斜線は、DB の設定によって読み方が変わる
  const [, quoted, cast] = text.match(/^'((?:[^'\\]|'')*)'(?:::([\w ]+(?:\([\d, ]+\))?(?:\[\])?))?$/) ?? [];
  if (quoted === undefined) return false;
  const value = quoted.replaceAll("''", "'");
  if (cast !== undefined) {
    // char への変換は、長さを書かないと 1 文字に切るので、bpchar のほかは同じ型だけを認める
    const other = canonicalType(cast);
    const plain = sizeOf(type).base;
    if (other !== type && other !== (plain === "char" ? "bpchar" : plain)) return false;
  }
  return reads(value, type);
}

/** どの版にもある、行を足したときに値を決めるデフォルト */
export function isKnownCall(expression: string, given: string): boolean {
  const type = canonicalType(given).replace(/\(\d\)$/, "");
  const call = expression.trim().toLowerCase();
  if (call === "now()" || call === "current_timestamp") return /^(timestamptz|timestamp|date)$/.test(type);
  if (call === "current_date") return type === "date";
  return call === "gen_random_uuid()" && type === "uuid";
}

const FIXED: ReadonlyMap<string, number> = new Map([
  ...["smallint", "integer", "bigint", "real", "double precision", "boolean", "date", "time", "timetz"].map(
    (t) => [t, 16] as const,
  ),
  ...[
    "timestamp",
    "timestamptz",
    "interval",
    "uuid",
    "macaddr",
    "macaddr8",
    "money",
    "oid",
    "inet",
    "cidr",
  ].map((t) => [t, 24] as const),
]);
const SORTED = /^(text|bytea|jsonb|varchar|numeric|bit|varbit|name|xid8|tsvector|\w+range|\w+multirange)$/;

/** 並べ替えのできる型か。インデックスとキーに使える */
export function isSorted(given: string): boolean {
  const { base } = sizeOf(referenceType(canonicalType(given)).replace(/(\[\])+$/, ""));
  return FIXED.has(base) || base === "char" || SORTED.test(base);
}

/** インデックスの 1 行に入る大きさの上限。余裕を見て、本当の上限(2704 バイト)より小さくする */
export const MAX_KEY = 2600;

/** インデックスに入れたときの、いちばん大きいバイト数。決まらなければ undefined */
export function keySize(given: string): number | undefined {
  const { base, numbers } = sizeOf(referenceType(canonicalType(given)));
  const [size] = numbers;
  const fixed = FIXED.get(base);
  if (fixed !== undefined) return fixed;
  if ((base === "varchar" || base === "char") && size !== undefined) return size * 4 + 8;
  if (base === "numeric" && size !== undefined) return size + 16;
  return undefined;
}
