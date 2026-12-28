// BigQuery の型。入れ子の型(STRUCT、ARRAY)も、書いた文字列のまま持つ。

import { type Message, message } from "../../../i18n/message.ts";

/** 別名と、本来の名前 */
const ALIASES: Record<string, string | undefined> = {
  BOOLEAN: "BOOL",
  INT: "INT64",
  SMALLINT: "INT64",
  INTEGER: "INT64",
  BIGINT: "INT64",
  TINYINT: "INT64",
  BYTEINT: "INT64",
  DECIMAL: "NUMERIC",
  BIGDECIMAL: "BIGNUMERIC",
};

const SIMPLE = new Set(
  "BIGNUMERIC BOOL BYTES DATE DATETIME FLOAT64 GEOGRAPHY INT64 INTERVAL JSON NUMERIC STRING TIME TIMESTAMP".split(
    " ",
  ),
);
const RANGES = ["DATE", "DATETIME", "TIMESTAMP"];

/** 主キーと外部キーに使える型 */
const KEYS = "BIGNUMERIC BOOL BYTES DATE DATETIME INT64 NUMERIC STRING TIMESTAMP".split(" ");
export const canBeKey = (base: string): boolean => KEYS.includes(base);
/** クラスタリングに使える型 */
const CLUSTERS = "BIGNUMERIC BOOL DATE DATETIME GEOGRAPHY INT64 NUMERIC RANGE STRING TIMESTAMP".split(" ");
export const canCluster = (base: string): boolean => CLUSTERS.includes(base);

export interface ParsedType {
  /** 書き方をそろえた型 */
  text: string;
  /** 括弧の前の名前。ARRAY<…> なら ARRAY */
  base: string;
}

/** 型の書き方として受け付けられないときに理由を返す */
export function typeProblem(type: string): Message | undefined {
  if (type.trim() === "") return message("type.empty");
  if (type !== type.trim()) return message("type.spaces");
  if (!/^[\p{L}\p{M}\p{N}_ <>(),`-]+$/u.test(type) || type.includes("--")) {
    return message("type.characters");
  }
  return undefined;
}

class TypeProblem extends Error {
  readonly reason: Message;
  constructor(reason: Message) {
    super(reason.key);
    this.reason = reason;
  }
}

const TOKEN = /\s*(`[^`]+`|[\p{L}_][\p{L}\p{M}\p{N}_]*|\d+|[<>(),])/uy;

function tokenize(type: string): string[] {
  const tokens: string[] = [];
  let at = 0;
  while (at < type.length) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(type);
    if (!m) throw new TypeProblem(message("type.syntax"));
    tokens.push(m[1] as string);
    at = TOKEN.lastIndex;
  }
  return tokens;
}

/** 型を読む。誤りがあれば、理由の文を返す */
export function parseType(type: string): ParsedType | Message {
  try {
    const tokens = tokenize(type);
    const reader = new Reader(tokens);
    const parsed = reader.type();
    if (!reader.done) throw new TypeProblem(message("type.syntax"));
    return parsed;
  } catch (e) {
    if (!(e instanceof TypeProblem)) throw e;
    return message("type.unusable", { type, reason: e.reason });
  }
}

/** 入れ子の深さの上限。BigQuery の決まり */
const MAX_DEPTH = 15;

class Reader {
  private at = 0;
  private readonly tokens: readonly string[];
  constructor(tokens: readonly string[]) {
    this.tokens = tokens;
  }

  get done(): boolean {
    return this.at === this.tokens.length;
  }

  private next(): string {
    return this.tokens[this.at++] ?? "";
  }

  private take(token: string): boolean {
    if (this.tokens[this.at]?.toUpperCase() !== token) return false;
    this.at++;
    return true;
  }

  private expect(token: string): void {
    if (!this.take(token)) throw new TypeProblem(message("type.syntax"));
  }

  type(depth = 0): ParsedType {
    if (depth > MAX_DEPTH) throw new TypeProblem(message("type.depth", { max: MAX_DEPTH }));
    const word = this.next();
    const base = ALIASES[word.toUpperCase()] ?? word.toUpperCase();
    if (base === "ARRAY") {
      this.expect("<");
      const element = this.type(depth);
      if (element.base === "ARRAY") throw new TypeProblem(message("type.arrayOfArray"));
      // 要素はいつも NULL にならないので、書いてあっても意味は同じ
      if (this.take("NOT")) this.expect("NULL");
      this.expect(">");
      return { base, text: `ARRAY<${element.text}>` };
    }
    if (base === "STRUCT") return { base, text: `STRUCT<${this.fields(depth + 1).join(", ")}>` };
    if (base === "RANGE") {
      this.expect("<");
      const element = this.next().toUpperCase();
      if (!RANGES.includes(element)) throw new TypeProblem(message("type.rangeOf", { types: RANGES }));
      this.expect(">");
      return { base, text: `RANGE<${element}>` };
    }
    if (!SIMPLE.has(base)) throw new TypeProblem(message("type.notBigquery"));
    return { base, text: base + this.parameters(base) };
  }

  private fields(depth: number): string[] {
    this.expect("<");
    const fields: string[] = [];
    const names = new Set<string>();
    do {
      const name = this.next();
      const plain = name.replaceAll("`", "");
      if (
        !/^[\p{L}\p{M}\p{N}\p{Pc} -]+$/u.test(plain) ||
        [",", ">", "<"].includes(this.tokens[this.at] ?? ",")
      ) {
        throw new TypeProblem(message("type.structField"));
      }
      if (names.has(plain.toLowerCase()))
        throw new TypeProblem(message("type.structDuplicate", { field: plain }));
      names.add(plain.toLowerCase());
      const { text, base } = this.type(depth);
      const required = this.take("NOT");
      if (required) this.expect("NULL");
      if (required && base === "ARRAY") throw new TypeProblem(message("type.arrayNotNull"));
      fields.push(`${name} ${text}${required ? " NOT NULL" : ""}`);
    } while (this.take(","));
    this.expect(">");
    return fields;
  }

  /** 長さと桁数 */
  private parameters(base: string): string {
    if (!this.take("(")) return "";
    const values = [Number(this.next())];
    if (this.take(",")) values.push(Number(this.next()));
    this.expect(")");
    if (values.some((v) => !Number.isInteger(v))) throw new TypeProblem(message("type.numbersOnly"));
    const [p = 0, s = 0] = values;
    if (base === "STRING" || base === "BYTES") {
      if (values.length > 1 || p < 1) throw new TypeProblem(message("type.oneLength"));
      return `(${p})`;
    }
    if (base !== "NUMERIC" && base !== "BIGNUMERIC")
      throw new TypeProblem(message("type.noParentheses", { type: base }));
    const [digits, scale] = base === "NUMERIC" ? [29, 9] : [38, 38];
    if (s > scale) throw new TypeProblem(message("type.scaleMax", { max: scale }));
    if (p < Math.max(1, s) || p > s + digits) {
      throw new TypeProblem(message("type.precision", { scale: s, min: Math.max(1, s), max: s + digits }));
    }
    return s === 0 ? `(${p})` : `(${p}, ${s})`;
  }
}

export function typeError(type: string): Message | undefined {
  const parsed = parseType(type);
  return "key" in parsed ? parsed : undefined;
}

/** 書き方の違いをなくした型。読めない型は、そのまま返す */
export function canonicalType(type: string): string {
  const parsed = parseType(type);
  return "key" in parsed ? type : parsed.text;
}

/** 括弧の前の名前。読めない型なら undefined */
export function baseType(type: string): string | undefined {
  const parsed = parseType(type);
  return "key" in parsed ? undefined : parsed.base;
}
