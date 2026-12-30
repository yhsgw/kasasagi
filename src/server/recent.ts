// 最近使ったファイル。開いたモデルの場所だけを、新しい順に残す。中身、接続先、日時は残さない。
// 近道のための記録なので、読めなくても書けなくても、起動と編集は止めない。
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import * as z from "zod";
import { createForNow } from "./cleanup.ts";
import { codeOf } from "./store.ts";

const MAX_KEPT = 10;
/** これより大きければ、自分が書いたものではない */
const MAX_BYTES = 128 * 1024;

const Kept = z.strictObject({ formatVersion: z.literal(1), recent: z.array(z.string()) });

/** 記録の置き場所。OS で決められた、状態を置くフォルダ。決まらないときと、残さないように言われたときは undefined */
export function recentPath(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  home: string,
): string | undefined {
  if (env.KASASAGI_NO_RECENT) return undefined;
  if (platform === "win32" || !isAbsolute(home)) return undefined;
  if (platform === "darwin") return join(home, "Library/Application Support/kasasagi/recent.json");
  // 相対パスの XDG_STATE_HOME は、決まりのとおり無視する
  const given = env.XDG_STATE_HOME ?? "";
  return join(isAbsolute(given) ? given : join(home, ".local/state"), "kasasagi/recent.json");
}

export class Recent {
  private readonly path: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
  }

  /** いちばん新しいものとして残す。待たずに使え、失敗しても知らせない */
  add(place: string): Promise<void> {
    return this.inTurn(async () => {
      const kept = await this.load();
      if (kept === undefined || kept[0] === place) return;
      await this.save([place, ...kept.filter((p) => p !== place)].slice(0, MAX_KEPT));
    }).catch(() => undefined);
  }

  /** 新しい順。読めなければ、ないものとする */
  async list(): Promise<string[]> {
    return (await this.inTurn(() => this.load()).catch(() => undefined)) ?? [];
  }

  /** 記録のファイルごと消す。消せなければ投げる。リンクなら、リンクだけを消す */
  clear(): Promise<void> {
    return this.inTurn(() => rm(this.path, { force: true }));
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** 壊れていれば空。書き足してはいけないもの(リンク、ほかの利用者のもの、新しい版の形)なら undefined */
  private async load(): Promise<string[] | undefined> {
    const at = await lstat(this.path).catch((e) => {
      if (codeOf(e) === "ENOENT") return undefined;
      throw e;
    });
    if (!at) return [];
    if (!at.isFile() || at.uid !== process.getuid?.()) return undefined;
    if (at.size > MAX_BYTES) return [];
    const handle = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const found: unknown = JSON.parse(await handle.readFile("utf8"));
      const version = z.looseObject({ formatVersion: z.number() }).safeParse(found).data?.formatVersion;
      if (version !== undefined && version > 1) return undefined;
      return Kept.safeParse(found).data?.recent.filter(isAbsolute).slice(0, MAX_KEPT) ?? [];
    } catch (e) {
      if (e instanceof SyntaxError) return [];
      throw e;
    } finally {
      await handle.close();
    }
  }

  /** 書きかけを読まれないよう、別の名前で書いてから置き換える */
  private async save(recent: string[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${randomBytes(6).toString("hex")}.tmp`;
    const cleaned = createForNow(temporary, 0o600);
    try {
      const handle = await open(temporary, constants.O_RDWR | constants.O_NOFOLLOW);
      try {
        await handle.writeFile(`${JSON.stringify({ formatVersion: 1, recent }, null, 2)}\n`);
      } finally {
        await handle.close();
      }
      await rename(temporary, this.path);
    } catch (e) {
      await rm(temporary, { force: true });
      throw e;
    } finally {
      cleaned();
    }
  }
}
