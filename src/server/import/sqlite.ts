// SQLite の DB のファイルと .sql を読む。利用者が選んだファイルは信頼できないので、
// 権限を絞った別のプロセス(sqlite-reader.ts)で開き、時間と大きさに上限を付ける。
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SqliteDefinition } from "../../core/dialects/sqlite/catalog.ts";
import { onExit } from "../cleanup.ts";
import { ImportError } from "./connection.ts";

const TIMEOUT = 20_000;
const MAX_OUTPUT = 64 * 1024 * 1024;
const READER = fileURLToPath(new URL("./sqlite-reader.ts", import.meta.url));
const CORE = fileURLToPath(new URL("../../core/", import.meta.url));

const startsWith = (data: Buffer, magic: Buffer) => data.subarray(0, magic.length).equals(magic);
const isDatabase = (data: Buffer) => startsWith(data, Buffer.from("SQLite format 3\0"));
const isWal = (data: Buffer) => data.length >= 4 && (data.readUInt32BE(0) | 1) === 0x377f0683;
const usesWal = (data: Buffer) => data[18] === 2 || data[19] === 2;

export async function readSqlite(files: readonly File[]): Promise<SqliteDefinition> {
  const contents = await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer())));
  const databases = contents.filter(isDatabase);
  const wal = contents.find(isWal);
  const [database] = databases;
  if (databases.length > 1) throw new ImportError("DB のファイルは 1 つだけ選んでください");
  if (!database && wal) throw new ImportError("-wal のファイルは、DB のファイルと一緒に選んでください");
  if (database && contents.length > (wal ? 2 : 1)) {
    throw new ImportError("DB のファイルと .sql は、別々に取り込んでください");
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
        kind: "WAL",
        name: "反映前の変更",
        detail:
          "この DB は WAL 形式です。名前が -wal で終わるファイルが同じ場所にあれば、まだ反映されていない変更が入っているので、一緒に選んで取り込み直してください",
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
      // 渡したファイル以外の読み書き、別のプログラムの起動、通信ができないようにする
      "--permission",
      `--allow-fs-read=${READER}`,
      `--allow-fs-read=${CORE}*`,
      `--allow-fs-read=${dir}/*`,
      `--allow-fs-write=${dir}/*`,
      "--max-old-space-size=512",
      READER,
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
      if (size > MAX_OUTPUT) reject(new ImportError("定義が大きすぎます"));
      else if (signal !== null) reject(new ImportError("時間内に読み終わりませんでした"));
      else if (code !== 0) reject(new ImportError("SQLite のファイルとして読めませんでした"));
      else {
        const result = JSON.parse(Buffer.concat(chunks).toString()) as SqliteDefinition & { error?: string };
        if (result.error === undefined) resolve(result);
        else reject(new ImportError(result.error));
      }
    });
  });
}
