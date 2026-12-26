#!/usr/bin/env node
// check、ddl、compare、alter の入り口。Node.js は、思わぬ失敗のときに 1 で終わる。
// 1 は「違いがある」の意味なので、どこで失敗しても 2 になるようにする。
process.on("uncaughtException", (e) => {
  // 失敗の中身には、接続先などが含まれることがある
  process.stderr.write(`思わぬ失敗で終わりました(${e.name})\n`);
  process.exit(2);
});
process.stdout.on("error", () => process.exit(2));

const { cleanOnSignal } = await import("../server/cleanup.ts");
cleanOnSignal();
const { run } = await import("./command.ts");
process.exitCode = await run(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});

export {};
