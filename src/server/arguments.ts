// 画面の起動とコマンドの、引数の扱いのうち同じもの。

export const SECRET_REFUSED =
  "パスワードと接続先の URL は、引数では受け取りません。環境変数(PGPASSWORD、MYSQL_PWD など)か ~/.pgpass で渡してください";

export const LOCAL_DB_IGNORED =
  "この起動方法では、--local-db は不要です。そのままで localhost の DB に接続できます";

/** 端末の履歴とプロセスの一覧に残るので、パスワードは引数で受け取らない */
export const hasSecret = (args: readonly string[]): boolean =>
  args.some((a) => /^--?p(ass(word|wd)?|wd)?(=|$)/i.test(a) || /^-p./i.test(a) || a.includes("://"));

/** parseArgs が断った理由。指定の名前だけを示し、= の後ろの値は出さない */
export function wrongOption(e: unknown): string {
  const name = (e as Error).message.match(/'(--?[\w-]+)/)?.[1];
  return `指定が正しくありません${name ? `: ${name}` : ""}`;
}
