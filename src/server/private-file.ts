// 本人だけが読めるファイルの読み書き。利用者のフォルダに残す記録は、すべてここを通す。
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { createForNow } from "./cleanup.ts";
import { codeOf } from "./store.ts";

/** 記録を置くフォルダ。OS で決められた、状態を置く場所の中。決まらなければ undefined */
export function stateFolder(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  home: string,
): string | undefined {
  if (platform === "win32" || !isAbsolute(home)) return undefined;
  if (platform === "darwin") return join(home, "Library/Application Support/kasasagi");
  // 相対パスの XDG_STATE_HOME は、決まりのとおり無視する
  const given = env.XDG_STATE_HOME ?? "";
  return join(isAbsolute(given) ? given : join(home, ".local/state"), "kasasagi");
}

/** refused は、触ってはいけないもの(リンク、ほかの利用者のもの)。tooLarge は、自分が書いたものではない大きさ */
export type Found = Buffer | "none" | "refused" | "tooLarge";

/** リンクはたどらない。head を渡すと、初めの、その大きさまでだけを読む */
export async function readPrivate(path: string, maxBytes: number, head?: number): Promise<Found> {
  const at = await lstat(path).catch((e) => {
    if (codeOf(e) === "ENOENT") return undefined;
    throw e;
  });
  if (!at) return "none";
  if (!at.isFile() || at.uid !== process.getuid?.()) return "refused";
  if (at.size > maxBytes) return "tooLarge";
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (head === undefined) return await handle.readFile();
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(head), 0, head, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * 書きかけを読まれないよう、別の名前で書いてから置き換える。フォルダは、先に作っておく。
 * durable なら、電源が切れても残るように、中身と、置き換えたことを、ディスクに書き終えるまで待つ
 */
export async function writePrivate(path: string, content: string, { durable = false } = {}): Promise<void> {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const cleaned = createForNow(temporary, 0o600);
  try {
    const handle = await open(temporary, constants.O_RDWR | constants.O_NOFOLLOW);
    try {
      await handle.writeFile(content);
      if (durable) await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
    if (durable) await syncFolder(dirname(path));
  } catch (e) {
    await rm(temporary, { force: true });
    throw e;
  } finally {
    cleaned();
  }
}

async function syncFolder(folder: string): Promise<void> {
  const handle = await open(folder, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await handle.sync();
  } catch (e) {
    // フォルダを書き出せないディスク。ファイルの中身は、書き終えている
    if (!["EINVAL", "ENOTSUP", "EPERM"].includes(codeOf(e) ?? "")) throw e;
  } finally {
    await handle.close();
  }
}
