// 型を変える文の書き方と、変えると失敗するか値の変わる行の見分け方。
import { canonicalType, referenceType } from "../dialects/postgresql/types.ts";
import { castKey, type Facts } from "./facts.ts";

interface Parsed {
  base: string;
  /** 長さか精度と、小数の桁 */
  numbers: number[];
  array: boolean;
}
export function parsed(type: string): Parsed {
  const canonical = canonicalType(referenceType(canonicalType(type)));
  const array = canonical.endsWith("[]");
  const [, base = canonical, inner] = canonical.replace(/(\[\])+$/, "").match(/^([^()]*)\(([^)]*)\)$/) ?? [];
  return { base: base.replace(/(\[\])+$/, ""), numbers: inner?.split(",").map(Number) ?? [], array };
}

const TEXTS = ["text", "varchar", "char", "name"];
const INTEGERS = new Map([
  ["smallint", ["-32768", "32768"]],
  ["integer", ["-2147483648", "2147483648"]],
  ["bigint", ["-9223372036854775808", "9223372036854775808"]],
]);
const FLOATS = ["real", "double precision"];
const TIMES = ["timestamp", "timestamptz", "time", "timetz", "interval"];
const ZONED = ["timestamptz", "timetz"];

export const isText = (type: string): boolean => !parsed(type).array && TEXTS.includes(parsed(type).base);

/** 変換の種類。assign は型を書くだけでよいもの、using は USING が要るもの、undefined は変換がないもの */
export function castPath(from: string, to: string, casts: Facts["casts"]): "assign" | "using" | undefined {
  const [a, b] = [parsed(from), parsed(to)];
  if (a.array !== b.array) {
    // 配列と文字は、書いた形を通して変えられる
    if (a.array && TEXTS.includes(b.base)) return "assign";
    return b.array && TEXTS.includes(a.base) ? "using" : undefined;
  }
  if (a.base === b.base) return "assign";
  const context = casts.get(castKey(a.base, b.base));
  if (context !== undefined) return context === "e" ? "using" : "assign";
  if (TEXTS.includes(b.base)) return "assign";
  return TEXTS.includes(a.base) ? "using" : undefined;
}

/** USING に書く式。char は、足された空白を除いてから変える */
export const convert = (x: string, from: string, to: string): string => {
  const { base, array } = parsed(from);
  return `${x}${base === "char" && !array ? "::text" : ""}::${to}`;
};

export interface Loss {
  /** 失敗する行か、値の変わる行の条件。true は、どの行も変わらず、失敗もしないこと */
  where: string | true;
  /** 変わる行だけを数えられないときの、数えているものと、その理由 */
  inexact?: string;
  /** エラーにならずに起きること */
  silent?: string;
}

/** 10 の n 乗。小数にもなる */
const power = (n: number): string => (n >= 0 ? `1${"0".repeat(n)}` : `0.${"0".repeat(-n - 1)}1`);

/** 型を変えたとき。given は、変える前の値の式 */
export function lossOf(given: string, from: string, to: string): Loss {
  const [a, b] = [parsed(from), parsed(to)];
  // char は、長さまで足された空白を除いて読む
  const x = !a.array && ["char", "name"].includes(a.base) ? `${given}::text` : given;
  const whole = (inexact: string, silent?: string): Loss => ({
    where: `${x} IS NOT NULL`,
    inexact,
    ...(silent === undefined ? {} : { silent }),
  });
  if (a.array || b.array) return whole("変換される値の数です。変わる値だけを数えることはできません");
  const [size, scale] = b.numbers;
  const isText = (t: Parsed) => TEXTS.includes(t.base);
  const range = INTEGERS.get(b.base);
  const isWhole = INTEGERS.has(a.base);
  const isNumber = isWhole || a.base === "numeric" || FLOATS.includes(a.base);
  const ROUND = "入りきらない小数は、エラーにならずに丸められます";

  if (isText(b) && b.base !== "name") {
    if (isText(a)) {
      const trailing = "末尾の空白は、エラーにならずに消えることがあります";
      const long = size === undefined ? [] : [`char_length(${x}) > ${size}`];
      if (b.base === "char" && a.base !== "char") long.push(`${x} <> rtrim(${x})`);
      if (long.length === 0) return { where: true };
      return { where: long.join(" OR "), ...(a.base === "char" ? {} : { silent: trailing }) };
    }
    if (isWhole || ["boolean", "uuid"].includes(a.base))
      return { where: size === undefined ? true : `char_length(${x}::text) > ${size}` };
    return whole(
      "変換される値の数です。変わる値だけを数えることはできません",
      "日時や小数の書き方は、エラーにならずに、流すときの接続の設定で変わります",
    );
  }

  if (isText(a) && !isText(b)) {
    if (range) {
      const [low, high] = range;
      return {
        where: `CASE WHEN ${x} ~ '^-?[0-9]{1,30}$' THEN ${x}::numeric < ${low} OR ${x}::numeric >= ${high} OR ${x}::numeric::text <> ${x}::text ELSE ${x} IS NOT NULL END`,
        silent: "前の 0 や空白は、エラーにならずに消えます",
      };
    }
    if (b.base === "numeric") {
      const inner = numericLoss(`${x}::numeric`, "numeric", size, scale);
      const changed = `${x} LIKE '-%' AND ${x}::numeric = 0`;
      return {
        where: `CASE WHEN ${x} = 'NaN' THEN false WHEN ${x} ~ '^-?(0|[1-9][0-9]{0,99})([.][0-9]{1,100})?$' THEN ${inner === true ? changed : `(${inner}) OR (${changed})`} ELSE ${x} IS NOT NULL END`,
        silent: `前の 0 や空白は、エラーにならずに消えます${size === undefined ? "" : `。${ROUND}`}`,
      };
    }
    if (b.base === "boolean")
      return {
        where: `${x} NOT IN ('true', 'false')`,
        silent: "t、yes、1 などは、エラーにならずに true か false になります",
      };
    if (b.base === "uuid")
      return {
        where: `${x} !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
        silent: "大文字は、エラーにならずに小文字になります",
      };
    return whole(
      "変換される値の数です。読めない値が 1 つでもあれば失敗しますが、件数では分かりません",
      "読めた値も、書き方が、エラーにならずに変わることがあります",
    );
  }

  if (isNumber) {
    if (range) {
      const [low, high] = range;
      const outside = `${x} < ${low} OR ${x} >= ${high}`;
      if (!isWhole) return { where: `${outside} OR ${x} <> round(${x})`, silent: ROUND };
      const [, limit = "0"] = INTEGERS.get(a.base) ?? [];
      return { where: BigInt(high ?? 0) >= BigInt(limit) ? true : outside };
    }
    if (b.base === "numeric") {
      const lost = numericLoss(x, a.base, size, scale);
      return {
        where: lost,
        ...(lost === true || (isWhole && (scale ?? 0) >= 0) ? {} : { silent: ROUND }),
      };
    }
    if (FLOATS.includes(b.base)) {
      const silent = "正確に表せない値は、エラーにならずに近い値になります";
      if (isWhole) {
        const exact = b.base === "real" ? 2 ** 24 : 2 ** 53;
        const small = a.base === "smallint" || (a.base === "integer" && b.base === "double precision");
        if (small) return { where: true };
        const inexact = "大きいので、正確に表せないかもしれない値がある行の数";
        return { where: `${x} NOT BETWEEN ${-exact} AND ${exact}`, inexact, silent };
      }
      if (a.base === "real") return { where: true };
      const [most, least] = b.base === "real" ? ["1e38", "1e-37"] : ["1e308", "1e-307"];
      const back = a.base === "numeric" ? `${x}::${b.base}::text::numeric` : `${x}::real::double precision`;
      return {
        where: `CASE WHEN ${x} IN ('NaN', 'Infinity', '-Infinity') THEN false WHEN abs(${x}) >= ${most} OR (${x} <> 0 AND abs(${x}) < ${least}) THEN true ELSE ${back} <> ${x} END`,
        silent,
      };
    }
  }

  const rounded = "細かい時刻は、エラーにならずに丸められます";
  if (a.base === b.base && TIMES.includes(a.base)) {
    const [had = 6] = a.numbers;
    if (size === undefined || size >= had) return { where: true };
    return { where: `${x}::${a.base}(${size}) <> ${x}`, silent: rounded };
  }
  if (a.base === "timestamp" && b.base === "date")
    return { where: `${x} <> date_trunc('day', ${x})`, silent: "時刻は、エラーにならずに消えます" };
  if (a.base === "date" && b.base === "timestamp")
    return { where: `${x} > DATE '294276-12-31' AND ${x} <> 'infinity'` };
  if ([a, b].some((t) => ZONED.includes(t.base)) && [a, b].every((t) => [...TIMES, "date"].includes(t.base)))
    return whole(
      "読み替えられる値の数です。どう変わるかは、流すときの接続の時間帯で決まります。SHOW TimeZone で確かめてください",
      "値は、エラーにならずに、流すときの接続の時間帯で読み替えられます",
    );
  if (a.base === "json" && b.base === "jsonb")
    return whole(
      "変換される値の数です。変わる値だけを数えることはできません",
      "重なったキーは最後の 1 つだけが残り、項目の順番と空白も、エラーにならずに変わります",
    );
  return whole(
    "変換される値の数です。変わる値だけを数えることはできません",
    "値の一部が、エラーにならずに失われることがあります",
  );
}

function numericLoss(x: string, from: string, size?: number, scale = 0): string | true {
  const float = FLOATS.includes(from);
  const value = float ? `${x}::numeric` : x;
  const back = float ? `${value}::${from} <> ${x}` : undefined;
  if (size === undefined) return back ?? true;
  const digits = new Map([
    ["smallint", 5],
    ["integer", 10],
    ["bigint", 19],
  ]).get(from);
  if (digits !== undefined && scale >= 0 && size - scale >= digits) return true;
  const rounded = `round(${value}, ${scale})`;
  const over = `abs(${rounded}) >= ${power(size - scale)}`;
  if (digits !== undefined) return scale >= 0 ? over : `${over} OR ${rounded} <> ${x}`;
  const lost = `${over} OR ${rounded} <> ${value}${back === undefined ? "" : ` OR ${back}`}`;
  return `${x} <> 'NaN' AND (${lost})`;
}
