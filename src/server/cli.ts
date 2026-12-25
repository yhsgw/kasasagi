#!/usr/bin/env node
// 起動用のコマンド。kasasagi <ファイル.kasasagi.json>
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { ModelStore } from "./store.ts";

const USAGE = `使い方: kasasagi <ファイル.kasasagi.json> [--port 5178] [--host 127.0.0.1]

  ファイルがなければ、空のモデルから始める(保存したときに作る)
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
        port: { type: "string", default: "5178" },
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
const path = resolve(file);
if (!existsSync(dirname(path))) exit(`フォルダがありません: ${dirname(file)}`);
if (existsSync(path) && !statSync(path).isFile()) exit(`ファイルではありません: ${file}`);

const port = portNumber(values.port);
const publicPort = portNumber(values["public-port"] ?? values.port);
const webRoot = fileURLToPath(new URL("../../dist", import.meta.url));
if (!values["api-only"] && !existsSync(webRoot)) exit("画面がビルドされていません。先にビルドしてください");

const token = randomBytes(24).toString("base64url");
const app = createApp({
  store: new ModelStore(path),
  token,
  publicPort,
  ...(values["api-only"] ? {} : { webRoot }),
});

const server = serve({ fetch: app.fetch, hostname: values.host, port }, () => {
  console.log(`ブラウザで開いてください: http://127.0.0.1:${publicPort}/#token=${token}`);
  console.log("終了するには Ctrl+C を押します");
});
server.on("error", (e: NodeJS.ErrnoException) => {
  exit(e.code === "EADDRINUSE" ? `ポート ${port} は使われています。--port で変えてください` : e.message);
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
