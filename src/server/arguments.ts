// 画面の起動とコマンドの、引数の扱いのうち同じもの。
import { type Message, message } from "../i18n/message.ts";

export const SECRET_REFUSED: Message = message("cli.secretRefused");

export const LOCAL_DB_IGNORED: Message = message("cli.localDbIgnored");

/** 端末の履歴とプロセスの一覧に残るので、パスワードは引数で受け取らない */
export const hasSecret = (args: readonly string[]): boolean =>
  args.some((a) => /^--?p(ass(word|wd)?|wd)?(=|$)/i.test(a) || /^-p./i.test(a) || a.includes("://"));

/** parseArgs が断った理由。指定の名前だけを示し、= の後ろの値は出さない */
export function wrongOption(e: unknown): Message {
  const name = (e as Error).message.match(/'(--?[\w-]+)/)?.[1];
  return name ? message("cli.wrongOptionName", { option: name }) : message("cli.wrongOption");
}
