#!/usr/bin/env node
// check、ddl、compare、alter、format、show、import、guide の入り口。Node.js は、思わぬ失敗のときに 1 で終わる。
// 1 は「違いがある」の意味なので、どこで失敗しても 2 になるようにする。訳も、そのあとで読み込む。
// 訳を読む前に失敗したときは、種類だけを出す。
let unexpected = (name: string): string => `kasasagi: ${name}`;
process.on("uncaughtException", (e) => {
  // 失敗の中身には、接続先などが含まれることがある
  process.stderr.write(`${unexpected(e.name)}\n`);
  process.exit(2);
});
process.stdout.on("error", () => process.exit(2));

const { cleanOnSignal } = await import("../server/cleanup.ts");
cleanOnSignal();
const { run, unexpectedFailure } = await import("./command.ts");
unexpected = unexpectedFailure;
let finished = false;
// 終わらない待ちが残ると、Node.js は、することがなくなったところで黙って終わる。それも失敗として伝える
process.on("beforeExit", () => {
  if (finished) return;
  process.stderr.write(`${unexpected("unfinished")}\n`);
  process.exit(2);
});
// ここで await すると、待ちが残ったときに 13 で終わるので、使わない
void run(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
}).then((code) => {
  finished = true;
  process.exitCode = code;
});

export {};
