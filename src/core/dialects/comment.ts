// 論理名とコメントを、DB のコメント 1 つにまとめる決まり。どの DB でも同じ。
import { nameProblem, type Table } from "../model.ts";

/**
 * DB のコメントに入れる文字列。1 行目が論理名、2 行目以降がコメント。
 * 論理名がなければ 1 行目を空にして、読み戻すときに区別できるようにする。
 */
export function commentText(item: { logicalName?: string | undefined; comment?: string | undefined }) {
  if (item.logicalName === undefined && item.comment === undefined) return undefined;
  return item.comment === undefined ? item.logicalName : `${item.logicalName ?? ""}\n${item.comment}`;
}

/** DB のコメントを、論理名(1 行目)とコメント(2 行目以降)に分ける */
export function parseComment(text: string | null): Pick<Table, "logicalName" | "comment"> {
  if (text === null) return {};
  const at = text.indexOf("\n");
  const first = (at < 0 ? text : text.slice(0, at)).trim();
  const rest = at < 0 ? "" : text.slice(at + 1);
  // 論理名にできない文字があれば、全体をコメントとして残す
  if (first !== "" && nameProblem(first)) return { comment: text };
  return { ...(first === "" ? {} : { logicalName: first }), ...(rest === "" ? {} : { comment: rest }) };
}
