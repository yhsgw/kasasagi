// ビューの SELECT 文から、元になるテーブル、別名、出力するカラムを読み取る。
// 式の意味は調べない。SQL の誤りは DB が判断するので、ここでは、読めたところまでを返す。

import { type Message, message } from "../../i18n/message.ts";
import type { Problem } from "../issue.ts";
import { type Syntax, scan, type Token } from "./lexer.ts";

export interface QuerySyntax extends Syntax {
  /** 引用符のない名前を、小文字にそろえる DB か */
  folds?: boolean;
  /** `a.b.c` のように、1 つの引用符の中に点で区切った名前を書けるか */
  dotted?: boolean;
  /** RECURSIVE を書かなくても、WITH の名前が自分自身と後ろのものを指すか */
  recursiveWith?: boolean;
  /** FROM で始まる文を書けるか */
  fromFirst?: boolean;
  /** 1 行にそれだけがあると、DB のコマンドが文の終わりとみなすもの */
  terminators?: RegExp;
  /** コメントの形をしていても実行されるもの */
  executable?: RegExp;
}

export interface Name {
  text: string;
  quoted: boolean;
}

/** FROM や JOIN の後ろに書いた、テーブルかビュー */
export interface Source {
  /** 点で区切った名前。最後がテーブルの名前 */
  path: Name[];
}

/** 別名.カラム と書いたところ */
export interface Reference {
  qualifier: string;
  column: string;
  /** 別名が指すもの。副問い合わせで同じ別名を使い回していると、複数になる */
  sources: Source[];
}

/** 出力するカラム */
export interface Output {
  /** 分からなければ undefined */
  name?: string;
  /** * か t.* */
  star?: true;
  /** テーブルのカラムをそのまま出しているとき、または * のとき */
  from?: { column: string | undefined; sources: (Source | undefined)[] };
}

export interface Query {
  /** DDL に書けない理由。あれば、ほかの項目は空になる */
  problem?: Problem;
  sources: Source[];
  references: Reference[];
  /** 出力するカラム。数えられなければ undefined */
  outputs?: Output[];
  /** 出てくる名前(小文字) */
  words: ReadonlySet<string>;
  /** コメントを除いた語 */
  tokens: Token[];
  /** 対になる括弧の位置 */
  close: Int32Array;
  /** 行のコメントで終わるか */
  endsInComment: boolean;
}

const problem = (code: string, text: Message, ...values: string[]): Problem => ({
  id: [code, ...values],
  text,
});

const MAX_LENGTH = 1_000_000;
const MAX_DEPTH = 200;
const MAX_SAME_ALIAS = 20;

// biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を断るため
const CONTROL = /[\x00-\x08\x0e-\x1f\x7f]/;

const set = (words: string): ReadonlySet<string> => new Set(words.split(" "));

/** FROM の並びが終わる語 */
const END = set("where group having order limit offset fetch window union intersect except qualify into");
/** テーブルの後ろに来ても、別名ではない語 */
const NOT_ALIAS: ReadonlySet<string> = new Set([
  ...END,
  ...set(
    "on using join inner left right full cross natural straight_join lateral tablesample use force ignore set " +
      "select returning with pivot unpivot outer partition not indexed for anti semi asof",
  ),
]);
/** 引数の区切りに FROM を使う関数 */
const FROM_INSIDE = set("extract substring substr trim overlay position");
const QUERY_START = set("select with values table from");
const CHANGES = set("insert update delete merge");
const SELECT_MODIFIERS = set(
  "all distinct distinctrow high_priority straight_join sql_small_result sql_big_result sql_buffer_result " +
    "sql_no_cache sql_calc_found_rows",
);
/** 出力の並びの終わり */
const LIST_END: ReadonlySet<string> = new Set([...END, "from", "for"]);
/** 式の終わりに来ても、別名ではない語 */
const EXPRESSION_END = set("end null true false");

/** SELECT ごとの、別名と WITH の名前の範囲 */
interface Level {
  parent: Level | undefined;
  withNames: Set<string>;
  /** 別名(小文字) → 指すもの。副問い合わせや関数は undefined */
  tables: Map<string, (Source | undefined)[]>;
}

const newLevel = (parent?: Level): Level => ({ parent, withNames: new Set(), tables: new Map() });

export function readQuery(sql: string, syntax: QuerySyntax): Query {
  const found: Query = {
    sources: [],
    references: [],
    words: new Set(),
    tokens: [],
    close: new Int32Array(),
    endsInComment: false,
  };
  const refuse = (problem: Problem): Query => ({ ...found, problem });
  if (sql.length > MAX_LENGTH)
    return refuse(problem("tooLong", message("query.tooLong", { max: MAX_LENGTH.toLocaleString("en") })));
  const lines = readTokens(sql, syntax, message("query.oneQuery"));
  if ("id" in lines) return refuse(lines);
  const { tokens, last } = lines;
  const [first] = tokens;
  if (!first) return refuse(problem("noQuery", message("query.none")));
  const starts = first.text === "(" || (first.kind === "word" && QUERY_START.has(first.value));
  if (!starts || (first.value === "from" && !syntax.fromFirst))
    return refuse(problem("notQuery", message("query.start")));
  const close = matchParentheses(tokens);
  if ("id" in close) return refuse(close);
  const changes = tokens.some(
    (t, i) =>
      t.text === "(" &&
      /^(as|materialized)$/.test(wordAt(tokens, i - 1) ?? "") &&
      CHANGES.has(wordAt(tokens, i + 1) ?? ""),
  );
  if (changes) return refuse(problem("changesData", message("query.changesData")));
  return {
    ...new Reader(tokens, close, syntax).read(),
    tokens,
    close,
    endsInComment: last?.kind === "comment" && !last.text.startsWith("/*"),
  };
}

/**
 * DDL にそのまま書く SQL を、語に分ける。別の文や命令として働くことのあるものを含めば、理由を返す。
 * 信頼できないモデルのファイルから作った DDL を、psql などで流しても、書いた文のほかは動かないようにする。
 */
function readTokens(
  sql: string,
  syntax: QuerySyntax,
  only: Message,
): { tokens: Token[]; last: Token | undefined } | Problem {
  if (CONTROL.test(sql)) return problem("control", message("query.control"));
  const tokens: Token[] = [];
  let last: Token | undefined;
  for (const t of scan(sql, syntax)) {
    last = t;
    if (t.open)
      return t.kind === "comment"
        ? problem("openComment", message("query.openComment"))
        : problem("openQuote", message("query.openQuote"));
    if (t.kind === "comment") {
      if (syntax.executable?.test(t.text))
        return problem("executableComment", message("query.executableComment"));
      continue;
    }
    if (t.kind === "symbol") {
      if (t.text === ";") return problem("semicolon", message("query.semicolon", { only }));
      // psql と mysql のコマンドは、文の途中の \! などを、別の命令として実行する
      if (t.text === "\\") return problem("backslash", message("query.backslash"));
    }
    if ((t.newline || tokens.length === 0) && syntax.terminators?.test(t.text) && isAlone(sql, t))
      return problem("terminator", message("query.terminator", { word: t.text }), t.text);
    tokens.push(t);
  }
  return { tokens, last };
}

/** カラムのデフォルトの式を、DDL に書けない理由。式の文法は調べない */
export function expressionProblem(text: string, syntax: QuerySyntax): Problem | undefined {
  const read = readTokens(text, syntax, message("query.oneExpression"));
  if ("id" in read) return read;
  if (read.tokens.length === 0) return problem("noExpression", message("query.noExpression"));
  // 後ろに続く NOT NULL や , が、コメントに入ってしまう
  if (read.last?.kind === "comment" && !read.last.text.startsWith("/*"))
    return problem("endsInComment", message("query.endsInComment"));
  const close = matchParentheses(read.tokens);
  return "id" in close ? close : undefined;
}

/** その行に、ほかの文字がないか */
function isAlone(sql: string, t: Token): boolean {
  const end = sql.indexOf("\n", t.start);
  const line = sql.slice(sql.lastIndexOf("\n", t.start - 1) + 1, end < 0 ? undefined : end);
  return line.trim() === t.text;
}

const isSymbol = (t: Token | undefined, text: string): boolean => t?.kind === "symbol" && t.text === text;
const wordAt = (tokens: readonly Token[], at: number): string | undefined => {
  const t = tokens[at];
  return t?.kind === "word" && !isSymbol(tokens[at - 1], ".") ? t.value : undefined;
};
const isIdentifier = (t: Token | undefined): t is Token => t?.kind === "word" || t?.kind === "name";

/** 開く括弧の位置 → 閉じる括弧の位置。合わなければ理由 */
function matchParentheses(tokens: readonly Token[]): Int32Array | Problem {
  const close = new Int32Array(tokens.length);
  const opened: number[] = [];
  for (const [i, t] of tokens.entries()) {
    if (isSymbol(t, "(")) {
      opened.push(i);
      if (opened.length > MAX_DEPTH) return problem("deepParentheses", message("query.deepParentheses"));
    } else if (isSymbol(t, ")")) {
      const start = opened.pop();
      if (start === undefined) return problem("parentheses", message("query.parentheses"));
      close[start] = i;
    }
  }
  return opened.length > 0 ? problem("parentheses", message("query.parentheses")) : close;
}

class Reader {
  private readonly sources: Source[] = [];
  private readonly references: { level: Level; qualifier: string; column: string }[] = [];
  /** SELECT の語の位置 → その範囲 */
  private readonly selects = new Map<number, Level>();
  private readonly tokens: readonly Token[];
  private readonly close: Int32Array;
  private readonly syntax: QuerySyntax;

  constructor(tokens: readonly Token[], close: Int32Array, syntax: QuerySyntax) {
    this.tokens = tokens;
    this.close = close;
    this.syntax = syntax;
  }

  read(): Pick<Query, "sources" | "references" | "outputs" | "words"> {
    this.walk(0, this.tokens.length, newLevel(), false);
    const outputs = this.outputs();
    return {
      sources: this.sources,
      references: this.references.flatMap(({ level, qualifier, column }) => {
        const sources = lookUp(level, qualifier);
        // 副問い合わせや関数の別名は、カラムが分からない
        if (!sources || sources.includes(undefined)) return [];
        return [{ qualifier, column, sources: sources as Source[] }];
      }),
      ...(outputs ? { outputs } : {}),
      words: new Set(this.tokens.filter(isIdentifier).map((t) => t.value.toLowerCase())),
    };
  }

  private word(at: number): string | undefined {
    return wordAt(this.tokens, at);
  }

  private is(at: number, symbol: string): boolean {
    return isSymbol(this.tokens[at], symbol);
  }

  /**
   * from から to までを読む。expecting は、テーブルの並びの途中(JOIN を囲む括弧の中)から始めるとき。
   * inside は、FROM が引数の区切りになる関数の中。
   */
  private walk(from: number, to: number, level: Level, expecting: boolean, inside = false): void {
    let inFrom = expecting;
    let expect = expecting;
    let i = from;
    while (i < to) {
      const t = this.tokens[i] as Token;
      const w = this.word(i);
      if (this.is(i, "(")) {
        const end = this.close[i] as number;
        if (expect) {
          expect = false;
          i = this.group(i, end, level);
        } else {
          const special = FROM_INSIDE.has(this.word(i - 1) ?? "");
          this.walk(i + 1, end, newLevel(level), false, special);
          i = end + 1;
        }
        continue;
      }
      if (this.is(i, ",")) {
        expect = inFrom;
        i++;
        continue;
      }
      if (w === "with" && this.word(i + 1) === "offset") {
        // UNNEST(…) WITH OFFSET。まだテーブルの並びの途中
        i += 2;
        continue;
      }
      if (w === "with") {
        const next = this.withList(i, level);
        if (next !== undefined) {
          i = next;
          continue;
        }
      }
      if (w === "select") {
        inFrom = expect = false;
        this.selects.set(i, level);
      } else if (w === "from" && !inside && !this.isDistinctFrom(i)) inFrom = expect = true;
      else if (w === "join" && this.word(i - 1) !== "for") inFrom = expect = true;
      else if (w === "straight_join" && inFrom) expect = true;
      else if (w === "table" && this.startsQuery(i, from) && isIdentifier(this.tokens[i + 1])) {
        const { path, next } = this.chain(i + 1);
        this.addSource(path, level);
        i = next;
        continue;
      } else if (w !== undefined && inFrom && this.endsFrom(w, i)) inFrom = expect = false;
      else if (w === "on" || w === "using") expect = false;
      else if (expect && isIdentifier(t)) {
        if (w === "lateral" || w === "only" || w === "outer") i++;
        else {
          expect = false;
          i = this.table(i, level);
        }
        continue;
      } else if (isIdentifier(t) && !this.is(i - 1, ".")) {
        const { path, next } = this.chain(i);
        const [qualifier, column] = path;
        if (path.length === 2 && qualifier && column && !this.is(next, "(") && !this.is(next, ".")) {
          this.references.push({ level, qualifier: qualifier.text, column: column.text });
        }
        i = next;
        continue;
      }
      i++;
    }
  }

  /** a IS DISTINCT FROM b の FROM か */
  private isDistinctFrom(at: number): boolean {
    return this.word(at - 1) === "distinct" && /^(is|not)$/.test(this.word(at - 2) ?? "");
  }

  private startsQuery(at: number, from: number): boolean {
    return at === from || /^(union|all|distinct|intersect|except)$/.test(this.word(at - 1) ?? "");
  }

  /** 集計関数の後ろの WITHIN GROUP (ORDER BY …) か */
  private isWithinGroup(at: number): boolean {
    return this.word(at) === "group" && this.word(at - 1) === "within";
  }

  private endsFrom(word: string, at: number): boolean {
    if (word !== "for") return END.has(word) && !this.isWithinGroup(at);
    // FOR SYSTEM_TIME AS OF や、USE INDEX FOR JOIN では、まだ終わらない
    return !/^(system_time|system|join|order|group)$/.test(this.word(at + 1) ?? "");
  }

  /** テーブルの並びの中の括弧。副問い合わせか、JOIN を囲むもの */
  private group(at: number, end: number, level: Level): number {
    let first = at + 1;
    while (this.is(first, "(")) first++;
    const isQuery = QUERY_START.has(this.word(first) ?? "");
    this.walk(at + 1, end, isQuery ? newLevel(level) : level, !isQuery);
    return this.alias(end + 1, level, undefined);
  }

  /** テーブル、WITH の名前、関数のどれかを 1 つ読む */
  private table(at: number, level: Level): number {
    if (this.word(at) === "rows" && this.word(at + 1) === "from" && this.is(at + 2, "(")) {
      const end = this.close[at + 2] as number;
      this.walk(at + 3, end, newLevel(level), false);
      return this.alias(end + 1, level, undefined);
    }
    const { path, next } = this.chain(at, true);
    if (this.is(next, "(")) {
      const end = this.close[next] as number;
      this.walk(next + 1, end, newLevel(level), false);
      const ordinality = this.word(end + 1) === "with" && this.word(end + 2) === "ordinality";
      return this.alias(ordinality ? end + 3 : end + 1, level, undefined);
    }
    const [head] = path as [Name];
    const isWith = path.length === 1 && isWithName(level, head.text);
    // BigQuery では、前のテーブルの配列のカラムを、テーブルのように書ける
    const isArray = this.syntax.dotted && path.length > 1 && lookUp(level, head.text) !== undefined;
    const source = isWith || isArray ? undefined : this.addSource(path);
    return this.alias(next, level, source, path.at(-1)?.text);
  }

  private addSource(path: Name[], level?: Level): Source {
    const source: Source = { path };
    this.sources.push(source);
    if (level) register(level, path.at(-1)?.text ?? "", source);
    return source;
  }

  /** 別名を読んで登録する。別名がなければ、テーブルの名前がそのまま使える */
  private alias(at: number, level: Level, source: Source | undefined, fallback?: string): number {
    const explicit = this.word(at) === "as";
    const i = explicit ? at + 1 : at;
    const t = this.tokens[i];
    const named = isIdentifier(t) && (explicit || t.kind === "name" || !NOT_ALIAS.has(t.value));
    if (!named) {
      if (fallback !== undefined) register(level, fallback, source);
      return at;
    }
    // c (a, b) のように、カラムの名前も変えているときは、カラムが分からない
    register(level, nameOf(t), this.is(i + 1, "(") ? undefined : source);
    return i + 1;
  }

  /** 点でつないだ名前 */
  private chain(at: number, table = false): { path: Name[]; next: number } {
    const path: Name[] = [];
    let i = at;
    for (;;) {
      const t = this.tokens[i] as Token;
      if (t.kind === "name" && this.syntax.dotted) {
        path.push(...t.value.split(".").map((text) => ({ text, quoted: true })));
      } else path.push({ text: nameOf(t), quoted: t.kind === "name" });
      i++;
      // BigQuery のプロジェクト名は、引用符なしでも - を含められる
      while (table && this.syntax.dotted && this.touches(i, "-") && isIdentifier(this.tokens[i + 1])) {
        (path.at(-1) as Name).text += `-${this.tokens[i + 1]?.text}`;
        i += 2;
      }
      if (!this.is(i, ".") || !isIdentifier(this.tokens[i + 1])) return { path, next: i };
      i++;
    }
  }

  private touches(at: number, symbol: string): boolean {
    const [a, b, c] = [this.tokens[at - 1], this.tokens[at], this.tokens[at + 1]];
    return isSymbol(b, symbol) && a && b && c
      ? a.start + a.text.length === b.start && c.start === b.start + 1
      : false;
  }

  /** WITH で名前を付けた問い合わせの並び。WITH TIES や WITH TIME ZONE なら undefined */
  private withItems(at: number): { items: { name: string; body: number }[]; next: number } | undefined {
    const recursive = this.word(at + 1) === "recursive";
    const items: { name: string; body: number }[] = [];
    let i = recursive ? at + 2 : at + 1;
    for (;;) {
      const t = this.tokens[i];
      if (!isIdentifier(t)) return undefined;
      let k = i + 1;
      if (this.is(k, "(")) k = (this.close[k] as number) + 1;
      if (this.word(k++) !== "as") return undefined;
      if (this.word(k) === "not") k++;
      if (this.word(k) === "materialized") k++;
      if (!this.is(k, "(")) return undefined;
      items.push({ name: nameOf(t).toLowerCase(), body: k });
      i = (this.close[k] as number) + 1;
      if (!this.is(i, ",")) return { items, next: i };
      i++;
    }
  }

  /** WITH の並びの中を読み、その後ろの位置を返す */
  private withList(at: number, level: Level): number | undefined {
    const found = this.withItems(at);
    if (!found) return undefined;
    const { items, next } = found;
    // 再帰でなければ、同じ名前でも、まだ定義の終わっていないものは本物のテーブルを指す
    const early = this.word(at + 1) === "recursive" || this.syntax.recursiveWith;
    if (early) for (const { name } of items) level.withNames.add(name);
    for (const { name, body } of items) {
      this.walk(body + 1, this.close[body] as number, newLevel(level), false);
      level.withNames.add(name);
    }
    return next;
  }

  // ---- 出力するカラム ----

  /** いちばん外の、最初の SELECT の出力。ほかの形の文なら undefined */
  private outputs(): Output[] | undefined {
    let from = 0;
    let to = this.tokens.length;
    if (this.word(0) === "with") from = this.withItems(0)?.next ?? 0;
    while (this.is(from, "(") && this.close[from] === to - 1) {
      from++;
      to--;
    }
    if (this.word(from) !== "select") return undefined;
    const level = this.selects.get(from);
    if (!level) return undefined;
    let i = from + 1;
    while (SELECT_MODIFIERS.has(this.word(i) ?? "")) i++;
    if (this.word(i) === "on" && this.is(i + 1, "(")) i = (this.close[i + 1] as number) + 1;
    if (this.word(i) === "as") return undefined;

    const all = [...level.tables.values()].flat();
    const outputs: Output[] = [];
    let start = i;
    const finish = (end: number) => {
      if (end > start) outputs.push(this.output(start, end, level, all));
      start = end + 1;
    };
    let brackets = 0;
    for (; i < to; i++) {
      if (this.is(i, "(")) i = this.close[i] as number;
      else if (this.is(i, "[")) brackets++;
      else if (this.is(i, "]")) brackets--;
      else if (this.syntax.dotted && this.is(i, "<") && /^(struct|array)$/.test(this.word(i - 1) ?? "")) {
        i = this.typeEnd(i, to);
      } else if (brackets === 0 && this.endsList(i)) break;
      else if (brackets === 0 && this.is(i, ",")) finish(i);
    }
    finish(i);
    return outputs;
  }

  private endsList(at: number): boolean {
    return LIST_END.has(this.word(at) ?? "") && !this.isDistinctFrom(at) && !this.isWithinGroup(at);
  }

  /** STRUCT<…> の終わり。閉じていなければ、読み終わったことにする */
  private typeEnd(at: number, to: number): number {
    let depth = 0;
    for (let i = at; i < to; i++) {
      if (this.is(i, "<")) depth++;
      if (this.is(i, ">") && --depth === 0) return i;
    }
    return to;
  }

  private output(from: number, to: number, level: Level, all: (Source | undefined)[]): Output {
    const lastAt = to - 1;
    const last = this.tokens[lastAt] as Token;
    if (this.is(from, "*")) {
      return { star: true, ...(to - from === 1 ? { from: { column: undefined, sources: all } } : {}) };
    }
    if (isIdentifier(this.tokens[from])) {
      const { path, next } = this.chain(from);
      if (this.is(next, ".") && this.is(next + 1, "*")) {
        const sources = path.length === 1 ? lookUp(level, path[0]?.text ?? "") : undefined;
        return {
          star: true,
          ...(sources && next + 2 === to ? { from: { column: undefined, sources } } : {}),
        };
      }
      // カラムだけか、カラムと別名だけのもの
      const alias = this.word(next) === "as" ? next + 1 : next;
      const named = alias === lastAt && isIdentifier(last) && !this.isKeyword(lastAt);
      if (path.length <= 2 && (next === to || named)) {
        const column = path.at(-1)?.text as string;
        const isColumn = this.tokens[from]?.kind === "name" || !this.isKeyword(from);
        const sources = path.length === 2 ? lookUp(level, path[0]?.text ?? "") : all;
        return {
          name: next === to ? this.outputName(last) : this.outputName(this.tokens[alias] as Token),
          ...(isColumn && sources ? { from: { column, sources } } : {}),
        };
      }
    }
    const before = this.word(lastAt - 1);
    if (before === "as" && (last.kind === "string" || isIdentifier(last)))
      return { name: this.outputName(last) };
    // sum(total) total のような、AS のない別名
    if (this.is(lastAt - 1, ")") && isIdentifier(last) && !this.isKeyword(lastAt)) {
      const interval = this.tokens.slice(from, to).some((t) => t.kind === "word" && t.value === "interval");
      if (!interval) return { name: this.outputName(last) };
    }
    return {};
  }

  private isKeyword(at: number): boolean {
    return EXPRESSION_END.has(this.word(at) ?? "");
  }

  private outputName(t: Token): string {
    return t.kind === "word" && this.syntax.folds ? t.value : nameOf(t);
  }
}

/** 名前としての値。引用符のない語も、書かれた大文字と小文字を保つ */
const nameOf = (t: Token): string => (t.kind === "word" ? t.text : t.value);

function register(level: Level, name: string, source: Source | undefined): void {
  const key = name.toLowerCase();
  const known = level.tables.get(key);
  if (!known) level.tables.set(key, [source]);
  // 同じ別名が多すぎるときは、分からないものとする
  else if (known.length < MAX_SAME_ALIAS) known.push(source);
  else level.tables.set(key, [undefined]);
}

function lookUp(level: Level, name: string): (Source | undefined)[] | undefined {
  const key = name.toLowerCase();
  for (let at: Level | undefined = level; at; at = at.parent) {
    const found = at.tables.get(key);
    if (found) return found;
  }
  return undefined;
}

function isWithName(level: Level, name: string): boolean {
  const key = name.toLowerCase();
  for (let at: Level | undefined = level; at; at = at.parent) if (at.withNames.has(key)) return true;
  return false;
}
