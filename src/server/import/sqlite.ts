// SQLite の DB のファイルと .sql を読む。利用者が選んだファイルは信頼できないので、
// 権限を絞った別のプロセス(sqlite-reader.ts)で開き、時間と大きさに上限を付ける。
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SqliteDefinition } from "../../core/dialects/sqlite/catalog.ts";
import { message, type Text } from "../../i18n/message.ts";
import { onExit } from "../cleanup.ts";
import { SQLITE_READER, SQLITE_READER_FILES } from "../program.ts";
import { ImportError } from "./connection.ts";
import type { ReadFailure } from "./sqlite-reader.ts";

const TIMEOUT = 20_000;
const MAX_OUTPUT = 64 * 1024 * 1024;

const startsWith = (data: Buffer, magic: Buffer) => data.subarray(0, magic.length).equals(magic);
const isDatabase = (data: Buffer) => startsWith(data, Buffer.from("SQLite format 3\0"));
const isWal = (data: Buffer) => data.length >= 4 && (data.readUInt32BE(0) | 1) === 0x377f0683;
const usesWal = (data: Buffer) => data[18] === 2 || data[19] === 2;

export async function readSqlite(files: readonly File[]): Promise<SqliteDefinition> {
  const contents = await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer())));
  const databases = contents.filter(isDatabase);
  const wal = contents.find(isWal);
  const [database] = databases;
  if (databases.length > 1) throw new ImportError(message("source.sqliteOneFile"));
  if (!database && wal) throw new ImportError(message("source.sqliteWalAlone"));
  if (database && contents.length > (wal ? 2 : 1)) {
    throw new ImportError(message("source.sqliteMixed"));
  }
  // 作ってから登録するまでの間に終わると残るので、待たずに続けて行う
  const dir = mkdtempSync(join(tmpdir(), "kasasagi-sqlite-"));
  const cleaned = onExit(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  try {
    if (!database) {
      await writeFile(join(dir, "sql"), Buffer.concat(contents.flatMap((c) => [c, Buffer.from("\n;\n")])));
      return await read("sql", dir);
    }
    await writeFile(join(dir, "db"), database);
    if (wal) await writeFile(join(dir, "db-wal"), wal);
    const found = await read("db", dir);
    if (usesWal(database) && !wal) {
      found.notes.push({
        code: "wal",
        name: "",
        detail: { code: "unappliedChanges" },
      });
    }
    return found;
  } finally {
    await rm(dir, { recursive: true, force: true });
    cleaned();
  }
}

function read(kind: "db" | "sql", dir: string): Promise<SqliteDefinition> {
  const child = spawn(
    process.execPath,
    [
      // 渡したファイル以外の読み書きと、別のプログラムの起動をできないようにする。Node.js 26 では、通信もできない
      "--permission",
      ...SQLITE_READER_FILES.map((path) => `--allow-fs-read=${path}`),
      `--allow-fs-read=${dir}/*`,
      `--allow-fs-write=${dir}/*`,
      "--max-old-space-size=512",
      SQLITE_READER,
      kind,
      join(dir, kind),
    ],
    { env: {}, stdio: ["ignore", "pipe", "ignore"], timeout: TIMEOUT, killSignal: "SIGKILL" },
  );
  const cleaned = onExit(() => child.kill("SIGKILL"));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      cleaned();
      if (size > MAX_OUTPUT) reject(new ImportError(message("source.tooLarge")));
      else if (signal !== null) reject(new ImportError(message("source.readTimeout")));
      else if (code !== 0) reject(new ImportError(message("source.notSqlite")));
      else {
        const result = JSON.parse(Buffer.concat(chunks).toString()) as SqliteDefinition & {
          error?: ReadFailure;
        };
        if (result.error === undefined) resolve(result);
        else reject(new ImportError(explain(result.error)));
      }
    });
  });
}

/** 別のプロセスから届いた、読めなかった理由 */
function explain({ code, reason = "" }: ReadFailure): Text {
  switch (code) {
    case "noTables":
      return message("source.sqliteNoTables");
    case "badSql":
      return message("source.sqliteBadSql", { reason });
    case "corrupt":
      return message("source.sqliteCorrupt");
    default:
      return reason;
  }
}
