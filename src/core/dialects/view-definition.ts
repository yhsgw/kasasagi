// DB から読んだビューの定義を、モデルに変換する。どの DB でも共通に使う。DB への接続は含まない。
import { type Database, nameProblemOf, type View } from "../model.ts";
import { scan } from "../sql/lexer.ts";
import { parseComment } from "./comment.ts";
import { dialectOf } from "./index.ts";
import type { Detail, NoteCode } from "./notes.ts";

export interface DefinedView extends Omit<View, "sql" | "columns" | "logicalName" | "comment"> {
  comment: string | null;
  /** SELECT 文。読めなかったものは null */
  sql: string | null;
  columns: { name: string; type?: string | undefined; comment: string | null }[];
}

type Skip = (code: NoteCode, target: string, detail: Detail) => void;

/** ファイルに書く形にする。前後の空白だけを除き、途中は変えない */
export const toLines = (sql: string): string[] => {
  const text = sql.replace(/\r\n?/g, "\n").trim();
  return text === "" ? [] : text.split("\n");
};

/** 扱えないものは、skip で知らせて除く */
export function viewsFrom(database: Database, defined: readonly DefinedView[], skip: Skip): View[] {
  const { typeProblem } = dialectOf({ database });
  return defined.flatMap(({ comment, sql, columns, ...rest }): View[] => {
    const problem = [rest.name, ...columns.map((c) => c.name)]
      .map(nameProblemOf)
      .find((p) => p !== undefined);
    if (problem) {
      skip(rest.materialized ? "materializedView" : "view", rest.name, { code: "badName", problem });
      return [];
    }
    if (columns.length === 0) {
      skip("viewColumns", rest.name, { code: "columnsUnknown" });
    }
    return [
      {
        ...rest,
        ...parseComment(comment || null),
        sql: sql === null ? [] : toLines(sql),
        columns: columns.map((c) => ({
          name: c.name,
          ...parseComment(c.comment || null),
          // 型は表示だけに使うので、扱えないものは省く
          ...(c.type && !typeProblem(c.type) ? { type: c.type } : {}),
        })),
      },
    ];
  });
}

/**
 * MySQL と MariaDB が返す文から、`データベース名`. の部分を外す。
 * データベースと同じ名前の別名があると区別できないので、undefined を返す。
 */
export function withoutDatabase(database: Database, sql: string, name: string): string | undefined {
  const tokens = [...scan(sql, dialectOf({ database }).views.syntax)];
  let out = "";
  let at = 0;
  for (const [i, t] of tokens.entries()) {
    if (t.kind !== "name" || t.value !== name) continue;
    // 前に . があるものは、データベースの名前ではない。同じ名前のテーブルかカラム
    if (tokens[i - 1]?.text === ".") continue;
    const dot = tokens[i + 1];
    if (dot?.text !== ".") return undefined;
    out += sql.slice(at, t.start);
    at = dot.start + 1;
  }
  return out + sql.slice(at);
}
