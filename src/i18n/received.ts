// サーバーから届いた文を、画面で使える形か確かめる。
// 古い画面と新しいサーバーの組み合わせや、壊れた応答でも、画面が落ちたり、知らない文が動いたりしないようにする。
import { ja } from "./ja.ts";
import { LANGUAGES } from "./languages.ts";
import { type Code, type Key, type Message, message, namesOf, type Text, type Value } from "./message.ts";

/** 入れ子の深さの上限。今の文は、深くても 5 段 */
const MAX_DEPTH = 10;

export const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw);
/** 受け継いだもの(constructor など)は使わない */
const own = (record: object, name: string): unknown =>
  Object.hasOwn(record, name) ? (record as Record<string, unknown>)[name] : undefined;

/** 文か、できあがった文字。使えない形なら、鍵の名前を添えた決まった文にする */
export function receivedText(raw: unknown): Text {
  return readText(raw) ?? unknownText(isRecord(raw) ? own(raw, "key") : undefined);
}
/** 使えない形なら undefined */
export const readText = (raw: unknown): Text | undefined =>
  typeof raw === "string" ? raw : readMessage(raw, 0);

/** 知らない鍵や種類が届いたときの文 */
export function unknownText(key: unknown): Message {
  // 鍵の名前に使う文字だけを残す
  const shown = typeof key === "string" ? key.replace(/[^\w.-]/g, "").slice(0, 60) : "";
  return message("api.unknownText", { key: shown || "?" });
}

function readMessage(raw: unknown, depth: number): Exclude<Text, string> | undefined {
  if (!isRecord(raw) || depth > MAX_DEPTH) return undefined;
  const each = own(raw, "each");
  if (isRecord(each)) {
    const texts = LANGUAGES.map((l) => [l, own(each, l)] as const).filter(([, t]) => typeof t === "string");
    return texts.length > 0 ? { each: Object.fromEntries(texts) } : undefined;
  }
  const key = own(raw, "key");
  if (typeof key !== "string" || !Object.hasOwn(ja, key)) return undefined;
  const names = namesOf(key as Key);
  if (names.length === 0) return { key } as Message;
  const given = own(raw, "params");
  if (!isRecord(given)) return undefined;
  const params: [string, Value][] = [];
  for (const name of names) {
    const value = own(given, name);
    const read = name === "count" ? readNumber(value) : readValue(value, depth + 1);
    if (read === undefined) return undefined;
    params.push([name, read]);
  }
  return { key, params: Object.fromEntries(params) } as Message;
}

const readNumber = (raw: unknown): number | undefined =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;

function readItem(raw: unknown, depth: number): Text | Code | undefined {
  if (typeof raw === "string") return raw;
  const code = isRecord(raw) ? own(raw, "code") : undefined;
  if (code === undefined) return readMessage(raw, depth);
  const text = typeof code === "string" ? code : readMessage(code, depth + 1);
  return text === undefined ? undefined : { code: text };
}

function readValue(raw: unknown, depth: number): Value | undefined {
  if (!Array.isArray(raw)) return readNumber(raw) ?? readItem(raw, depth);
  const items = raw.map((item) => readItem(item, depth));
  return items.every((item) => item !== undefined) ? items : undefined;
}
