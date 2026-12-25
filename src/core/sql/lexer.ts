// SQL を語に分ける。引用符とコメントの書き方は DB によって違うので、決まりを受け取って働く。
// 信頼できない SQL も読むので、長い入力や閉じない引用符でも、長さに比例する時間で終わるようにする。

export interface Token {
  kind: "word" | "name" | "string" | "number" | "symbol" | "comment";
  /** SQL に書かれたままの文字列 */
  text: string;
  /** 引用符を外した値。word は小文字にしたもの */
  value: string;
  start: number;
  /** 直前のトークンとの間に改行がある */
  newline: boolean;
  /** 引用符かコメントが閉じていない */
  open?: true;
}

export interface Syntax {
  /** 名前を囲む引用符 */
  names: string;
  /** 文字列を囲む引用符 */
  strings: string;
  /** 文字列の中の \ が、次の文字を打ち消すか。prefixed は、E'…' の中だけ */
  backslash?: "always" | "prefixed";
  /** 文字列のすぐ前に付けて、種類を表す語 */
  prefixes?: RegExp;
  /** 名前を囲む引用符の中でも、\ が次の文字を打ち消すか */
  escapedNames?: boolean;
  /** 引用符を 3 つ続けた文字列 */
  tripled?: boolean;
  /** $$ … $$ で囲んだ文字列 */
  dollar?: boolean;
  /** # から行の終わりまでのコメント */
  hash?: boolean;
  /** コメントの中のコメント */
  nested?: boolean;
  /** 行のコメントの -- の後ろに、空白が要るか */
  spacedDash?: boolean;
  /** 全角の空白なども、空白として扱うか */
  wideSpace?: boolean;
}

export const SQLITE_SYNTAX: Syntax = { names: '"`[', strings: "'" };

// 全角の空白などは、BigQuery のほかの DB では名前の一部になる。空白とみなすと、DB と読み方がずれる
const SPACE = /[ \t\n\r\f\v]/;
const WIDE_SPACE = /\s/;
const WORD = /[\p{L}_\u0080-\u{10ffff}][\p{L}\p{N}_$\u0080-\u{10ffff}]*/uy;
const NUMBER = /(?:\d|\.\d)[\w.]*/y;
const DOLLAR = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;

/** 終わりの位置と、閉じているか */
type End = [end: number, closed: boolean];

/** 閉じる引用符を探す正規表現。大きなファイルで何度も使うので、使い回す */
const STOPS = { "'": /'/g, '"': /"/g, "`": /`/g, "]": /\]/g };
const STOPS_WITH_BACKSLASH = { "'": /['\\]/g, '"': /["\\]/g, "`": /[`\\]/g, "]": /\]/g };

/** 引用符で囲んだものの終わり。長い値でも止まらないように、正規表現の繰り返しは使わない */
export function quoteEnd(sql: string, start: number, backslash = false, tripled = false): End {
  const close = sql[start] === "[" ? "]" : (sql[start] as string);
  const mark = tripled && sql.startsWith(close.repeat(3), start) ? close.repeat(3) : close;
  const stop = (backslash ? STOPS_WITH_BACKSLASH : STOPS)[close as keyof typeof STOPS];
  stop.lastIndex = start + mark.length;
  for (let m = stop.exec(sql); m; m = stop.exec(sql)) {
    if (m[0] === "\\") stop.lastIndex = m.index + 2;
    else if (mark.length > 1) {
      if (sql.startsWith(mark, m.index)) return [m.index + mark.length, true];
    }
    // 引用符を 2 つ続けたものは、文字としての引用符
    else if (close === "]" || sql[m.index + 1] !== close) return [m.index + 1, true];
    else stop.lastIndex = m.index + 2;
  }
  return [sql.length, false];
}

export function commentEnd(sql: string, start: number, nested = false): End {
  if (sql[start] !== "/") {
    const end = sql.indexOf("\n", start);
    return [end < 0 ? sql.length : end, true];
  }
  if (!nested) {
    const end = sql.indexOf("*/", start + 2);
    return end < 0 ? [sql.length, false] : [end + 2, true];
  }
  const mark = /\/\*|\*\//g;
  mark.lastIndex = start;
  let depth = 0;
  for (let m = mark.exec(sql); m; m = mark.exec(sql)) {
    depth += m[0] === "/*" ? 1 : -1;
    if (depth === 0) return [mark.lastIndex, true];
  }
  return [sql.length, false];
}

const COMMENT_START = /[-/#]/;

function isComment(sql: string, at: number, { hash, spacedDash }: Syntax): boolean {
  if (sql[at] === "#") return hash === true;
  if (sql[at] === "/") return sql[at + 1] === "*";
  if (sql[at + 1] !== "-") return false;
  return !spacedDash || at + 2 >= sql.length || SPACE.test(sql[at + 2] ?? "");
}

function matchAt(pattern: RegExp, sql: string, at: number): string | undefined {
  pattern.lastIndex = at;
  return pattern.exec(sql)?.[0];
}

/** 大きなファイルでも一度に抱えないように、1 つずつ返す */
export function* scan(sql: string, syntax: Syntax, from = 0): Generator<Token> {
  let newline = false;
  // ファイルの先頭の BOM は読み飛ばす
  let at = from === 0 && sql.startsWith("\ufeff") ? 1 : from;
  const space = syntax.wideSpace ? WIDE_SPACE : SPACE;
  while (at < sql.length) {
    const start = at;
    const char = sql[at] as string;
    if (space.test(char)) {
      newline ||= char === "\n";
      at++;
      continue;
    }
    let kind: Token["kind"] = "symbol";
    let end: End | undefined;
    let quote = start;
    if (COMMENT_START.test(char) && isComment(sql, at, syntax)) {
      kind = "comment";
      end = commentEnd(sql, at, syntax.nested);
    } else if (syntax.names.includes(char)) {
      kind = "name";
      end = quoteEnd(sql, at, syntax.escapedNames);
    } else if (syntax.strings.includes(char)) {
      kind = "string";
      end = quoteEnd(sql, at, syntax.backslash === "always", syntax.tripled);
    } else {
      const tag = syntax.dollar && char === "$" ? matchAt(DOLLAR, sql, at) : undefined;
      const word = tag === undefined ? matchAt(WORD, sql, at) : undefined;
      if (tag !== undefined) {
        kind = "string";
        const found = sql.indexOf(tag, at + tag.length);
        end = found < 0 ? [sql.length, false] : [found + tag.length, true];
      } else if (word !== undefined) {
        kind = "word";
        quote = at + word.length;
        const next = sql[quote];
        if (next !== undefined && syntax.strings.includes(next) && syntax.prefixes?.test(word)) {
          kind = "string";
          const escapes =
            syntax.backslash === "always" || (syntax.backslash === "prefixed" && /^e$/i.test(word));
          end = quoteEnd(sql, quote, escapes, syntax.tripled);
        } else end = [quote, true];
      } else {
        const number = matchAt(NUMBER, sql, at);
        if (number !== undefined) {
          kind = "number";
          end = [at + number.length, true];
        }
      }
    }
    const text = end ? sql.slice(at, end[0]) : String.fromCodePoint(sql.codePointAt(at) as number);
    at += text.length;
    const value = plainValue(kind, kind === "string" ? text.slice(quote - start) : text);
    const token: Token = { kind, text, value, start, newline };
    if (end?.[1] === false) token.open = true;
    yield token;
    newline = false;
  }
}

function plainValue(kind: Token["kind"], text: string): string {
  if (kind === "comment") return commentValue(text);
  if (kind === "string" || kind === "name") return unquote(text);
  return kind === "word" ? text.toLowerCase() : text;
}

const commentValue = (text: string): string =>
  text.startsWith("/*")
    ? text
        .replace(/^\/\*+|\*+\/$/g, "")
        .replace(/^[ \t]*\*?[ \t]?/gm, "")
        .trim()
    : text
        .slice(text.startsWith("#") ? 1 : 2)
        .replace(/^ /, "")
        .trimEnd();

const unquote = (text: string): string => {
  const close = text[0] === "[" ? "]" : (text[0] as string);
  const inner = text.slice(1, -1);
  return close === "]" ? inner : inner.replaceAll(close + close, close);
};
