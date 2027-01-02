// モデルファイルの読み書き。書きかけで壊さず、他での変更も上書きしない。
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
} from "node:fs";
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

const changed = () => new ConflictError(message("server.fileChanged"));

/** 中身が content と同じ、普通のファイルか。リンクはたどらない */
function holds(path: string, content: Buffer): boolean {
  let opened: number;
  try {
    // O_NONBLOCK は、名前付きパイプなどを開いて止まらないため
    opened = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return false;
  }
  try {
    const found = fstatSync(opened);
    return found.isFile() && found.size === content.length && readFileSync(opened).equals(content);
  } catch {
    return false;
  } finally {
    closeSync(opened);
  }
}

/**
 * 中身が known のままのときだけ、target を temporary で置き換える。ほかで変わっていたら、その内容を残して ConflictError を投げる。
 *
 * 確かめてから置き換えるまでの間に書かれても失わないよう、元のファイルを別の名前でも指しておき、置き換えたあとにもう一度確かめる。
 * 戻すときは、中身の写しではなく、元のファイルそのものに戻す。書いている途中のプログラムも、続きをそこに書ける。
 * 待たずに続けて行うので、途中で止める合図の処理は入らない。
 *
 * 防げないものは 2 つある。どちらも、確かめるときには、元のファイルの中身が変わっていないので、気づけない。
 * - 別の名前で指してから置き換えるまでのごく短い間に、ほかのプログラムが、別のファイルに書いて置き換えたとき
 * - ほかのプログラムが、置き換える前に元のファイルを開き、最後に確かめたあとで書いたとき
 * ハードリンクを使えなければ、直前に確かめるだけになり、そのあとに書かれたものには、どの書き方でも気づけない
 */
function replaceKnown(temporary: string, target: string, known: Buffer, text: string): void {
  if (!holds(target, known)) throw changed();
  const kept = join(dirname(target), temporaryNameOf(basename(target)));
  try {
    linkSync(target, kept);
  } catch (e) {
    if (codeOf(e) === "ENOENT") throw changed();
    renameSync(temporary, target);
    return;
  }
  try {
    renameSync(temporary, target);
  } catch (e) {
    rmSync(kept, { force: true });
    throw e;
  }
  const isKnown = holds(kept, known);
  // そのあとで、また書き換えられていれば、新しいほうを残す。戻せなければ、kept を消さずに残す
  if (!isKnown && holds(target, Buffer.from(text))) renameSync(kept, target);
  rmSync(kept, { force: true });
  if (!isKnown) throw changed();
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
    return this.hold(async (path) => {
      const content = await this.load(path);
      return content === undefined ? null : { text: content.toString("utf8"), revision: revisionOf(content) };
    });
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

  /** base は、編集を始めたときの版。今のファイルと違えば ConflictError を投げる */
  write(text: string, base: Revision): Promise<string> {
    const run = this.queue.then(() => this.hold((path) => this.replace(path, text, base)));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** 版が base のままなら消す。今のファイルと違えば ConflictError を投げる */
  remove(base: string): Promise<void> {
    const run = this.queue.then(() =>
      this.hold(async (path) => {
        const known = await this.load(path);
        if (!known || revisionOf(known) !== base) throw changed();
        await rm(path);
      }),
    );
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async replace(path: string, text: string, base: Revision): Promise<string> {
    const known = await this.load(path);
    const current = known && revisionOf(known);
    if ((current ?? null) !== base) throw changed();
    const revision = revisionOf(text);
    if (current === revision) return revision;

    const gone = (e: unknown) => {
      throw codeOf(e) === "ENOENT" ? changed() : e;
    };
    const target = known ? await this.target(path).catch(gone) : path;
    const before = known && (await stat(target).catch(gone));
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
      if (known) replaceKnown(temporary, target, known, text);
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
