// BigQuery の型。入れ子の型(STRUCT、ARRAY)も、書いた文字列のまま持つ。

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
export function typeProblem(type: string): string | undefined {
  if (type.trim() === "") return "型を入力してください";
  if (type !== type.trim()) return "型の前後に空白は使えません";
  if (!/^[\p{L}\p{M}\p{N}_ <>(),`-]+$/u.test(type) || type.includes("--")) {
    return "型に使えない文字が含まれています";
  }
  return undefined;
}

class TypeProblem extends Error {}

const TOKEN = /\s*(`[^`]+`|[\p{L}_][\p{L}\p{M}\p{N}_]*|\d+|[<>(),])/uy;

function tokenize(type: string): string[] {
  const tokens: string[] = [];
  let at = 0;
  while (at < type.length) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(type);
    if (!m) throw new TypeProblem("書き方が正しくありません");
    tokens.push(m[1] as string);
    at = TOKEN.lastIndex;
  }
  return tokens;
}

/** 型を読む。誤りがあれば、理由の文を返す */
export function parseType(type: string): ParsedType | string {
  try {
    const tokens = tokenize(type);
    const reader = new Reader(tokens);
    const parsed = reader.type();
    if (!reader.done) throw new TypeProblem("書き方が正しくありません");
    return parsed;
  } catch (e) {
    if (!(e instanceof TypeProblem)) throw e;
    return `型 ${type} は使えません。${e.message}`;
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
    if (!this.take(token)) throw new TypeProblem("書き方が正しくありません");
  }

  type(depth = 0): ParsedType {
    if (depth > MAX_DEPTH) throw new TypeProblem(`入れ子は ${MAX_DEPTH} 段までです`);
    const word = this.next();
    const base = ALIASES[word.toUpperCase()] ?? word.toUpperCase();
    if (base === "ARRAY") {
      this.expect("<");
      const element = this.type(depth);
      if (element.base === "ARRAY") throw new TypeProblem("ARRAY の中に ARRAY を直接は入れられません");
      // 要素はいつも NULL にならないので、書いてあっても意味は同じ
      if (this.take("NOT")) this.expect("NULL");
      this.expect(">");
      return { base, text: `ARRAY<${element.text}>` };
    }
    if (base === "STRUCT") return { base, text: `STRUCT<${this.fields(depth + 1).join(", ")}>` };
    if (base === "RANGE") {
      this.expect("<");
      const element = this.next().toUpperCase();
      if (!RANGES.includes(element))
        throw new TypeProblem(`RANGE に入れられるのは ${RANGES.join("、")} です`);
      this.expect(">");
      return { base, text: `RANGE<${element}>` };
    }
    if (!SIMPLE.has(base)) throw new TypeProblem("BigQuery にない型です");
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
        throw new TypeProblem("STRUCT の中は、STRUCT<a INT64, b STRING> のように名前と型を書いてください");
      }
      if (names.has(plain.toLowerCase())) throw new TypeProblem(`STRUCT の中の ${plain} が重複しています`);
      names.add(plain.toLowerCase());
      const { text, base } = this.type(depth);
      const required = this.take("NOT");
      if (required) this.expect("NULL");
      if (required && base === "ARRAY") throw new TypeProblem("ARRAY に NOT NULL は付けられません");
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
    if (values.some((v) => !Number.isInteger(v))) throw new TypeProblem("括弧の中には数値を書いてください");
    const [p = 0, s = 0] = values;
    if (base === "STRING" || base === "BYTES") {
      if (values.length > 1 || p < 1) throw new TypeProblem("長さは 1 以上の数値 1 つで書いてください");
      return `(${p})`;
    }
    if (base !== "NUMERIC" && base !== "BIGNUMERIC") throw new TypeProblem(`${base} に括弧は付けられません`);
    const [digits, scale] = base === "NUMERIC" ? [29, 9] : [38, 38];
    if (s > scale) throw new TypeProblem(`小数の桁数は ${scale} までです`);
    if (p < Math.max(1, s) || p > s + digits) {
      throw new TypeProblem(
        `全体の桁数は、小数の桁数が ${s} なら ${Math.max(1, s)} から ${s + digits} までです`,
      );
    }
    return s === 0 ? `(${p})` : `(${p}, ${s})`;
  }
}

export function typeError(type: string): string | undefined {
  const parsed = parseType(type);
  return typeof parsed === "string" ? parsed : undefined;
}

/** 書き方の違いをなくした型。読めない型は、そのまま返す */
export function canonicalType(type: string): string {
  const parsed = parseType(type);
  return typeof parsed === "string" ? type : parsed.text;
}

/** 括弧の前の名前。読めない型なら undefined */
export function baseType(type: string): string | undefined {
  const parsed = parseType(type);
  return typeof parsed === "string" ? undefined : parsed.base;
}
