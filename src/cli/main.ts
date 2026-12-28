#!/usr/bin/env node
// check、ddl、compare、alter の入り口。Node.js は、思わぬ失敗のときに 1 で終わる。
// 1 は「違いがある」の意味なので、どこで失敗しても 2 になるようにする。訳も、そのあとで読み込む。
// 訳を読む前に失敗したときは、種類だけを出す。
let unexpected = (name: string): string => `kasasagi: ${name}`;
process.on("uncaughtException", (e) => {
  // 失敗の中身には、接続先などが含まれることがある
  process.stderr.write(`${unexpected(e.name)}\n`);
  process.exit(2);
});
process.stdout.on("error", () => process.exit(2));

const { LANGUAGE } = await import("../i18n/languages.ts");
const { translator } = await import("../i18n/message.ts");
unexpected = (code) => translator(LANGUAGE)("cli.unexpected", { code });
const { cleanOnSignal } = await import("../server/cleanup.ts");
cleanOnSignal();
const { run } = await import("./command.ts");
process.exitCode = await run(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});

export {};
