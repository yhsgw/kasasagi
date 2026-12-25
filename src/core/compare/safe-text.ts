// DB やファイルから来た文字を、端末や CI に出しても命令として働かない形にする。

/** 制御文字、行を分ける文字、文字の向きを変えるもの、見えないもの */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

const units = (char: string): string =>
  Array.from(
    { length: char.length },
    (_, i) => `\\u${char.charCodeAt(i).toString(16).padStart(4, "0")}`,
  ).join("");

/** 1 行の、見える文字だけにする */
export const visible = (text: string): string =>
  text.replace(HIDDEN, (c) => ({ "\n": "\\n", "\r": "\\r", "\t": "\\t" })[c] ?? units(c));

/** CI が命令として読む ##[…] と ##vso[…] の形をくずす。JSON の文字列の中なら、値は変わらない */
const withoutMarkers = (text: string): string => text.replace(/#(?=#\w*\[)/g, "\\u0023");

/** 出力の 1 行。CI は、行のはじめの空白を除いてから :: を探す */
export const safeLine = (line: string): string =>
  withoutMarkers(visible(line)).replace(/^(\s*):(?=:)/, "$1\\u003a");

export const safeLines = (text: string): string => text.split("\n").map(safeLine).join("\n");

/** 値を変えずに、見えない文字を番号で書いた JSON */
export const safeJson = (value: unknown): string =>
  `${JSON.stringify(value, null, 2)
    .split("\n")
    .map((line) => withoutMarkers(line.replace(HIDDEN, units)))
    .join("\n")}\n`;

/** そのまま出すと、端末や CI への命令になるものを含むか。改行とタブは除く */
export const hasCommands = (text: string): boolean =>
  /^\s*::/m.test(text) || /##\w*\[/.test(text) || text.replace(/[\n\t]/g, "").search(HIDDEN) >= 0;
