// JSON の中の場所を、行と桁で求める。JSON.parse の文には、位置がないことも、中身の一部が入ることもある。
import { type Path, pointerOf } from "./place.ts";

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
  return after(text.slice(0, brokenAt(text) ?? text.length));
}

/** start から、文字を読み進めたあとの場所 */
function after(text: string, start: TextPosition = { line: 1, column: 1 }): TextPosition {
  const lines = text.split(/\r\n|\r|\n/);
  const column = [...(lines.at(-1) ?? "")].length;
  return { line: start.line + lines.length - 1, column: column + (lines.length > 1 ? 1 : start.column) };
}

/** UTF-8 として読めない、初めの場所。すべて読めれば undefined */
export function unreadablePosition(content: Uint8Array): TextPosition | undefined {
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(content);
  let [at, byte] = [0, 0];
  for (;;) {
    // 読めないところは U+FFFD になる。もとから U+FFFD が書かれていることもあるので、元の値と比べる
    const next = text.indexOf("\ufffd", at);
    if (next < 0) return undefined;
    byte += new TextEncoder().encode(text.slice(at, next)).length;
    if (content[byte] !== 0xef || content[byte + 1] !== 0xbf || content[byte + 2] !== 0xbd) {
      return after(text.slice(text.startsWith("\ufeff") ? 1 : 0, next));
    }
    at = next + 1;
    byte += 3;
  }
}

export interface RepeatedProperty {
  path: Path;
  /** 2 つ目の名前の場所 */
  position: TextPosition;
  /** 外側の項目も重複している */
  unclear: boolean;
}

/** 1 つの { } の中に 2 回以上ある項目。JSON.parse は、後ろだけを残す。text は、JSON.parse で読めるもの */
export function repeatedProperties(text: string): RepeatedProperty[] {
  const found: { path: Path; position: TextPosition }[] = [];
  /** 開いている { と [。[ では、names がない */
  const open: { names?: Set<string>; key: string | number }[] = [];
  let [start, end] = [0, 0];
  let counted = 0;
  let position: TextPosition = { line: 1, column: 1 };
  for (let at = 0; at < text.length; at++) {
    const c = text[at];
    const inner = open.at(-1);
    if (c === '"') {
      start = at++;
      while (text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
      end = at + 1;
    } else if (c === "{") open.push({ names: new Set(), key: "" });
    else if (c === "[") open.push({ key: 0 });
    else if (c === "}" || c === "]") open.pop();
    else if (c === "," && typeof inner?.key === "number") inner.key++;
    else if (c === ":" && inner?.names) {
      // 書き方が違っても("a" と "\u0061")、同じ名前になる
      const name = JSON.parse(text.slice(start, end)) as string;
      inner.key = name;
      if (inner.names.has(name)) {
        position = after(text.slice(counted, start), position);
        counted = start;
        found.push({ path: open.map((o) => o.key), position });
      }
      inner.names.add(name);
    }
  }
  const places = new Set(found.map((f) => pointerOf(f.path)));
  return found.map((f) => ({
    ...f,
    unclear: f.path.some((_, i) => i > 0 && places.has(pointerOf(f.path.slice(0, i)))),
  }));
}
