// ビューを作る文。どの DB でも、元になるものを先に作る順に並べる。
import { translator } from "../../i18n/message.ts";
import type { Model, View } from "../model.ts";
import { orderViews, queryOf } from "../views.ts";
import { commentText } from "./comment.ts";

/** ビューを作る文を並べる。SELECT 文を安全に書けないビューは、作らないことをコメントで示す。コメントは、いつも英語で書く */
export function viewStatements(model: Model, write: (view: View) => string): string[] {
  return orderViews(model).ordered.map((v) => {
    const { problem } = queryOf(model.database, v.sql);
    return problem === undefined
      ? write(v)
      : `-- The statement for view ${v.name} is not included. Fix the SELECT statement (${translator("en").say(problem.text)})`;
  });
}

interface Parts {
  /** CREATE から名前まで。改行で終わってもよい */
  head: string;
  /** 括弧の中に並べるカラム。コメントの行を含んでもよい */
  columns?: string[];
  /** AS の前に置く指定 */
  options?: (string | false | undefined)[];
  /** SELECT 文の後ろに置く指定 */
  tail?: string | false | undefined;
}

export function viewStatement(model: Model, v: View, { head, columns, options = [], tail }: Parts): string {
  const { endsInComment } = queryOf(model.database, v.sql);
  const spaced = head.endsWith("\n") ? head : `${head} `;
  const list = columns?.map((c) => `    ${c}`).join("\n");
  const lines = [list ? `${spaced}(\n${list}\n)` : head, ...options.filter((o) => typeof o === "string")];
  const start = lines.join("\n");
  // SELECT 文が行のコメントで終わっていても、; がコメントに入らないようにする
  const end = tail ? `\n${tail};` : endsInComment ? "\n;" : ";";
  return `${start}${start.endsWith("\n") ? "" : " "}AS\n${v.sql.join("\n")}${end}`;
}

/** 最後のほかに , を付ける */
export const separated = (items: readonly string[]): string[] =>
  items.map((text, i) => (i < items.length - 1 ? `${text},` : text));

/** 論理名とコメントを、行のコメントにする */
export const commentLines = (item: Pick<View, "logicalName" | "comment">, label = ""): string[] =>
  commentText(item)
    ?.split(/\r\n|[\r\n]/)
    .map((line) => `-- ${label}${line}`.trimEnd()) ?? [];

/** ビューのコメントを DB に残せないときに、作る文の前に書く説明 */
export const describe = (v: View, columnsOnly = false): string =>
  [...(columnsOnly ? [] : commentLines(v)), ...v.columns.flatMap((c) => commentLines(c, `  ${c.name}: `))]
    .map((line) => `${line}\n`)
    .join("");

export const checkClause = (v: View): string | undefined =>
  v.checkOption && `WITH ${v.checkOption === "local" ? "LOCAL" : "CASCADED"} CHECK OPTION`;
