// 自動採番のシーケンスの名前。PostgreSQL が自分で決める名前と、ほかの名前がぶつからないようにする。
import { byteLength } from "../dialects/postgresql/check.ts";
import { MAX_NAME } from "./renames.ts";

const shorter = (name: string): string => [...name].slice(0, -1).join("");
/** 文字の途中で切れないように、先頭から決まったバイト数までを取る */
function clip(name: string, bytes: number): string {
  let text = name;
  while (byteLength(text) > bytes) text = shorter(text);
  return text;
}

/** 長い名前は、長いほうから短くする。PostgreSQL の makeObjectName と同じ */
function joined(table: string, column: string, label: string): string {
  const room = MAX_NAME - label.length - 2;
  let [a, b] = [byteLength(table), byteLength(column)];
  while (a + b > room) {
    if (a > b) a--;
    else b--;
  }
  return `${clip(table, a)}_${clip(column, b)}_${label}`;
}

/** PostgreSQL が選ぶ名前。使われていれば、後ろに番号を付ける */
export function sequenceName(table: string, column: string, isUsed: (name: string) => boolean): string {
  let name = joined(table, column, "seq");
  for (let i = 1; isUsed(name); i++) name = joined(table, column, `seq${i}`);
  return name;
}
