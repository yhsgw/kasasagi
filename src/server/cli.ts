#!/usr/bin/env node
// 起動用のコマンド。kasasagi <ファイル.kasasagi.json>
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createAdaptorServer } from "@hono/node-server";
import { safeLine } from "../core/compare/safe-text.ts";
import { ModelFileError } from "../core/file.ts";
import { DATABASES, isDatabase } from "../core/model.ts";
import { LANGUAGES } from "../i18n/languages.ts";
import { message, type Text, translator } from "../i18n/message.ts";
import { createApp } from "./app.ts";
import {
  hasSecret,
  LOCAL_DB_IGNORED,
  SECRET_REFUSED,
  takeLanguage,
  WRONG_LANGUAGE,
  wrongOption,
} from "./arguments.ts";
import { browserCommand, openBrowser } from "./browser.ts";
import { SUFFIX } from "./new-name.ts";
import { Places } from "./places.ts";
import { stateFolder } from "./private-file.ts";
import { COMMAND, PACKAGED, WEB_ROOT } from "./program.ts";
import { Recent, recentPath } from "./recent.ts";
import { followLinks } from "./store.ts";
import { Ticket } from "./ticket.ts";
import { FolderShelf, MemoryShelf, Unsaved } from "./unsaved.ts";

/** --port を省いたときに、順に試す番号。ブラウザは表示の設定をポートごとに覚えるので、同じ番号から始める */
const FIRST_PORT = 5178;
const LAST_PORT = 5197;

const chosen = takeLanguage(process.argv.slice(2));
const t = translator(chosen.language);
const USAGE = [
  t("start.usage", { command: COMMAND, databases: DATABASES, port: FIRST_PORT }),
  ...(PACKAGED ? [t("start.usageVersion")] : []),
  t("start.usageCommands", { command: COMMAND, languages: LANGUAGES }),
].join("\n");

/** 起動スクリプトと開発サーバーだけが使う指定。待ち受ける範囲を広げるものもあるので、パッケージでは受け取らない */
const INTERNAL = ["public-port", "prefix", "home", "range", "only", "host", "api-only"] as const;

/** 1 行で出す。渡された名前の中の改行や端末への命令は、見える形に直す */
const report = (text: Text) => console.error(safeLine(t.say(text)));
/** 理由を 1 行ずつ出して終わる */
function exit(...reasons: Text[]): never {
  for (const reason of reasons) report(reason);
  process.exit(2);
}
const misused = (reason: Text): never => exit(reason, "", ...USAGE.split("\n"));

function readArgs() {
  if (hasSecret(process.argv.slice(2))) exit(SECRET_REFUSED);
  if (chosen.wrong) exit(WRONG_LANGUAGE);
  try {
    const given = parseArgs({
      args: chosen.rest,
      tokens: true,
      allowPositionals: true,
      options: {
        database: { type: "string" },
        port: { type: "string" },
        "no-open": { type: "boolean", default: false },
        // コンテナ用の指定。同じ書き方のスクリプトがそのまま動くよう、受け取って何もしない
        "local-db": { type: "boolean", default: false },
        "public-port": { type: "string" },
        // 起動スクリプトが、コンテナの中で動かすときに使う。ホストの場所の前に付く部分と、~ と短く書く場所、
        // 一覧に出さない範囲、フォルダの中を見せないファイル
        prefix: { type: "string" },
        home: { type: "string" },
        range: { type: "string", multiple: true, default: [] },
        only: { type: "string", multiple: true, default: [] },
        host: { type: "string", default: "127.0.0.1" },
        "api-only": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    const internal = given.tokens.find(
      (t) => t.kind === "option" && (INTERNAL as readonly string[]).includes(t.name),
    );
    if (PACKAGED && internal?.kind === "option") {
      return misused(message("cli.wrongOptionName", { option: internal.rawName }));
    }
    return given;
  } catch (e) {
    return misused(wrongOption(e));
  }
}

function portNumber(text: string): number {
  const n = Number(text);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : exit(message("start.badPort", { port: text }));
}

const { values, positionals } = readArgs();
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
const database =
  values.database === undefined || isDatabase(values.database)
    ? values.database
    : exit(message("cli.choices", { option: "--database", values: DATABASES }));

const onTerminal = process.stdin.isTTY && process.stdout.isTTY;
// 端末がなければ、止める人がいないので、省いたままでは起動しない
if (positionals.length === 0 && !onTerminal) exit(...USAGE.split("\n"));

/** 正しくないものがあれば、起動せずに、理由をすべて出す */
async function readPlaces(names: readonly string[]): Promise<Places> {
  const { prefix, home } = values;
  const places = prefix === undefined ? await Places.withHome(homedir()) : new Places({ prefix, home });
  // コンテナの中には、残す場所がなく、渡したフォルダのほかは開けない
  const kept = prefix === undefined ? recentPath(process.platform, process.env, homedir()) : undefined;
  if (kept !== undefined) places.recent = new Recent(kept);
  const problems: Text[] = [];
  const suffix = SUFFIX;
  for (const name of names) {
    const path = resolve(name);
    const place = prefix === undefined ? name : places.placeOf(path);
    try {
      const at = statSync(path, { throwIfNoEntry: false });
      if (at?.isDirectory()) await places.addFolder(path);
      else if (!path.endsWith(SUFFIX)) {
        problems.push(message(at ? "start.modelName" : "start.noFolderOrFile", { suffix, place }));
      } else if (!existsSync(dirname(path)))
        problems.push(message("start.noFolder", { place: dirname(place) }));
      else if (!(await followLinks(path)).endsWith(SUFFIX)) {
        problems.push(message("start.linkName", { suffix, place }));
      } else if (at && !at.isFile()) problems.push(message("server.notFile", { file: place }));
      else await places.addFile(path, { database, alone: values.only.includes(name) });
    } catch (e) {
      // 循環するリンクは、statSync が先に断る。Node.js の文には、コンテナの中の場所が入るので使わない
      const reason = await followLinks(path).then(
        () => undefined,
        (found: unknown) => (found instanceof ModelFileError ? found.text : undefined),
      );
      const code = (e as NodeJS.ErrnoException).code ?? message("start.unknownReason");
      problems.push(reason ?? message("start.cannotOpen", { code, place }));
    }
  }
  for (const folder of values.range) await places.allow(folder);
  return problems.length > 0 ? exit(...problems) : places;
}
const places = await readPlaces(positionals.length > 0 ? positionals : ["."]);

/** 保存していない編集の控え。コンテナの中には残す場所がないので、動いている間だけ、メモリに置く */
function keepUnsaved(): Unsaved | undefined {
  if (process.env.KASASAGI_NO_UNSAVED) return undefined;
  if (places.isContainer) return new Unsaved(new MemoryShelf());
  const folder = stateFolder(process.platform, process.env, homedir());
  return new Unsaved(new FolderShelf(folder && join(folder, "unsaved")));
}
const unsaved = keepUnsaved();
void unsaved?.expire();

if (!values["api-only"] && !existsSync(WEB_ROOT)) exit(message("start.notBuilt"));
if (values["local-db"]) report(LOCAL_DB_IGNORED);
if (PACKAGED && process.getuid?.() === 0) {
  console.error(t("start.root"));
}

// コンテナで動かすときは、起動スクリプトがブラウザを開き、合言葉も作る。値は、ほかの利用者から見えない環境変数で受け取る
const given = process.env.KASASAGI_CODE;
delete process.env.KASASAGI_CODE;
const browser =
  values["no-open"] || given || !onTerminal ? undefined : browserCommand(process.platform, process.env);
const code = given || (browser && randomBytes(24).toString("base64url"));
const token = randomBytes(24).toString("base64url");

/** 待ち受けを始める。番号が使われていれば undefined を返す */
async function listen(port: number, publicPort: number) {
  const app = createApp({
    places,
    token,
    ticket: code ? new Ticket(code) : undefined,
    publicPort,
    unsaved,
    log: report,
    ...(values["api-only"] ? {} : { webRoot: WEB_ROOT }),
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
    return (await listen(port, publicPort)) ?? exit(message("start.portUsed", { port }));
  }
  for (let port = FIRST_PORT; port <= LAST_PORT; port++) {
    const started = await listen(port, port);
    if (started) return started;
  }
  return exit(message("start.portsUsed", { first: FIRST_PORT, last: LAST_PORT }));
}

const { server, publicPort } = await start();
const origin = `http://127.0.0.1:${publicPort}`;
const url = `${origin}/#token=${token}`;
console.log(t(code ? "start.opening" : "start.open", { url }));
if (browser) openBrowser(browser, `${origin}/#code=${code}`);
else if (onTerminal && !given && process.env.SSH_CONNECTION) {
  console.log(t("start.ssh", { port: publicPort }));
}
console.log(t("start.stop"));

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
