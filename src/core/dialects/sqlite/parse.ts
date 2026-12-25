// SQLite の SQL を読む。PRAGMA で分からないもの(コメント、制約の名前、CHECK など)を、保存された DDL から拾う。

export interface Token {
  kind: "word" | "name" | "string" | "number" | "symbol" | "comment";
  /** SQL に書かれたままの文字列 */
  text: string;
  /** 引用符を外した値。word は小文字にしたもの */
  value: string;
  start: number;
  /** 直前のトークンとの間に改行がある */
  newline: boolean;
}

const SPACE = /\s/;
const WORD = /[\p{L}_\u0080-\u{10ffff}][\p{L}\p{N}_$\u0080-\u{10ffff}]*/uy;
const NUMBER = /(?:\d|\.\d)[\w.]*/y;
const QUOTES = "'\"`[";

/** 引用符で囲んだものの終わり。長い値でも止まらないように、正規表現は使わない */
function quoteEnd(sql: string, start: number): number {
  const close = sql[start] === "[" ? "]" : (sql[start] as string);
  for (let at = start + 1; ; at += 2) {
    at = sql.indexOf(close, at);
    if (at < 0) return sql.length;
    // 引用符を 2 つ続けたものは、文字としての引用符
    if (close === "]" || sql[at + 1] !== close) return at + 1;
  }
}

function commentEnd(sql: string, start: number): number {
  const line = sql[start] === "-";
  const end = sql.indexOf(line ? "\n" : "*/", start + 2);
  return end < 0 ? sql.length : line ? end : end + 2;
}

/** 大きなファイルでも一度に抱えないように、1 つずつ返す */
function* scan(sql: string, from = 0): Generator<Token> {
  let newline = false;
  let at = from;
  const match = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at;
    return pattern.exec(sql)?.[0];
  };
  while (at < sql.length) {
    const start = at;
    const char = sql[at] as string;
    if (SPACE.test(char)) {
      newline ||= char === "\n";
      at++;
      continue;
    }
    let kind: Token["kind"] = "symbol";
    let text: string | undefined;
    if (sql.startsWith("--", at) || sql.startsWith("/*", at)) {
      kind = "comment";
      text = sql.slice(at, commentEnd(sql, at));
    } else if (QUOTES.includes(char)) {
      kind = char === "'" ? "string" : "name";
      text = sql.slice(at, quoteEnd(sql, at));
    } else {
      text = match(WORD);
      if (text !== undefined) kind = "word";
      else {
        text = match(NUMBER);
        if (text !== undefined) kind = "number";
      }
    }
    text ??= String.fromCodePoint(sql.codePointAt(at) as number);
    at += text.length;
    yield { kind, text, value: plainValue(kind, text), start, newline };
    newline = false;
  }
}

function plainValue(kind: Token["kind"], text: string): string {
  if (kind === "comment") return commentValue(text);
  if (kind === "string" || kind === "name") return unquote(text);
  return kind === "word" ? text.toLowerCase() : text;
}

export const tokenize = (sql: string): Token[] => [...scan(sql)];

const commentValue = (text: string): string =>
  text.startsWith("--")
    ? text.slice(2).replace(/^ /, "").trimEnd()
    : text
        .replace(/^\/\*+|\*+\/$/g, "")
        .replace(/^[ \t]*\*?[ \t]?/gm, "")
        .trim();

const unquote = (text: string): string => {
  const close = text[0] === "[" ? "]" : (text[0] as string);
  const inner = text.slice(1, -1);
  return close === "]" ? inner : inner.replaceAll(close + close, close);
};

export interface Statement {
  text: string;
  /** はじめの語。CREATE の文では 3 つまで、ほかの文では 1 つだけ */
  words: string[];
}

/** from のあとで、文字列やコメントの外にある ; の位置 */
function statementEnd(sql: string, from: number): number {
  const stop = /['"`[;]|--|\/\*/g;
  stop.lastIndex = from;
  for (let m = stop.exec(sql); m; m = stop.exec(sql)) {
    if (m[0] === ";") return m.index;
    stop.lastIndex = m[0].length === 2 ? commentEnd(sql, m.index) : quoteEnd(sql, m.index);
  }
  return sql.length;
}

/** SQL を文に分ける。トリガーの中の ; では分けない */
export function* splitStatements(sql: string): Generator<Statement> {
  let tokens = scan(sql);
  let start = 0;
  let words: string[] = [];
  let last = "";
  let closing = false;
  for (let next = tokens.next(); !next.done; next = tokens.next()) {
    const t = next.value;
    if (t.kind === "comment") continue;
    if (t.text !== ";") {
      closing = t.value === "end" && last === ";";
      if (words.length < 3) words.push(t.kind === "word" ? t.value : t.text);
      if (words.length === 1 && words[0] !== "create") {
        // データを入れる文は長くて多いので、中を読まずに終わりまで飛ばす
        const end = statementEnd(sql, t.start + t.text.length);
        yield { text: sql.slice(start, end).trim(), words };
        start = end + 1;
        words = [];
        tokens = scan(sql, start);
      }
    } else {
      const trigger = words[0] === "create" && words.includes("trigger");
      // トリガーは、; END ; で終わる
      if (!trigger || closing) {
        if (words.length > 0) yield { text: sql.slice(start, t.start).trim(), words };
        start = t.start + 1;
        words = [];
      }
      closing = false;
    }
    last = t.text;
  }
  if (words.length > 0) yield { text: sql.slice(start).trim(), words };
}

export interface ParsedConstraint {
  kind: "primary" | "unique" | "foreign";
  name: string | undefined;
  columns: string[];
}

export interface ParsedTable {
  comment: string | null;
  /** カラムの名前(小文字) → コメント */
  columnComments: Map<string, string>;
  constraints: ParsedConstraint[];
  autoincrement: boolean;
  /** 種類と内容。モデルで扱えない指定 */
  others: { kind: "CHECK 制約" | "照合順序" | "制約の指定"; column: string | undefined; text: string }[];
}

/** 保存された CREATE TABLE の文を読む。読めない形なら undefined を返す */
export function parseCreateTable(sql: string): ParsedTable | undefined {
  const tokens = tokenize(sql);
  const code = tokens.filter((t) => t.kind !== "comment");
  const open = code.findIndex((t) => t.text === "(");
  if (code[0]?.value !== "create" || open < 0) return undefined;
  const table: ParsedTable = {
    comment: null,
    columnComments: new Map(),
    constraints: [],
    autoincrement: false,
    others: [],
  };

  // 開く括弧までのコメントはテーブルのもの。中のコメントは、同じ行の前にあるカラムか、次のカラムのもの
  const head: string[] = [];
  const above: string[] = [];
  const after = new Map<string, string[]>();
  let depth = 0;
  let current: Token[] = [];
  let lastColumn: string | undefined;
  const flush = () => {
    if (current.length > 0) lastColumn = readDefinition(sql, current, table) ?? undefined;
    current = [];
  };
  for (const t of tokens) {
    if (t.kind === "comment") {
      if (depth === 0) {
        if (lastColumn === undefined && current.length === 0 && table.columnComments.size === 0)
          head.push(t.value);
        continue;
      }
      const column = columnName(current) ?? (current.length === 0 ? lastColumn : undefined);
      if (!t.newline && column !== undefined) {
        after.set(column, [...(after.get(column) ?? []), t.value]);
      } else above.push(t.value);
      continue;
    }
    if (t.text === "(" && depth++ === 0) continue;
    if (t.text === ")" && --depth === 0) {
      flush();
      // 残りは、テーブルの指定(WITHOUT ROWID など)だけ
      break;
    }
    if (depth === 0) continue;
    if (t.text === "," && depth === 1) flush();
    else {
      current.push(t);
      const column = current.length === 1 ? columnName(current) : undefined;
      if (column !== undefined && above.length > 0) table.columnComments.set(column, above.join("\n"));
      if (current.length === 1) above.length = 0;
    }
  }
  for (const [column, lines] of after) {
    const before = table.columnComments.get(column);
    table.columnComments.set(column, [...(before === undefined ? [] : [before]), ...lines].join("\n"));
  }
  if (head.length > 0) table.comment = head.join("\n");
  return table;
}

const TABLE_CONSTRAINT = new Set(["constraint", "primary", "unique", "foreign", "check"]);

/** カラムの定義なら、その名前(小文字)。テーブルの制約なら undefined */
function columnName(tokens: readonly Token[]): string | undefined {
  const [first] = tokens;
  if (!first || (first.kind === "word" && TABLE_CONSTRAINT.has(first.value))) return undefined;
  return first.value.toLowerCase();
}

/** 名前としての値。引用符のない語も、書かれた大文字と小文字を保つ */
const nameOf = (t: Token | undefined): string | undefined => (t?.kind === "word" ? t.text : t?.value);

/** カラムかテーブルの制約を 1 つ読む。カラムなら名前を返す */
function readDefinition(sql: string, tokens: Token[], table: ParsedTable): string | undefined {
  const column = columnName(tokens);
  let name: string | undefined;
  let i = column === undefined ? 0 : 1;
  const word = (at: number) => (tokens[at]?.kind === "word" ? tokens[at].value : undefined);
  /** at の位置の括弧の終わり */
  const end = (at: number) => {
    let depth = 0;
    for (let k = at; k < tokens.length; k++) {
      if (tokens[k]?.text === "(") depth++;
      if (tokens[k]?.text === ")" && --depth === 0) return k;
    }
    return tokens.length - 1;
  };
  const source = (from: number, to: number) => {
    const last = tokens[to];
    return sql.slice(tokens[from]?.start, last ? last.start + last.text.length : undefined);
  };
  const other = (kind: ParsedTable["others"][number]["kind"], text: string) =>
    table.others.push({ kind, column: column === undefined ? undefined : nameOf(tokens[0]), text });
  /** 括弧の中の、カラムの名前の並び */
  const names = (at: number) => {
    if (column !== undefined) return [column];
    const out: string[] = [];
    for (let k = at + 1; k < end(at); k++) {
      if (tokens[k - 1]?.text === "(" || tokens[k - 1]?.text === ",")
        out.push((tokens[k] as Token).value.toLowerCase());
    }
    return out;
  };
  while (i < tokens.length) {
    const w = word(i);
    if (tokens[i]?.text === "(") i = end(i);
    else if (w === "constraint") name = nameOf(tokens[++i]);
    else if (w === "primary" || w === "unique" || w === "foreign") {
      const at = w === "unique" ? i + 1 : i + 2;
      table.constraints.push({ kind: w, name, columns: names(at) });
      name = undefined;
      if (column === undefined) {
        if (tokens.slice(at, end(at)).some((t) => t.value === "autoincrement")) table.autoincrement = true;
        i = end(at);
      } else i = at - 1;
    } else if (w === "references") {
      if (column !== undefined) {
        table.constraints.push({ kind: "foreign", name, columns: [column] });
        name = undefined;
      }
      i++;
    } else if (w === "check") {
      other("CHECK 制約", source(i, end(i + 1)));
      name = undefined;
      i = end(i + 1);
    } else if (w === "collate") other("照合順序", source(i, ++i));
    else if (w === "deferrable") {
      const deferred = word(i + 1) === "initially" ? i + 2 : i;
      if (word(i - 1) !== "not" && word(deferred) === "deferred") {
        other("制約の指定", source(i, deferred));
      }
      i = deferred;
    } else if (w === "conflict" && word(i - 1) === "on") {
      other("制約の指定", source(i - 1, i + 1));
      i++;
    } else if (w === "autoincrement") table.autoincrement = true;
    else if (w === "not" || w === "null" || w === "default" || w === "generated") name = undefined;
    i++;
  }
  return column;
}
