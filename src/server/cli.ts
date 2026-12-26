#!/usr/bin/env node
// 起動用のコマンド。kasasagi <ファイル.kasasagi.json>
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createAdaptorServer } from "@hono/node-server";
import { DATABASES, isDatabase } from "../core/model.ts";
import { createApp } from "./app.ts";
import { browserCommand, openBrowser } from "./browser.ts";
import { followLinks, ModelStore } from "./store.ts";
import { Ticket } from "./ticket.ts";

/** --port を省いたときに、順に試す番号。ブラウザは表示の設定をポートごとに覚えるので、同じ番号から始める */
const FIRST_PORT = 5178;
const LAST_PORT = 5197;

const USAGE = `使い方: kasasagi <ファイル.kasasagi.json> [--database <種類>] [--port <番号>] [--no-open] [--host 127.0.0.1]

  ファイルがなければ、空のモデルから始める(保存したときに作る)
  --database は、新しいモデルの DB の種類(${DATABASES.join("、")})。省くと画面で選ぶ
  --port は、使うポート。省くと、${FIRST_PORT} から順に、空いている番号を使う
  --no-open は、ブラウザを自動で開かない
  --host を広げても、受け付けるのは 127.0.0.1 と localhost 宛ての要求だけ`;

function exit(message: string): never {
  console.error(message);
  process.exit(2);
}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        database: { type: "string" },
        port: { type: "string" },
        "no-open": { type: "boolean", default: false },
        "public-port": { type: "string" },
        host: { type: "string", default: "127.0.0.1" },
        "api-only": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (e) {
    return exit(`${(e as Error).message}\n\n${USAGE}`);
  }
}

function portNumber(text: string): number {
  const n = Number(text);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : exit(`ポート番号が正しくありません: ${text}`);
}

const { values, positionals } = readArgs();
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
const [file] = positionals;
if (file === undefined || positionals.length !== 1) exit(USAGE);
if (!file.endsWith(".kasasagi.json")) exit("ファイル名は .kasasagi.json で終わるようにしてください");
if (!existsSync(dirname(resolve(file)))) exit(`フォルダがありません: ${dirname(file)}`);
// リンクは初めにたどり、本当のファイルを扱う。確認済みの記録も、本当のファイルの隣に置く
const path = await followLinks(resolve(file)).catch((e: Error) => exit(e.message));
if (!path.endsWith(".kasasagi.json"))
  exit("リンクの先のファイルの名前も .kasasagi.json で終わるようにしてください");
if (existsSync(path) && !statSync(path).isFile()) exit(`ファイルではありません: ${file}`);

const database =
  values.database === undefined || isDatabase(values.database)
    ? values.database
    : exit(`--database に使える値は ${DATABASES.join("、")} です`);

const webRoot = fileURLToPath(new URL("../../dist", import.meta.url));
if (!values["api-only"] && !existsSync(webRoot)) exit("画面がビルドされていません。先にビルドしてください");

// コンテナで動かすときは、起動スクリプトがブラウザを開き、合言葉も作る。値は、ほかの利用者から見えない環境変数で受け取る
const given = process.env.KASASAGI_CODE;
delete process.env.KASASAGI_CODE;
const onTerminal = process.stdin.isTTY && process.stdout.isTTY;
const browser =
  values["no-open"] || given || !onTerminal ? undefined : browserCommand(process.platform, process.env);
const code = given || (browser && randomBytes(24).toString("base64url"));
const token = randomBytes(24).toString("base64url");
const store = new ModelStore(path);

/** 待ち受けを始める。番号が使われていれば undefined を返す */
async function listen(port: number, publicPort: number) {
  const app = createApp({
    store,
    token,
    ticket: code ? new Ticket(code) : undefined,
    publicPort,
    database,
    ...(values["api-only"] ? {} : { webRoot }),
  });
  const server = createAdaptorServer({ fetch: app.fetch });
  const problem = await new Promise<NodeJS.ErrnoException | undefined>((done) => {
    server.once("error", done);
    server.listen(port, values.host, () => done(undefined));
  });
  if (problem?.code === "EADDRINUSE") return undefined;
  if (problem) exit(problem.message);
  return { server, publicPort };
}

async function start() {
  if (values.port !== undefined) {
    const port = portNumber(values.port);
    const publicPort = portNumber(values["public-port"] ?? values.port);
    return (
      (await listen(port, publicPort)) ?? exit(`ポート ${port} は使われています。--port で変えてください`)
    );
  }
  for (let port = FIRST_PORT; port <= LAST_PORT; port++) {
    const started = await listen(port, port);
    if (started) return started;
  }
  return exit(
    `ポート ${FIRST_PORT} から ${LAST_PORT} まで、すべて使われています。--port で、空いている番号を指定してください`,
  );
}

const { server, publicPort } = await start();
const origin = `http://127.0.0.1:${publicPort}`;
const url = `${origin}/#token=${token}`;
console.log(
  code
    ? `ブラウザを開きます。開かないときは、この URL を開いてください: ${url}`
    : `ブラウザで開いてください: ${url}`,
);
if (browser) openBrowser(browser, `${origin}/#code=${code}`);
else if (onTerminal && !given && process.env.SSH_CONNECTION) {
  console.log(
    `SSH でつないでいるときは、接続元の PC で先に ssh -L ${publicPort}:127.0.0.1:${publicPort} <接続先> を実行します`,
  );
}
console.log("終了するには Ctrl+C を押します");

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
