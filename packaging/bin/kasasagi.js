#!/usr/bin/env node
// 配布用のパッケージの入り口。Node.js の版を確かめてから、画面かコマンドを動かす。
// 古い Node.js でも、文法のエラーにならずに理由を出せるよう、このファイルでは古い書き方だけを使う。
// 新しい書き方(import() など)は、確かめたあとで読み込む ../lib/start.cjs に置く。

var version = process.versions.node;
var numbers = version.split(".");
var major = Number(numbers[0]);
var minor = Number(numbers[1]);
// 24.15 より前は、SQLite のファイルを読むときの大きさの上限が効かない
var supported = (major === 24 && minor >= 15) || major === 26;

var args = process.argv.slice(2);
var commands = ["check", "ddl", "compare", "alter", "format", "show", "import", "guide"];
var isCommand = commands.indexOf(args[0]) >= 0;
var end = args.indexOf("--");
var options = end < 0 ? args : args.slice(0, end);

if (!supported) {
  console.error("kasasagi を動かすには、Node.js 24.15 以上の 24 系か、26 系が必要です");
  console.error(["今の版は ", version, " です"].join(""));
  // 訳のファイルを読む前なので、言語を選ばず、並べて出す
  console.error("kasasagi requires Node.js 24 (24.15 or later) or 26");
  console.error(["The current version is ", version].join(""));
  // 1 は「違いがある」の意味なので、2 で終わる
  process.exitCode = 2;
} else if (!isCommand && options.indexOf("--version") >= 0) {
  console.log(require("../package.json").version);
} else {
  require("../lib/start.cjs")(isCommand ? "command" : "server");
}
