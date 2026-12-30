// 動かし方による違い。ソースのまま動かすとき(コンテナと開発)と、配布用のパッケージとで、
// ファイルの置き場所が変わる。パッケージでは、このコードは lib/ の .mjs にまとめられている。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PACKAGED = !import.meta.url.endsWith(".ts");
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** 案内に書くコマンド。そのまま打てる形にする。コンテナでは、起動スクリプトを通して動かす */
export const COMMAND = process.env.KASASAGI_IN_CONTAINER === undefined ? "kasasagi" : "./kasasagi";

export const REPOSITORY = "https://github.com/yhsgw/kasasagi";
/** この版の文書の URL。配布物には文書が入らないので、動いているものと同じ版のものへ案内する */
export function documentUrl(path: string): string {
  const { version } = JSON.parse(
    readFileSync(at(PACKAGED ? "../package.json" : "../../package.json"), "utf8"),
  );
  return `${REPOSITORY}/blob/v${version}/${path}`;
}

/** エージェント向けの手引き。文書のファイルを、コマンドがそのまま出す。言語ごとの文書がなければ、英語にする */
export const guideFile = (language: string): string =>
  at(PACKAGED ? "../" : "../../") + (language === "ja" ? "docs/agent-guide.md" : "docs/en/agent-guide.md");

/** ビルド済みの画面 */
export const WEB_ROOT = at(PACKAGED ? "../web" : "../../dist");

/** SQLite を読む別のプロセスと、それが読んでよいファイル */
export const SQLITE_READER = at(PACKAGED ? "./sqlite-reader.mjs" : "./import/sqlite-reader.ts");
export const SQLITE_READER_FILES = PACKAGED ? [SQLITE_READER] : [SQLITE_READER, `${at("../core/")}*`];
