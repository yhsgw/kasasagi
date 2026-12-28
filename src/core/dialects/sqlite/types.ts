// SQLite の型。書いた文字列はそのまま残り、名前に含まれる語で扱いが決まる。

import { type Message, message } from "../../../i18n/message.ts";

export type Affinity = "integer" | "text" | "blob" | "real" | "numeric";

/** 値の扱い。決め方は公式の文書のとおり */
export function affinity(type: string): Affinity {
  const t = type.toLowerCase();
  if (t.includes("int")) return "integer";
  if (/char|clob|text/.test(t)) return "text";
  if (t === "" || t.includes("blob")) return "blob";
  if (/real|floa|doub/.test(t)) return "real";
  return "numeric";
}

/** 書き方の違いをなくした型。大文字と小文字は区別されない */
export const canonicalType = (type: string): string =>
  type
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*([(),])\s*/g, "$1");

/** 型の書き方として受け付けられないときに理由を返す */
export function typeProblem(type: string): Message | undefined {
  if (type.trim() === "") return message("type.empty");
  if (type !== type.trim()) return message("type.spaces");
  if (!/^[\p{L}\p{N}_$ .(),]+$/u.test(type)) return message("type.characters");
  return undefined;
}

/** 型の途中に書くと、型ではなくカラムの制約として読まれる語 */
const CONSTRAINT_WORDS =
  /\b(as|check|collate|constraint|default|foreign|generated|not|null|primary|references|unique)\b/i;

/** 型の誤り。DDL を流すと失敗するものを返す */
export function typeError(type: string): Message | undefined {
  if (!/^[\p{L}_][\p{L}\p{N}_$ ]*(\(\s*\d+\s*(,\s*\d+\s*)?\))?$/u.test(type)) {
    return message("type.form", { type });
  }
  const word = type.match(CONSTRAINT_WORDS)?.[0];
  return word === undefined ? undefined : message("type.constraintWord", { type, word });
}

const NUMERIC = /^(numeric|decimal|dec|number|bool|boolean|bit|date|datetime|time|timestamp|year)\b/i;

/** 型の名前からは分かりにくい扱いになるときの注意 */
export function typeSurprise(type: string): Message | undefined {
  if (affinity(type) !== "numeric" || NUMERIC.test(type)) return undefined;
  return message("type.sqliteNumeric", { type });
}
