// どの DB でも共通の、接続の入力と失敗の知らせ方。
import { readFile } from "node:fs/promises";
import { type Message, message, type Text, TextError, type Value } from "../../i18n/message.ts";

/** 画面で入力する接続先。空の項目は、環境変数などから補う */
export interface ConnectionInput {
  host?: string;
  port?: string;
  database?: string;
  user?: string;
  password?: string;
  tls?: "" | "off" | "encrypt" | "verify";
}

/** 利用者にそのまま見せてよい、取り込みの失敗 */
export class ImportError extends TextError {
  override name = "ImportError";
}

/** 失敗の理由の値から、接続先と認証情報を除く。DB が返す文には、利用者の名前などが入る。決まった文は変えない */
export function hideConnection(text: Text, input: ConnectionInput = {}): Text {
  const clean = (value: Value): Value => {
    if (typeof value === "string") return withoutConnection(value, input);
    // 数も、ポート番号やパスワードと同じことがある。伏せるときは文字にする
    if (typeof value === "number") return clean(String(value)) === String(value) ? value : "***";
    if (Array.isArray(value)) return value.map((v) => clean(v) as Text);
    const entries = Object.entries("params" in value && value.params ? value.params : {});
    if ("key" in value)
      return entries.length === 0
        ? value
        : ({ key: value.key, params: Object.fromEntries(entries.map(([k, v]) => [k, clean(v)])) } as Message);
    if ("code" in value) return { code: clean(value.code) as Text };
    const texts = Object.entries("each" in value ? value.each : {});
    return { each: Object.fromEntries(texts.map(([l, t]) => [l, withoutConnection(t, input)])) };
  };
  return clean(text) as Text;
}

/** 文字の中の、接続先と認証情報を伏せる */
export function withoutConnection(message: string, input: ConnectionInput = {}): string {
  const { env } = process;
  const known = [
    ...[input.password, input.host, input.user],
    ...[env.PGPASSWORD, env.MYSQL_PWD, env.PGHOST, env.MYSQL_HOST, env.PGUSER, env.MYSQL_USER],
  ];
  let text = message;
  for (const value of known) {
    if (!value) continue;
    const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`, "gu"), "***");
  }
  return text
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "***")
    .replace(/\b(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{1,4}\b/gi, "***");
}

/**
 * サーバーの証明書を確かめるための、CA 証明書。環境変数で指定したファイルから読む。
 * 指定がなければ undefined を返し、Node.js が信頼する認証局だけを使う。
 */
export async function readAuthority(variable: string): Promise<string | undefined> {
  const path = process.env[variable];
  // system は、libpq にある値。ここでは OS の一覧ではなく、指定がないときと同じ、Node.js が信頼する認証局を使う
  if (!path || path === "system") return undefined;
  const text = await readFile(path, "utf8").catch(() => "");
  if (text.includes("-----BEGIN CERTIFICATE-----")) return text;
  throw new ImportError(message("source.authority", { variable }));
}

const UNTRUSTED = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_SIGNATURE_FAILURE",
]);

const untrusted = (authorityVariable: string) => message("source.untrusted", { variable: authorityVariable });

/** どの DB でも共通の、つながらない理由。分からなければ undefined を返す */
export function explainConnection(code: string | undefined, authorityVariable: string): Message | undefined {
  if (code === undefined) return undefined;
  if (UNTRUSTED.has(code)) return untrusted(authorityVariable);
  const known: Record<string, Message> = {
    ENOTFOUND: message("source.hostNotFound"),
    EAI_AGAIN: message("source.hostNotFound"),
    ETIMEDOUT: message("source.connectTimeout"),
    ERR_TLS_CERT_ALTNAME_INVALID: message("source.certificateName"),
    CERT_HAS_EXPIRED: message("source.certificateExpired"),
  };
  return known[code];
}

export function portNumber(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const port = Number(text);
  if (Number.isInteger(port) && port > 0 && port < 65536) return port;
  throw new ImportError(message("source.badPort"));
}

export const isLocal = (host: string | undefined) => /^(localhost|127\.|::1$)/.test(host ?? "localhost");

export const LOCAL_FROM_CONTAINER = message("source.localFromContainer");

/** TLS の失敗を文章だけで知らせるライブラリのための説明 */
export function explainTls(reason: string, authorityVariable: string): Message | undefined {
  if (/altnames/i.test(reason)) return explainConnection("ERR_TLS_CERT_ALTNAME_INVALID", authorityVariable);
  if (/certificate has expired/i.test(reason))
    return explainConnection("CERT_HAS_EXPIRED", authorityVariable);
  if (/self-signed certificate|unable to (get|verify)|signature failure/i.test(reason)) {
    return untrusted(authorityVariable);
  }
  return undefined;
}
