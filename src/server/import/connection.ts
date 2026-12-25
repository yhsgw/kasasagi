// どの DB でも共通の、接続の入力と失敗の知らせ方。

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
