// 本物のプロセスで確かめるテストの、起動する相手。ふだんはソースのまま動かす。
// KASASAGI_PACKAGE に、入れたパッケージの bin/kasasagi.js の場所を渡すと、同じテストをパッケージに流す。
// KASASAGI_NODE は、そのときに使う Node.js。
import { join } from "node:path";

const { KASASAGI_PACKAGE: bin, KASASAGI_NODE: node = "node" } = process.env;

export const PACKAGED = bin !== undefined;

/** 画面を起動するコマンドと、最初の引数 */
export const SERVER: [string, ...string[]] = bin === undefined ? ["node", "src/server/cli.ts"] : [node, bin];

/** check、ddl、compare、alter、format、show、import、guide を動かすコマンドと、最初の引数 */
export const CLI: [string, ...string[]] = bin === undefined ? ["node", "src/cli/main.ts"] : [node, bin];

/** 最近使ったファイルの記録を、folder の下に置かせる環境変数と、その記録の場所。macOS では、いつもホームの中になる */
export const recentIn = (folder: string): { env: Record<string, string>; path: string } =>
  process.platform === "darwin"
    ? { env: { HOME: folder }, path: join(folder, "Library/Application Support/kasasagi/recent.json") }
    : { env: { XDG_STATE_HOME: folder }, path: join(folder, "kasasagi/recent.json") };
