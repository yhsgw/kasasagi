// フォルダを開いたまま、その中だけを読み書きする。場所を確かめてから使うまでの間に、途中のフォルダや
// ファイルをリンクに差し替えられても、確かめた場所の外に届かないようにする。
import { constants } from "node:fs";
import { lstat, open, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ModelFileError } from "../core/file.ts";
import { message } from "../i18n/message.ts";
import { codeOf, ModelStore } from "./store.ts";

/** 大文字と小文字、文字の組み立て方(濁点など)の違いをならした場所 */
export const fold = (path: string): string => path.normalize("NFC").toLowerCase();

const moved = () => new ModelFileError(message("server.folderMoved"));

/**
 * folder は、リンクを含まない本当の場所。work には、開いたフォルダを指す場所を渡す。
 * Linux では、開いたものを直接指せるので、あとから差し替えられても影響を受けない。
 * macOS にはその方法がないので、使う前と後に確かめる。ごく短い間の差し替えは残る
 */
export async function inFolder<T>(folder: string, work: (via: string) => Promise<T>): Promise<T> {
  const handle = await open(
    folder,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((e) => {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(codeOf(e) ?? "")) throw moved();
    throw e;
  });
  try {
    const via = `/proc/self/fd/${handle.fd}`;
    const real = await readlink(via).catch(() => undefined);
    if (real !== undefined) {
      // 大文字と小文字を区別しないディスクでは、つづりだけが違うことがある
      if (real !== folder && !(fold(real) === fold(folder) && (await isSame(folder, via)))) throw moved();
      return await work(via);
    }
    const check = async () => {
      if ((await realpath(folder).catch(() => undefined)) !== folder) throw moved();
    };
    await check();
    const result = await work(folder);
    await check();
    return result;
  } finally {
    await handle.close();
  }
}

async function isSame(folder: string, via: string): Promise<boolean> {
  const [a, b] = await Promise.all([lstat(folder), lstat(`${via}/.`)]);
  return a.dev === b.dev && a.ino === b.ino;
}

/** 決まったフォルダの、決まった名前のファイルだけを読み書きする。リンクはたどらない */
export class FixedStore extends ModelStore {
  protected override hold<T>(work: (path: string) => Promise<T>): Promise<T> {
    return inFolder(dirname(this.path), (via) => work(join(via, basename(this.path))));
  }

  protected override async load(path: string): Promise<string | undefined> {
    // O_NONBLOCK は、名前付きパイプなどを開いて止まらないため
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
      (e) => {
        if (codeOf(e) === "ENOENT") return undefined;
        if (codeOf(e) === "ELOOP") {
          throw new ModelFileError(message("server.becameLink", { file: this.fileName }));
        }
        throw e;
      },
    );
    if (!handle) return undefined;
    try {
      if (!(await handle.stat()).isFile())
        throw new ModelFileError(message("server.notFile", { file: this.fileName }));
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  }

  protected override async target(path: string): Promise<string> {
    return path;
  }
}
