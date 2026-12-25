// モデルファイルの読み書き。書きかけで壊さず、他での変更も上書きしない。
import { createHash, randomBytes } from "node:crypto";
import { open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** ファイルの内容から決まる版。ファイルがまだないときは null */
export type Revision = string | null;

export class ConflictError extends Error {
  override name = "ConflictError";
}

const revisionOf = (content: string): string => createHash("sha256").update(content).digest("hex");

const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === "ENOENT";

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
      if (missing(e)) return null;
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
    try {
      const handle = await open(temporary, "wx", mode);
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
    }
    return revision;
  }
}
