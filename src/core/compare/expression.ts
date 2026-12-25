// デフォルトの式を比べる。DB は式を書き直して返すので、文字が違っても同じ意味のことがある。
// 読み切れない式や、同じと言い切れない組は「要確認」にする。誤って「同じ」とは言わないようにしている。
import { dialectOf } from "../dialects/index.ts";
import { compare, type Database } from "../model.ts";
import { scan, type Token } from "../sql/lexer.ts";
import { comparedType } from "./types.ts";

/** likely は、書き方だけの違いに見えるが、確かではないもの */
export type Verdict = "same" | "likely" | "review" | "different";

interface Node {
  kind: "number" | "string" | "boolean" | "null" | "bits" | "bytes" | "word" | "call" | "cast" | "operator";
  /** 値、名前、型、演算子 */
  value: string;
  /** 数値で、小数か指数を書いたもの。1 / 2 と 1 / 2.0 は、結果が違う */
  decimal?: boolean;
  /** 書かれたままの数値 */
  raw?: string;
  parts?: Node[];
}

/** この部品では読まない書き方 */
class Unreadable extends Error {}

const MAX_TOKENS = 2000;
const MAX_DEPTH = 100;

/** 演算子の結び付きの強さ。比較は、続けて書くと DB によって読み方が違うので、続いたら読まない */
const COMPARISON = 4;
const OPERATORS = new Map<string, number>([
  ["or", 1],
  ["and", 2],
  ...["=", "<>", "!=", "<", ">", "<=", ">=", "is", "like", "in", "between"].map(
    (o) => [o, COMPARISON] as const,
  ),
  ["||", 6],
  ["->", 6],
  ["->>", 6],
  ["+", 7],
  ["-", 7],
  ["*", 8],
  ["/", 8],
  ["%", 8],
  ["^", 9],
]);
const TIME_ZONE = 10;

const isMysql = (database: Database) => database === "mysql" || database === "mariadb";

/** 同じ働きの、別の名前の関数 */
const SAME_FUNCTIONS: Record<Database, Record<string, string>> = {
  postgresql: { current_timestamp: "now", transaction_timestamp: "now" },
  mysql: {
    current_timestamp: "now",
    localtimestamp: "now",
    localtime: "now",
    current_date: "curdate",
    current_time: "curtime",
    ucase: "upper",
    lcase: "lower",
    substr: "substring",
    ceil: "ceiling",
  },
  mariadb: {},
  sqlite: {},
  bigquery: {},
};
SAME_FUNCTIONS.mariadb = SAME_FUNCTIONS.mysql;

/** 括弧を付けずに呼べる関数 */
const BARE_CALLS =
  /^(current_(date|time|timestamp|user|role|catalog|schema)|localtime|localtimestamp|session_user|user)$/;
const UNITS = /^(microsecond|second|minute|hour|day|week|month|quarter|year)$/;
/** 型の名前の 2 語目から後ろに来る語 */
const TYPE_WORDS = /^(varying|precision|with|without|time|zone|unsigned|signed)$/;
const PLAIN_TEXT = /^(text|varchar|char|bpchar|name)$/;

class Parser {
  private at = 0;
  private depth = 0;
  private readonly tokens: Token[] = [];
  private readonly database: Database;
  private readonly schemas: readonly string[];

  constructor(sql: string, database: Database, schemas: readonly string[]) {
    this.database = database;
    this.schemas = schemas;
    for (const t of scan(sql, dialectOf({ database }).views.syntax)) {
      if (t.open || this.tokens.length > MAX_TOKENS) throw new Unreadable();
      if (t.kind !== "comment") this.tokens.push(t);
    }
  }

  whole(): Node {
    const node = this.expression();
    if (this.at < this.tokens.length) throw new Unreadable();
    return node;
  }

  private peek(ahead = 0): Token | undefined {
    return this.tokens[this.at + ahead];
  }

  private is(value: string, ahead = 0): boolean {
    const t = this.peek(ahead);
    return t !== undefined && (t.kind === "word" || t.kind === "symbol") && t.value === value;
  }

  private take(value: string): boolean {
    if (!this.is(value)) return false;
    this.at++;
    return true;
  }

  private expect(value: string): void {
    if (!this.take(value)) throw new Unreadable();
  }

  private next(): Token {
    const t = this.tokens[this.at++];
    if (!t) throw new Unreadable();
    return t;
  }

  /** 次の演算子と、語の数 */
  private operator(): [name: string, tokens: number] | undefined {
    const first = this.peek();
    if (first?.kind === "word") return OPERATORS.has(first.value) ? [first.value, 1] : undefined;
    if (first?.kind !== "symbol") return undefined;
    // 記号は 1 文字ずつに分かれているので、すき間なく続くものをつなぐ
    let text = "";
    let end = first.start;
    const parts: string[] = [];
    for (let i = 0; i < 3; i++) {
      const t = this.peek(i);
      if (t?.kind !== "symbol" || t.start !== end) break;
      text += t.value;
      end = t.start + t.text.length;
      parts.push(text);
    }
    const found = parts.findLastIndex((p) => OPERATORS.has(p));
    return found < 0 ? undefined : [parts[found] as string, found + 1];
  }

  private expression(min = 0): Node {
    if (++this.depth > MAX_DEPTH) throw new Unreadable();
    let left = this.unary();
    let compared = false;
    for (;;) {
      if (this.is("at") && this.is("time", 1) && this.is("zone", 2)) {
        if (min > TIME_ZONE) break;
        this.at += 3;
        left = call("timezone", [this.expression(TIME_ZONE + 1), left]);
        continue;
      }
      const negated = this.is("not") && /^(like|in|between)$/.test(this.peek(1)?.value ?? "");
      if (negated) this.at++;
      const found = this.operator();
      const strength = found && OPERATORS.get(found[0]);
      if (!found || strength === undefined || strength < min) {
        if (negated) this.at--;
        break;
      }
      const [name, tokens] = found;
      // || は、MySQL と MariaDB では OR の意味で、強さも違う
      if (name === "||" && isMysql(this.database)) throw new Unreadable();
      if (strength === COMPARISON) {
        if (compared) throw new Unreadable();
        compared = true;
      }
      this.at += tokens;
      left = this.combine(name, left, strength);
      if (negated) left = { kind: "operator", value: "not", parts: [left] };
    }
    this.depth--;
    return left;
  }

  private combine(name: string, left: Node, strength: number): Node {
    const operator = (value: string, parts: Node[]): Node => ({ kind: "operator", value, parts });
    if (name === "is") {
      const value = this.take("not") ? "is not" : "is";
      return operator(value, [left, this.expression(strength + 1)]);
    }
    if (name === "in") {
      this.expect("(");
      return operator("in", [left, ...this.list()]);
    }
    if (name === "between") {
      const from = this.expression(strength + 1);
      this.expect("and");
      return operator("between", [left, from, this.expression(strength + 1)]);
    }
    return operator(name === "!=" ? "<>" : name, [left, this.expression(strength + 1)]);
  }

  private unary(): Node {
    if (this.take("not")) return { kind: "operator", value: "not", parts: [this.expression(COMPARISON)] };
    const sign = this.is("-") ? "-" : this.is("+") ? "+" : undefined;
    if (sign === undefined) return this.suffix(this.primary());
    this.at++;
    if (++this.depth > MAX_DEPTH) throw new Unreadable();
    const node = this.unary();
    this.depth--;
    if (node.kind !== "number") return { kind: "operator", value: `unary ${sign}`, parts: [node] };
    if (sign === "+") return node;
    const flip = (s: string) => (s.startsWith("-") ? s.slice(1) : `-${s}`);
    return { ...node, value: node.value === "0" ? "0" : flip(node.value), raw: flip(node.raw ?? "") };
  }

  /** 後ろに付く、型の変換と配列の添え字 */
  private suffix(node: Node): Node {
    let out = node;
    for (;;) {
      if (this.is(":") && this.is(":", 1)) {
        this.at += 2;
        out = cast(out, this.type(), this.database);
      } else if (this.take("[")) {
        const index = this.expression();
        this.expect("]");
        out = { kind: "operator", value: "[]", parts: [out, index] };
      } else return out;
    }
  }

  private type(): string {
    const first = this.next();
    if (first.kind !== "word" && first.kind !== "name") throw new Unreadable();
    let text = first.text;
    while (this.take(".")) text += `.${this.next().text}`;
    const words = () => {
      while (this.peek()?.kind === "word" && TYPE_WORDS.test(this.peek()?.value ?? "")) {
        text += ` ${this.next().value}`;
      }
    };
    words();
    if (this.take("(")) {
      text += "(";
      while (!this.take(")")) text += this.next().text;
      text += ")";
      words();
    }
    while (this.is("[") && this.is("]", 1)) {
      this.at += 2;
      text += "[]";
    }
    return this.database === "postgresql" && text === '"bit"'
      ? text
      : comparedType(this.database, text, this.schemas);
  }

  /** 開き括弧の後ろの、引数の並び。閉じ括弧まで読む */
  private list(): Node[] {
    const items: Node[] = [];
    if (this.take(")")) return items;
    for (;;) {
      items.push(this.expression());
      if (this.take(")")) return items;
      if (this.take(",")) continue;
      // substring(x from 1 for 2) のような書き方
      const t = this.next();
      if (t.kind !== "word" || !/^(from|for|using|placing)$/.test(t.value)) throw new Unreadable();
      items.push(word(t.value));
    }
  }

  private primary(): Node {
    const t = this.next();
    if (t.kind === "number") {
      const hex = isMysql(this.database) ? t.text.match(/^0x([0-9a-f]+)$/i)?.[1] : undefined;
      return hex === undefined ? numberNode(t.text) : { kind: "bytes", value: hex.toLowerCase() };
    }
    if (t.kind === "string") return stringNode(t, this.database);
    if (t.kind === "symbol") {
      if (t.value !== "(") throw new Unreadable();
      const inner = this.expression();
      this.expect(")");
      return inner;
    }
    if (t.kind === "word") {
      const special = this.keyword(t.value);
      if (special) return special;
    }
    // SQLite の "a" は、カラムがなければ文字列になる
    if (t.kind === "name" && this.database === "sqlite") throw new Unreadable();
    let name = t.value;
    const quoted = t.kind === "name";
    let qualified = false;
    while (this.take(".")) {
      const part = this.next();
      // pg_catalog の関数は、名前だけで呼ぶのと同じ
      name = name === "pg_catalog" && !qualified ? part.value : `${name}.${part.value}`;
      qualified = true;
    }
    const lower = this.database === "postgresql" ? name : name.toLowerCase();
    const same = SAME_FUNCTIONS[this.database][lower] ?? lower;
    if (this.take("(")) {
      const parts = this.list();
      // 秒の小数を 0 桁にする指定は、書かないのと同じ
      const plain = same === "now" && parts.length === 1 && parts[0]?.value === "0";
      return call(same, plain ? [] : parts);
    }
    if (quoted) return word(`"${name}"`);
    return BARE_CALLS.test(lower) ? call(same, []) : word(lower);
  }

  /** 語で始まる、特別な書き方 */
  private keyword(value: string): Node | undefined {
    const next = this.peek();
    if (value === "null") return { kind: "null", value: "" };
    if (value === "true" || value === "false") {
      if (this.database === "postgresql" || this.database === "bigquery") return { kind: "boolean", value };
      return numberNode(value === "true" ? "1" : "0");
    }
    if (value === "cast" && this.take("(")) {
      const inner = this.expression();
      this.expect("as");
      const type = this.type();
      this.expect(")");
      return cast(inner, type, this.database);
    }
    if (value === "array" && this.take("[")) {
      const parts: Node[] = [];
      while (!this.take("]")) {
        if (parts.length > 0) this.expect(",");
        parts.push(this.expression());
      }
      return { kind: "operator", value: "array", parts };
    }
    if (value === "case") return this.cases();
    if (value === "extract" && this.take("(")) {
      const field = word(this.next().value);
      this.expect("from");
      const from = this.expression();
      this.expect(")");
      return call("extract", [field, from]);
    }
    if (value === "interval" && this.database !== "postgresql") {
      const amount = this.expression();
      const unit = this.next().value;
      if (!UNITS.test(unit)) throw new Unreadable();
      return call("interval", [amount, word(unit)]);
    }
    if (isMysql(this.database) && /^_[a-z0-9]+$/.test(value) && next?.kind === "string") {
      // 文字コードの指定。utf8 でなければ、同じ文字にならないことがある
      if (!/^_utf8(mb[34])?$/.test(value)) throw new Unreadable();
      return this.primary();
    }
    // date '2026-01-01' のような、型を付けた文字列
    if (this.database === "postgresql" && next?.kind === "string") {
      return cast(stringNode(this.next(), this.database), comparedType("postgresql", value), this.database);
    }
    return undefined;
  }

  private cases(): Node {
    const parts: Node[] = [];
    if (!this.is("when")) parts.push(call("of", [this.expression()]));
    while (this.take("when")) {
      const condition = this.expression();
      this.expect("then");
      parts.push(call("when", [condition, this.expression()]));
    }
    if (this.take("else")) parts.push(call("else", [this.expression()]));
    this.expect("end");
    return { kind: "operator", value: "case", parts };
  }
}

const word = (value: string): Node => ({ kind: "word", value });
const call = (value: string, parts: Node[]): Node => ({ kind: "call", value, parts });

/** 値が同じなら、同じ文字列になる。桁の多い数値でも丸めない */
function plainNumber(text: string): string {
  const m = text.match(/^(-?)0*(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!m) throw new Unreadable();
  let [whole, fraction] = [m[2] as string, m[3] ?? ""];
  const exponent = Number(m[4] ?? 0);
  if (Math.abs(exponent) > 400) throw new Unreadable();
  if (exponent > 0) {
    const digits = fraction.padEnd(exponent, "0");
    [whole, fraction] = [whole + digits.slice(0, exponent), digits.slice(exponent)];
  } else if (exponent < 0) {
    const digits = whole.padStart(-exponent, "0");
    [whole, fraction] = [digits.slice(0, exponent), digits.slice(exponent) + fraction];
  }
  whole = whole.replace(/^0+/, "") || "0";
  fraction = fraction.replace(/0+$/, "");
  const value = fraction === "" ? whole : `${whole}.${fraction}`;
  return value === "0" ? "0" : `${m[1]}${value}`;
}

const numberNode = (text: string): Node => ({
  kind: "number",
  value: plainNumber(text),
  decimal: /[.e]/i.test(text),
  raw: text,
});

function stringNode(t: Token, database: Database): Node {
  const prefix = t.text.match(/^[a-z]+(?=['"])/i)?.[0].toLowerCase() ?? "";
  if (prefix === "b" && database !== "bigquery") return { kind: "bits", value: t.value };
  if (prefix === "x") return { kind: "bytes", value: t.value.toLowerCase() };
  // BigQuery の r'…' と b'…'、3 つ続けた引用符は、値の読み方が違う
  if (database === "bigquery" && (prefix !== "" || /^(['"])\1\1/.test(t.text))) throw new Unreadable();
  if (t.text.startsWith("$")) {
    const tag = t.text.slice(0, t.text.indexOf("$", 1) + 1);
    return { kind: "string", value: t.text.slice(tag.length, -tag.length) };
  }
  const escapes = prefix === "e" || isMysql(database) || database === "bigquery";
  return { kind: "string", value: escapes ? unescaped(t.value, database) : t.value };
}

function unescaped(text: string, database: Database): string {
  const known: Record<string, string> = {
    n: "\n",
    t: "\t",
    r: "\r",
    b: "\b",
    "\\": "\\",
    "'": "'",
    '"': '"',
  };
  if (isMysql(database)) Object.assign(known, { "0": "\0", Z: "\x1a", "%": "\\%", _: "\\_" });
  return text.replace(/\\(.?)/gs, (_, char: string) => {
    const value = known[char];
    if (value !== undefined) return value;
    // MySQL は、ほかの文字の前の \ を捨てる。PostgreSQL と BigQuery には、文字の番号の指定がある
    if (isMysql(database) && char !== "") return char;
    throw new Unreadable();
  });
}

const INTEGER = /^-?\d+$/;
const fits = (value: string, bits: bigint) => {
  const n = BigInt(value);
  return n >= -(2n ** (bits - 1n)) && n < 2n ** (bits - 1n);
};

/** 数値をそのまま書いたときの、PostgreSQL での型 */
const literalType = (n: Node): string => {
  if (n.decimal || !INTEGER.test(n.value)) return "numeric";
  return fits(n.value, 32n) ? "integer" : fits(n.value, 64n) ? "bigint" : "numeric";
};

const isDouble = (n: Node): boolean =>
  (n.kind === "call" && n.value === "random" && n.parts?.length === 0) ||
  (n.kind === "cast" && n.value === "double precision") ||
  (n.kind === "operator" && /^[-+*/]$/.test(n.value) && (n.parts ?? []).some(isDouble));

/** 型の変換。PostgreSQL が、書いた値に自分で付けるものだけを外す */
function cast(inner: Node, type: string, database: Database): Node {
  const kept: Node = { kind: "cast", value: type, parts: [inner] };
  if (database !== "postgresql") return kept;
  if (inner.kind === "string") {
    if (type === '"bit"') return { kind: "bits", value: inner.value };
    // 型の決まらない文字列は text になり、その印が付く
    if (type === "text") return inner;
    if (/^(integer|bigint|numeric)$/.test(type) && /^-?\d+(\.\d+)?$/.test(inner.value)) {
      const number = numberNode(inner.value);
      if (type === "numeric") number.decimal = true;
      if (literalType(number) === type) return number;
    }
  }
  return kept;
}

/** 計算の相手が実数なら、整数にも実数への変換が付く。書いていないものと同じ形にする */
function withoutImplied(node: Node): Node {
  const parts = node.parts?.map(withoutImplied);
  if (!parts) return node;
  if (node.kind === "operator" && parts.length === 2 && parts.some(isDouble)) {
    return {
      ...node,
      parts: parts.map((p) => {
        const [inner] = p.parts ?? [];
        return p.kind === "cast" && p.value === "double precision" && inner?.kind === "number" ? inner : p;
      }),
    };
  }
  // COALESCE などの中の NULL には、ほかの引数の型が付く
  if (node.kind === "call" && node.value === "coalesce") {
    return {
      ...node,
      parts: parts.map((p) => (p.kind === "cast" && p.parts?.[0]?.kind === "null" ? p.parts[0] : p)),
    };
  }
  return { ...node, parts };
}

const print = (n: Node): string =>
  `${n.kind}${n.decimal ? "." : ""}${JSON.stringify(n.value)}${n.parts ? `(${n.parts.map(print).join()})` : ""}`;

/** 比べられる値。plain なら、値が違えば必ず違うもの */
interface Value {
  text: string;
  plain: boolean;
}

const baseOf = (type: string): string => type.replace(/[(<].*$/s, "").replace(/ unsigned$/, "");
const pad = (s: string | undefined) => (s ?? "0").padStart(2, "0");
const trimFraction = (s: string | undefined) => (s ?? "").replace(/\.?0+$/, "");

/** 日付と時刻を、決まった形にする。読めない書き方なら undefined */
function moment(base: string, text: string): string | undefined {
  const time = /^(\d\d?):(\d\d)(?::(\d\d)(\.\d+)?)?$/;
  const clock = (m: RegExpMatchArray) => `${pad(m[1])}:${m[2]}:${m[3] ?? "00"}${trimFraction(m[4])}`;
  if (base === "time") {
    const m = text.match(time);
    return m ? clock(m) : undefined;
  }
  const [day = "", rest] = text.trim().split(/[ T]/, 2);
  const d = day.match(/^(\d{4})-(\d\d?)-(\d\d?)$/);
  if (!d) return undefined;
  const date = `${d[1]}-${pad(d[2])}-${pad(d[3])}`;
  if (base === "date") return rest === undefined ? date : undefined;
  const m = (rest ?? "00:00").match(time);
  return m ? `${date} ${clock(m)}` : undefined;
}

/** 小数を、決まった桁数に四捨五入する */
function rounded(value: string, scale: number): string {
  const [whole = "0", fraction = ""] = value.replace("-", "").split(".");
  if (fraction.length <= scale) return value;
  const digits = BigInt(whole + fraction.slice(0, scale)) + (Number(fraction[scale]) >= 5 ? 1n : 0n);
  const text = String(digits).padStart(scale + 1, "0");
  const at = text.length - scale;
  return plainNumber(`${value.startsWith("-") ? "-" : ""}${text.slice(0, at)}.${text.slice(at)}`);
}

const sortedJson = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (typeof value !== "object" || value === null) return value;
  return Object.entries(value)
    .sort(([a], [b]) => compare(a, b))
    .map(([k, v]) => [k, sortedJson(v)]);
};

/** 式の全体の値を、カラムの型に入れたときの形にする */
function storedValue(node: Node, type: string, database: Database): Value {
  const base = baseOf(type);
  let n = node;
  const [inner] = n.parts ?? [];
  // カラムの型への変換は、書いても書かなくても同じ。長さを書いた変換は、値を切り詰める
  while (n.kind === "cast" && n.parts?.[0]) {
    const [value] = n.parts;
    const target = baseOf(n.value);
    const free =
      n.value === target && (target === base || (PLAIN_TEXT.test(target) && PLAIN_TEXT.test(base)));
    const exact = n.value === type && !/\(/.test(type);
    if (value.kind !== "string" || !(free || exact)) break;
    n = value;
  }
  if (n.kind === "cast" && inner?.kind === "number" && n.value === base && /^(numeric|bigint)$/.test(base))
    n = inner;

  if (database === "sqlite") return sqliteValue(n, type);
  if (n.kind === "string") return stringValue(n.value, type, base, database);
  if (n.kind === "number") return numberValue(n, type, base, database);
  if (n.kind === "bits") {
    // MySQL は、頭の 0 を省いて返す
    const text = isMysql(database) ? n.value.replace(/^0+(?=.)/, "") : n.value;
    return { text: `bits ${text}`, plain: true };
  }
  if (n.kind === "boolean") return { text: `boolean ${n.value}`, plain: true };
  return { text: print(withoutImplied(n)), plain: false };
}

const TRUE = /^(t|tr|tru|true|y|ye|yes|on|1)$/i;
const FALSE = /^(f|fa|fal|fals|false|n|no|of|off|0)$/i;
const NUMERIC = /^(smallint|integer|bigint|numeric|tinyint|mediumint|int|decimal|year|int64|bignumeric)$/i;
const INEXACT = /^(real|double precision|float|double|float64)$/i;

function stringValue(value: string, type: string, base: string, database: Database): Value {
  if (base === "boolean" && database === "postgresql" && (TRUE.test(value) || FALSE.test(value))) {
    return { text: `boolean ${TRUE.test(value)}`, plain: true };
  }
  const numeric = NUMERIC.test(base) || INEXACT.test(base) || (base === "boolean" && isMysql(database));
  if (numeric && /^-?\d+(\.\d+)?$/.test(value)) return numberValue(numberNode(value), type, base, database);
  if (/^(date|time|datetime|timestamp)$/.test(base)) {
    const text = moment(base, value);
    // BigQuery の TIMESTAMP と、MySQL の TIMESTAMP の値は、時差の設定で変わることがある
    if (text !== undefined) return { text: `moment ${text}`, plain: true };
  }
  if (base === "jsonb") {
    try {
      // 数値の書き方は残るので、値が同じでも、書き方が違えば要確認になる
      return { text: `json ${JSON.stringify(sortedJson(JSON.parse(value)))}`, plain: false };
    } catch {
      return { text: `string ${value}`, plain: false };
    }
  }
  if (base === "set") return { text: `string ${value.split(",").sort(compare).join()}`, plain: false };
  const custom = database === "postgresql" && /^[a-z_][\w$]*$/.test(type) && !BUILTIN.test(base);
  const text = PLAIN_TEXT.test(base) || /^((tiny|medium|long)text|enum|string)$/i.test(base);
  return { text: `string ${value}`, plain: text || custom };
}

/** 文字列の書き方が 1 つに決まらない、PostgreSQL の組み込みの型 */
const BUILTIN =
  /^(interval|time.*|json|jsonpath|uuid|bytea|xml|inet|cidr|macaddr8?|money|bit|varbit|oid|xid8?|point|line|lseg|box|path|polygon|circle|ts(vector|query)|.*range|real|double precision|numeric|integer|bigint|smallint|boolean|date|name)$/;

function numberValue(n: Node, type: string, base: string, database: Database): Value {
  if (isMysql(database)) {
    if (/^(var)?char$|text$/.test(base)) {
      // 文字のカラムでは、書いたとおりの文字列になる
      if (/e/i.test(n.raw ?? "")) return { text: print(n), plain: false };
      return { text: `string ${n.raw}`, plain: true };
    }
    if (base === "bit" && INTEGER.test(n.value) && !n.value.startsWith("-")) {
      return { text: `bits ${BigInt(n.value).toString(2)}`, plain: true };
    }
    if (base === "decimal") {
      const scale = Number(type.match(/,(\d+)\)/)?.[1] ?? 0);
      return { text: `number ${rounded(n.value, scale)}`, plain: true };
    }
  }
  return { text: `number ${n.value}`, plain: true };
}

/** SQLite は、書いた値の形を、カラムの型の扱いに合わせて残す */
function sqliteValue(n: Node, type: string): Value {
  const numeric = /int|real|floa|doub|dec|num|bool/i.test(type);
  if (n.kind === "number") return { text: `number ${numeric ? n.value : n.raw}`, plain: true };
  if (n.kind === "string") return { text: `string ${n.value}`, plain: true };
  return { text: print(n), plain: false };
}

/** ON UPDATE の前と後ろに分ける。引用符の中は見ない */
function splitOnUpdate(sql: string, database: Database): [string, string | undefined] {
  if (!isMysql(database)) return [sql, undefined];
  let previous: Token | undefined;
  for (const t of scan(sql, dialectOf({ database }).views.syntax)) {
    if (previous?.kind === "word" && previous.value === "on" && t.kind === "word" && t.value === "update") {
      return [sql.slice(0, previous.start), sql.slice(t.start + t.text.length)];
    }
    previous = t;
  }
  return [sql, undefined];
}

/** null は、デフォルトがないのと同じ。undefined は、読み切れない式 */
function read(
  sql: string,
  type: string,
  database: Database,
  schemas: readonly string[],
): Value | null | undefined {
  try {
    const [main, update] = splitOnUpdate(sql, database);
    const node = new Parser(main, database, schemas).whole();
    const bare = node.kind === "cast" ? node.parts?.[0] : node;
    if (bare?.kind === "null" && update === undefined) return null;
    const value = storedValue(node, type, database);
    if (update === undefined) return value;
    const after = storedValue(new Parser(update, database, schemas).whole(), type, database);
    return { text: `${value.text} on update ${after.text}`, plain: false };
  } catch (e) {
    if (e instanceof Unreadable) return undefined;
    throw e;
  }
}

/** type は、comparedType でそろえた型 */
export function compareDefaults(
  database: Database,
  type: string,
  mine: string | undefined,
  theirs: string | undefined,
  schemas: readonly string[] = ["public"],
): Verdict {
  if (mine === theirs) return "same";
  const [a, b] = [mine, theirs].map((sql) => (sql === undefined ? null : read(sql, type, database, schemas)));
  if (a === null || b === null) {
    if (a === b) return "same";
    // 片方だけにある。読み切れない式でも、NULL ではないことは分かる
    return "different";
  }
  if (a !== undefined && b !== undefined) {
    if (a.text === b.text) return "same";
    if (a.plain && b.plain) return sureDifference(type, a.text, b.text) ? "different" : "review";
  }
  return sameWords(database, mine ?? "", theirs ?? "") ? "likely" : "review";
}

/** 値の違いを、DB の丸めや、大文字と小文字の扱いでは説明できないか */
function sureDifference(type: string, a: string, b: string): boolean {
  if (/^(enum|set)\(/.test(type)) return a.trimEnd().toLowerCase() !== b.trimEnd().toLowerCase();
  const kinds = [a, b].map((s) => s.split(" ", 1)[0]);
  // 種類の違う値は、DB の中で同じ値になることがある
  if (kinds[0] !== kinds[1]) return false;
  if (kinds[0] === "number" && INEXACT.test(baseOf(type))) {
    // 実数は、DB が桁を丸めて返すことがあるので、近い値は言い切らない
    const [x, y] = [a, b].map((s) => Number(s.split(" ")[1])) as [number, number];
    return Math.abs(x - y) > Math.max(Math.abs(x), Math.abs(y)) * 1e-5;
  }
  if (kinds[0] !== "moment") return true;
  // 秒の小数は、型の桁数に丸められる
  return a.replace(/\.\d+$/, "") !== b.replace(/\.\d+$/, "");
}

const SKIPPED_WORDS = /^(inner|outer|asc)$/;

/**
 * 括弧、別名、型の変換、名前の前の修飾、大文字と小文字を外した語の並び。
 * 意味の違う文も同じになるので、「書き方だけの違いに見える」と添えるのにだけ使う。
 */
function looseWords(database: Database, sql: string): string[] {
  const tokens = [...scan(sql, dialectOf({ database }).views.syntax)].filter((t) => t.kind !== "comment");
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as Token;
    const next = tokens[i + 1];
    if (t.kind === "symbol" && /^[();]$/.test(t.value)) continue;
    if (t.value === ":" && next?.value === ":") {
      i += 2;
      while (TYPE_WORDS.test(tokens[i + 1]?.value ?? "")) i++;
      if (tokens[i + 1]?.value === "[" && tokens[i + 2]?.value === "]") i += 2;
    } else if (t.kind !== "symbol" && next?.text === ".") i++;
    else if (t.kind === "word" && t.value === "as") {
      if (next && next.value !== "(") i++;
    } else if (t.kind !== "word" || !SKIPPED_WORDS.test(t.value)) {
      out.push(t.kind === "string" ? `'${t.value}'` : t.value.toLowerCase());
    }
  }
  return out;
}

/** 書き方だけの違いに見えるか。確かではない */
export const sameWords = (database: Database, a: string, b: string): boolean =>
  looseWords(database, a).join("\n") === looseWords(database, b).join("\n");
