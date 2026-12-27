// 本物のプロセスで確かめるテストの、起動する相手。ふだんはソースのまま動かす。
// KASASAGI_PACKAGE に、入れたパッケージの bin/kasasagi.js の場所を渡すと、同じテストをパッケージに流す。
// KASASAGI_NODE は、そのときに使う Node.js。
const { KASASAGI_PACKAGE: bin, KASASAGI_NODE: node = "node" } = process.env;

export const PACKAGED = bin !== undefined;

/** 画面を起動するコマンドと、最初の引数 */
export const SERVER: [string, ...string[]] = bin === undefined ? ["node", "src/server/cli.ts"] : [node, bin];

/** check、ddl、compare、alter を動かすコマンドと、最初の引数 */
export const CLI: [string, ...string[]] = bin === undefined ? ["node", "src/cli/main.ts"] : [node, bin];
