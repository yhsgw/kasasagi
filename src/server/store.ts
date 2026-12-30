// モデルファイルの読み書き。書きかけで壊さず、他での変更も上書きしない。
import { createHash, randomBytes } from "node:crypto";
import { constants, rmSync, type Stats, statSync } from "node:fs";
import { type FileHandle, link, lstat, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ModelFileError } from "../core/file.ts";
import { type Message, message, TextError } from "../i18n/message.ts";
import { createForNow } from "./cleanup.ts";

/** ファイルの内容から決まる版。ファイルがまだないときは null */
export type Revision = string | null;

export class ConflictError extends TextError {
  override name = "ConflictError";
}

const revisionOf = (content: string | Buffer): string => createHash("sha256").update(content).digest("hex");

/** ファイルを扱えなかった理由のうち、利用者が直せるもの */
const REASONS: Record<string, Message> = {
  EACCES: message("server.noPermission"),
  EPERM: message("server.noPermission"),
  EROFS: message("server.readOnlyDisk"),
  ENOSPC: message("server.diskFull"),
  EDQUOT: message("server.quota"),
  ENAMETOOLONG: message("server.longName"),
};
export function fileProblem(e: unknown): Message | undefined {
  const code = codeOf(e);
  const reason = code === undefined ? undefined : REASONS[code];
  return reason && message("server.fileFailed", { reason, code: code as string });
}

export const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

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
      throw new ModelFileError(message("server.linkMissing", { file: basename(path) }));
    if (codeOf(e) === "ELOOP") throw new ModelFileError(message("server.linkLoop", { file: basename(path) }));
    throw e;
  });
}

/** 保存の途中に、同じフォルダに置く一時ファイルの名前 */
export const temporaryNameOf = (name: string): string => `.${name}.${randomBytes(6).toString("hex")}.tmp`;

/** 置き換える前のファイルと、同じ権限とグループにする。作るときの権限からは、umask の分が引かれている */
async function keepPermissions(handle: FileHandle, before: Stats): Promise<void> {
  let mode = before.mode & 0o777;
  const { uid, gid } = await handle.stat();
  if (gid !== before.gid) {
    const kept = await handle.chown(uid, before.gid).then(
      () => true,
      () => false,
    );
    // 引き継げなければ、関係のないグループに、ほかの人より広い権限を渡さない
    if (!kept) mode &= 0o707 | ((mode & 0o007) << 3);
  }
  await handle.chmod(mode).catch((e) => {
    // 権限を持たないディスク
    if (!["EPERM", "ENOTSUP", "ENOSYS"].includes(codeOf(e) ?? "")) throw e;
  });
}

/** まだないファイルを置く。確かめたあとに、ほかで同じ名前のファイルができていたら、上書きしない */
async function placeNew(temporary: string, target: string): Promise<void> {
  const whyNot = (e: unknown) =>
    codeOf(e) === "EEXIST" ? new ConflictError(message("server.fileExists")) : e;
  try {
    await link(temporary, target);
  } catch (e) {
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(codeOf(e) ?? "")) throw whyNot(e);
    // ハードリンクを使えないディスク。空のファイルで名前を取ってから、置き換える
    let cleaned: () => void;
    try {
      // 置き換える前に止められたら、空のファイルを残さない
      cleaned = createForNow(target, 0o644, () => {
        if (statSync(target).size === 0) rmSync(target);
      });
    } catch (problem) {
      throw whyNot(problem);
    }
    try {
      await rename(temporary, target);
    } catch (problem) {
      await rm(target, { force: true });
      throw problem;
    } finally {
      cleaned();
    }
    return;
  }
  await rm(temporary);
}

export class ModelStore {
  readonly path: string;
  private queue: Promise<unknown> = Promise.resolve();
  /** 最後に版をたずねられたときの中身 */
  private asked: { content: Buffer; revision: string } | undefined;

  constructor(path: string) {
    this.path = path;
  }

  get fileName(): string {
    return basename(this.path);
  }

  /** ファイルのある場所を work に渡す。画面から使うものでは、場所を確かめてから渡す(folder.ts) */
  protected hold<T>(work: (path: string) => Promise<T>): Promise<T> {
    return work(this.path);
  }

  /** ファイルがなければ undefined */
  protected async load(path: string): Promise<Buffer | undefined> {
    try {
      return await readFile(path);
    } catch (e) {
      if (codeOf(e) !== "ENOENT" && codeOf(e) !== "ELOOP") throw e;
      await followLinks(path);
      if (codeOf(e) === "ENOENT") return undefined;
      throw e;
    }
  }

  /** 置き換えるファイル。シンボリックリンクなら、リンクではなく指している先 */
  protected target(path: string): Promise<string> {
    return realpath(path);
  }

  read(): Promise<{ text: string; revision: string } | null> {
    return this.hold((path) => this.current(path));
  }

  /**
   * 版だけを返す。繰り返したずねられるので、中身が前と同じなら計算し直さない。
   * 更新日時は、続けて書かれると変わらないことがあるので、使わない
   */
  revision(): Promise<Revision> {
    return this.hold(async (path) => {
      const content = await this.load(path);
      if (content === undefined) return null;
      if (!this.asked?.content.equals(content)) this.asked = { content, revision: revisionOf(content) };
      return this.asked.revision;
    });
  }

  /** 文字にする前の中身と、その版 */
  readContent(): Promise<{ content: Buffer; revision: string } | null> {
    return this.hold(async (path) => {
      const content = await this.load(path);
      return content === undefined ? null : { content, revision: revisionOf(content) };
    });
  }

  private async current(path: string): Promise<{ text: string; revision: string } | null> {
    const content = await this.load(path);
    return content === undefined ? null : { text: content.toString("utf8"), revision: revisionOf(content) };
  }

  /** base は、編集を始めたときの版。今のファイルと違えば ConflictError を投げる */
  write(text: string, base: Revision): Promise<string> {
    const run = this.queue.then(() => this.hold((path) => this.replace(path, text, base)));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async replace(path: string, text: string, base: Revision): Promise<string> {
    const current = await this.current(path);
    if ((current?.revision ?? null) !== base) {
      throw new ConflictError(message("server.fileChanged"));
    }
    const revision = revisionOf(text);
    if (current?.revision === revision) return revision;

    const target = current ? await this.target(path) : path;
    const before = current ? await stat(target) : undefined;
    const temporary = join(dirname(target), temporaryNameOf(basename(target)));
    const cleaned = createForNow(temporary, before ? 0o600 : 0o644);
    try {
      const handle = await open(temporary, constants.O_RDWR | constants.O_NOFOLLOW);
      try {
        await handle.writeFile(text, "utf8");
        if (before) await keepPermissions(handle, before);
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (before) await rename(temporary, target);
      else await placeNew(temporary, target);
    } catch (e) {
      await rm(temporary, { force: true });
      throw e;
    } finally {
      cleaned();
    }
    return revision;
  }
}
