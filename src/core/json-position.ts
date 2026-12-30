// JSON として読めない場所を、行と桁で求める。JSON.parse の文には、位置がないことも、中身の一部が入ることもある。

/** 1 から始まる。桁は Unicode の符号位置の数で、タブも絵文字も 1 と数える */
export interface TextPosition {
  line: number;
  column: number;
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const ESCAPE = /\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/y;

/** 初めに JSON の決まりから外れる所。途中で終わっていれば、文字の終わり。正しければ undefined */
function brokenAt(text: string): number | undefined {
  let at = 0;
  /** 開いている { と [ */
  const open: string[] = [];
  let want: "value" | "valueOrClose" | "key" | "keyOrClose" | "next" = "value";
  /** 文字列を読む。壊れていれば、壊れた所で止まる */
  const readString = (): boolean => {
    if (text[at] !== '"') return false;
    at++;
    for (; at < text.length; at++) {
      const c = text.charCodeAt(at);
      if (c === 0x22) {
        at++;
        return true;
      }
      if (c < 0x20) return false;
      if (c !== 0x5c) continue;
      ESCAPE.lastIndex = at;
      if (!ESCAPE.test(text)) return false;
      at = ESCAPE.lastIndex - 1;
    }
    return false;
  };
  const readScalar = (): boolean => {
    if (text[at] === '"') return readString();
    const word = ["true", "false", "null"].find((w) => text.startsWith(w, at));
    NUMBER.lastIndex = at;
    if (word === undefined && !NUMBER.test(text)) return false;
    at = word === undefined ? NUMBER.lastIndex : at + word.length;
    return true;
  };
  for (;;) {
    while (/[ \t\r\n]/.test(text[at] ?? "")) at++;
    const c = text[at];
    if (want === "next" && open.length === 0) return at === text.length ? undefined : at;
    const closing = open.at(-1) === "{" ? "}" : "]";
    if (c === closing && open.length > 0 && want !== "value" && want !== "key") {
      open.pop();
      at++;
      want = "next";
    } else if (want === "next") {
      if (c !== ",") return at;
      at++;
      want = closing === "}" ? "key" : "value";
    } else if (want === "key" || want === "keyOrClose") {
      if (!readString()) return at;
      while (/[ \t\r\n]/.test(text[at] ?? "")) at++;
      if (text[at] !== ":") return at;
      at++;
      want = "value";
    } else if (c === "{" || c === "[") {
      open.push(c);
      at++;
      want = c === "{" ? "keyOrClose" : "valueOrClose";
    } else {
      if (!readScalar()) return at;
      want = "next";
    }
  }
}

/** JSON.parse が断った文字の、壊れている場所 */
export function jsonErrorPosition(text: string): TextPosition {
  const before = text.slice(0, brokenAt(text) ?? text.length).split(/\r\n|\r|\n/);
  return { line: before.length, column: [...(before.at(-1) ?? "")].length + 1 };
}
