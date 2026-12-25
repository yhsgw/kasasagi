// どの DB でも共通の、接続の入力と失敗の知らせ方。
import { readFile } from "node:fs/promises";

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
export class ImportError extends Error {
  override name = "ImportError";
}

/** 失敗の理由から、接続先と認証情報を除く。サーバーが返す文には、利用者の名前などが入る */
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
  // system は、libpq で「OS が信頼する認証局を使う」という意味の値
  if (!path || path === "system") return undefined;
  const text = await readFile(path, "utf8").catch(() => "");
  if (text.includes("-----BEGIN CERTIFICATE-----")) return text;
  throw new ImportError(`CA 証明書のファイルを読めません。環境変数 ${variable} の指定を確認してください`);
}

const UNTRUSTED = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_SIGNATURE_FAILURE",
]);

const untrusted = (authorityVariable: string) =>
  `サーバーの証明書を確かめられませんでした。DB が専用の認証局を使っているときは、その CA 証明書のファイルを環境変数 ${authorityVariable} に指定して、kasasagi を起動し直してください`;

/** どの DB でも共通の、つながらない理由。分からなければ undefined を返す */
export function explainConnection(code: string | undefined, authorityVariable: string): string | undefined {
  if (code === undefined) return undefined;
  if (UNTRUSTED.has(code)) return untrusted(authorityVariable);
  const known: Record<string, string> = {
    ENOTFOUND: "ホストが見つかりません",
    EAI_AGAIN: "ホストが見つかりません",
    ETIMEDOUT: "時間内に接続できませんでした",
    ERR_TLS_CERT_ALTNAME_INVALID: "サーバーの証明書の名前が、接続先のホスト名と一致しません",
    CERT_HAS_EXPIRED: "サーバーの証明書の期限が切れています",
  };
  return known[code];
}

export function portNumber(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const port = Number(text);
  if (Number.isInteger(port) && port > 0 && port < 65536) return port;
  throw new ImportError("ポート番号が正しくありません");
}

export const isLocal = (host: string | undefined) => /^(localhost|127\.|::1$)/.test(host ?? "localhost");

export const LOCAL_FROM_CONTAINER =
  "接続を断られました。kasasagi はコンテナの中で動いているので、そのままでは localhost の DB に接続できません。README の「localhost の DB から取り込む」を見てください";

/** TLS の失敗を文章だけで知らせるライブラリのための説明 */
export function explainTls(message: string, authorityVariable: string): string | undefined {
  if (/altnames/i.test(message)) return explainConnection("ERR_TLS_CERT_ALTNAME_INVALID", authorityVariable);
  if (/certificate has expired/i.test(message))
    return explainConnection("CERT_HAS_EXPIRED", authorityVariable);
  if (/self-signed certificate|unable to (get|verify)|signature failure/i.test(message)) {
    return untrusted(authorityVariable);
  }
  return undefined;
}
