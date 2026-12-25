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

const TOKEN =
  /(\s+)|(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^']|'')*(?:'|$))|("(?:[^"]|"")*(?:"|$)|`(?:[^`]|``)*(?:`|$)|\[[^\]]*(?:\]|$))|([\p{L}_\u0080-\u{10ffff}][\p{L}\p{N}_$\u0080-\u{10ffff}]*)|((?:\d|\.\d)[\w.]*)|([\s\S])/uy;

export function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let newline = false;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(sql); m; m = TOKEN.exec(sql)) {
    const [text, space, comment, string, name, word, number] = m;
    const start = m.index;
    if (space !== undefined) {
      newline ||= space.includes("\n");
      continue;
    }
    const add = (kind: Token["kind"], value = text) => tokens.push({ kind, text, value, start, newline });
    if (comment !== undefined) add("comment", commentValue(comment));
    else if (string !== undefined) add("string", string.slice(1, -1).replaceAll("''", "'"));
    else if (name !== undefined) add("name", unquote(name));
    else if (word !== undefined) add("word", word.toLowerCase());
    else add(number === undefined ? "symbol" : "number");
    newline = false;
  }
  return tokens;
}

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

/** SQL を文に分ける。トリガーの中の ; では分けない */
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let words: string[] = [];
  let last = "";
  let closing = false;
  const finish = (end: number) => {
    if (words.length > 0) statements.push(sql.slice(start, end).trim());
    start = end + 1;
    words = [];
  };
  for (const t of tokenize(sql)) {
    if (t.kind === "comment") continue;
    if (t.text === ";") {
      const trigger = words[0] === "create" && words.slice(1, 3).includes("trigger");
      // トリガーは、; END ; で終わる
      if (!trigger || closing) finish(t.start);
      closing = false;
    } else {
      closing = t.value === "end" && last === ";";
      if (words.length < 8) words.push(t.kind === "word" ? t.value : t.text);
      else if (words.length === 0) words.push("");
    }
    last = t.text;
  }
  finish(sql.length);
  return statements;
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
