// モデルファイルの読み書き。書きかけで壊さず、他での変更も上書きしない。
import { createHash, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { lstat, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ModelFileError } from "../core/file.ts";
import { onExit } from "./cleanup.ts";

/** ファイルの内容から決まる版。ファイルがまだないときは null */
export type Revision = string | null;

export class ConflictError extends Error {
  override name = "ConflictError";
}

const revisionOf = (content: string): string => createHash("sha256").update(content).digest("hex");

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

/**
 * シンボリックリンクなら、指している先を返す。
 * 先のないリンクは、「ファイルがない」のとは別に扱う。同じにすると、保存でリンクを普通のファイルに置き換えてしまう
 */
export async function followLinks(path: string): Promise<string> {
  const link = await lstat(path).catch((e) => {
    if (codeOf(e) === "ENOENT") return undefined;
    throw e;
  });
  if (!link?.isSymbolicLink()) return path;
  return realpath(path).catch((e) => {
    if (codeOf(e) === "ENOENT")
      throw new ModelFileError(`リンクの先のファイルがありません: ${basename(path)}`);
    if (codeOf(e) === "ELOOP") throw new ModelFileError(`リンクが循環しています: ${basename(path)}`);
    throw e;
  });
}

export class ModelStore {
  readonly path: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
  }

  get fileName(): string {
    return basename(this.path);
  }

  async read(): Promise<{ text: string; revision: string } | null> {
    try {
      const text = await readFile(this.path, "utf8");
      return { text, revision: revisionOf(text) };
    } catch (e) {
      if (codeOf(e) !== "ENOENT" && codeOf(e) !== "ELOOP") throw e;
      await followLinks(this.path);
      if (codeOf(e) === "ENOENT") return null;
      throw e;
    }
  }

  /** base は、編集を始めたときの版。今のファイルと違えば ConflictError を投げる */
  write(text: string, base: Revision): Promise<string> {
    const run = this.queue.then(() => this.replace(text, base));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async replace(text: string, base: Revision): Promise<string> {
    const current = await this.read();
    if ((current?.revision ?? null) !== base) {
      throw new ConflictError("ファイルが、開いたあとに変更されています");
    }
    const revision = revisionOf(text);
    if (current?.revision === revision) return revision;

    // シンボリックリンクなら、リンクではなく指している先を置き換える
    const target = current ? await realpath(this.path) : this.path;
    const mode = current ? (await stat(target)).mode & 0o777 : 0o644;
    const temporary = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
    const handle = await open(temporary, "wx", mode);
    const cleaned = onExit(() => rmSync(temporary, { force: true }));
    try {
      try {
        await handle.writeFile(text, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, target);
    } catch (e) {
      await rm(temporary, { force: true });
      throw e;
    } finally {
      cleaned();
    }
    return revision;
  }
}
