// 案内に書く指定。端末にそのまま貼っても、書いたとおりに届く形にする。
import { idName } from "../compare/diff.ts";
import type { RenameCandidate } from "../compare/renames.ts";
import { shellWord } from "../compare/report.ts";
import { visible } from "../compare/safe-text.ts";

/**
 * 見えない文字と、CI が命令として読む ##[ は、番号で書く。その文字は必ず "…" の中にあるので、読むと元に戻る。
 * :// は、接続先の URL と間違えて断られるので、これも番号で書く
 */
const written = (text: string): string =>
  visible(text)
    .replaceAll("://", "\\u003a//")
    .replace(/#(?=#\w*\[)/g, "\\u0023");

const word = (text: string): string => (/^[\w:.]+$/.test(text) ? text : shellWord(text));

export const includeOption = (id: string): string => `--include ${word(written(id))}`;

export function renameOption(c: Pick<RenameCandidate, "table" | "mine" | "theirs">): string {
  // - で始まると、別の指定に見える
  const quoted = (name: string) => (name.startsWith("-") ? JSON.stringify(name) : idName(name));
  const path = (name: string) => (c.table === undefined ? [name] : [c.table, name]).map(quoted).join(".");
  return `--rename ${word(written(`${path(c.mine)}=${path(c.theirs)}`))}`;
}

/** 同じ名前の、違う書き方をそろえる。"…" の中を読んで、書き直す */
export function normalId(id: string): string {
  return id.replace(/"(?:[^"\\]|\\.)*"/g, (quoted) => {
    try {
      return idName(JSON.parse(quoted) as string);
    } catch {
      return quoted;
    }
  });
}
