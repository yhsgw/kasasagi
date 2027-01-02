// 保存していない編集の控え。画面が落ちても、次に開いたときに戻せるように、本人だけが読めるフォルダに残す。
// 中身は設計そのものなので、失敗の文と記録に、中身と場所を出さない。
import { createHash } from "node:crypto";
import { lstat, mkdir, opendir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as z from "zod";
import { ModelFileError, readModelFile } from "../core/file.ts";
import { FORMAT_VERSION, type Model } from "../core/model.ts";
import { message, TextError } from "../i18n/message.ts";
import { inFolder } from "./folder.ts";
import { readPrivate, writePrivate } from "./private-file.ts";
import { codeOf } from "./store.ts";

/** 合わせて、これより多くは残さない */
const MAX_TOTAL = 256 * 1024 * 1024;
/** 最後の編集から、これだけ過ぎたら消す */
const KEPT_FOR = 30 * 24 * 60 * 60 * 1000;
/** 覚えておく、もとの内容の数。忘れたら、画面にもう一度送ってもらう */
const MAX_BASES = 20;

/** 一覧を出すときに読む大きさ。いちばん長い場所でも、もとの版までが入る */
const HEAD = 32 * 1024;

/** モデルの番号と、編集の番号。ほかの文字は、場所の一部になりうるので受け付けない */
export const EDIT = /^[\w-]{16,64}$/;
const NAME = /^([\w-]{22})\.([\w-]{16,64})\.json$/;
/** 書いている途中のもの。落ちると残る */
const OURS = /^[\w-]{22}\.[\w-]{16,64}\.json(\.[0-9a-f]{12}\.tmp)?$/;
const nameOf = (id: string, edit: string) => `${id}.${edit}.json`;

/** 残せない理由 */
export class UnsavedError extends TextError {
  override name = "UnsavedError";
}
/** もとの内容を忘れているので、一緒に送り直してもらう */
export class BaseNeeded extends Error {}
/** 見せたものから変わったか、もうない */
export class UnsavedMoved extends Error {}

interface Item {
  name: string;
  size: number;
  /** 最後に書いた時刻 */
  time: number;
}

/** 控えの置き場所 */
export interface Shelf {
  list(): Promise<Item[]>;
  /** なければ undefined。head を渡すと、初めの、その大きさまでだけを読む */
  read(name: string, head?: number): Promise<Buffer | undefined>;
  write(name: string, content: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(name: string): Promise<void>;
}

const denied = () => new UnsavedError(message("unsaved.denied"));
function whyNot(e: unknown): unknown {
  if (e instanceof UnsavedError) return e;
  // フォルダが、リンクやほかのものに替わっている
  if (e instanceof ModelFileError) return denied();
  const code = codeOf(e) ?? "";
  if (["ENOSPC", "EDQUOT"].includes(code)) return new UnsavedError(message("unsaved.full"));
  if (["EACCES", "EPERM", "EROFS", "ENOTDIR", "EEXIST", "ENOENT"].includes(code)) return denied();
  return new UnsavedError(message("unsaved.otherReason"));
}

/** 本人だけが使えるフォルダ。folder が undefined なら、置き場所が決まらないので、何もなく、残せない */
export class FolderShelf implements Shelf {
  private readonly folder: string | undefined;
  constructor(folder: string | undefined) {
    this.folder = folder;
  }

  /** フォルダがなければ undefined。ほかの人も使えるフォルダなら断る */
  private async hold<T>(work: (via: string) => Promise<T>): Promise<T | undefined> {
    if (this.folder === undefined) return undefined;
    const above = await realpath(dirname(this.folder)).catch((e) => {
      if (codeOf(e) === "ENOENT") return undefined;
      throw e;
    });
    if (above === undefined) return undefined;
    const folder = join(above, basename(this.folder));
    const at = await lstat(folder).catch((e) => {
      if (codeOf(e) === "ENOENT") return undefined;
      throw e;
    });
    if (!at) return undefined;
    return inFolder(folder, async (via) => {
      const { uid, mode } = await stat(via);
      if (uid !== process.getuid?.() || (mode & 0o077) !== 0) throw denied();
      return work(via);
    });
  }

  async list(): Promise<Item[]> {
    const found = await this.hold(async (via) => {
      const items: Item[] = [];
      for await (const { name } of await opendir(via)) {
        if (!OURS.test(name)) continue;
        // 数える間に消えることがある
        const at = await lstat(join(via, name)).catch(() => undefined);
        if (at?.isFile()) items.push({ name, size: at.size, time: at.mtimeMs });
      }
      return items;
    });
    return found ?? [];
  }

  async read(name: string, head?: number): Promise<Buffer | undefined> {
    const found = await this.hold((via) => readPrivate(join(via, name), MAX_TOTAL, head));
    return Buffer.isBuffer(found) ? found : undefined;
  }

  async write(name: string, content: string): Promise<void> {
    if (this.folder === undefined) throw denied();
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    const isWritten = await this.hold(async (via) => {
      await writePrivate(join(via, name), content, { durable: true });
      return true;
    });
    // 作った直後に、フォルダが消された
    if (!isWritten) throw denied();
  }

  async rename(from: string, to: string): Promise<void> {
    await this.hold((via) => rename(join(via, from), join(via, to)));
  }

  async remove(name: string): Promise<void> {
    await this.hold((via) => rm(join(via, name), { force: true }));
  }
}

/** コンテナの中。止めると消える */
export class MemoryShelf implements Shelf {
  private readonly items = new Map<string, { content: Buffer; time: number }>();
  async list(): Promise<Item[]> {
    return [...this.items].map(([name, { content, time }]) => ({ name, size: content.length, time }));
  }
  async read(name: string, head?: number): Promise<Buffer | undefined> {
    return this.items.get(name)?.content.subarray(0, head);
  }
  async write(name: string, content: string): Promise<void> {
    this.items.set(name, { content: Buffer.from(content), time: Date.now() });
  }
  async rename(from: string, to: string): Promise<void> {
    const item = this.items.get(from);
    if (!item) return;
    this.items.delete(from);
    this.items.set(to, item);
  }
  async remove(name: string): Promise<void> {
    this.items.delete(name);
  }
}

/** 編集を始めたときのファイルの版と内容。まだ保存していない新しいモデルなら、版は null */
export interface Base {
  revision: string | null;
  model: Model;
}

export interface Kept {
  editedAt: string;
  base: Base;
  model: Model;
}
/** newer は、新しい版の kasasagi が残したもの。broken は、読めないもの */
export type ReadKept = { version: string } & (Kept | { problem: "newer" | "broken" });

const File = z.strictObject({
  formatVersion: z.literal(1),
  place: z.string(),
  editedAt: z.iso.datetime(),
  baseRevision: z.string().nullable(),
  base: z.looseObject({}),
  model: z.looseObject({}),
});
/** 一覧に出すのに使う部分。新しい版の形でも、これだけは読んでみる */
const Head = z.looseObject({
  place: z.string(),
  editedAt: z.iso.datetime(),
  baseRevision: z.string().nullable(),
});
const Versioned = z.looseObject({ formatVersion: z.number() });
const isNewer = (raw: unknown, known: number): boolean => {
  const found = Versioned.safeParse(raw).data;
  return found !== undefined && found.formatVersion > known;
};

const versionOf = (content: Buffer): string => createHash("sha256").update(content).digest("hex");

function jsonIn(content: Buffer | string): unknown {
  try {
    return JSON.parse(content.toString("utf8"));
  } catch {
    return undefined;
  }
}

function parse(content: Buffer): Kept | { problem: "newer" | "broken" } {
  const raw = jsonIn(content);
  if (isNewer(raw, 1)) return { problem: "newer" };
  const found = File.safeParse(raw).data;
  if (!found) return { problem: "broken" };
  if (isNewer(found.base, FORMAT_VERSION) || isNewer(found.model, FORMAT_VERSION))
    return { problem: "newer" };
  try {
    // モデルのファイルを開くときと、同じ確かめ方を通す
    const [base, model] = [found.base, found.model].map(
      (m) => readModelFile(Buffer.from(JSON.stringify(m))).model,
    ) as [Model, Model];
    return { editedAt: found.editedAt, base: { revision: found.baseRevision, model: base }, model };
  } catch (e) {
    if (e instanceof ModelFileError) return { problem: "broken" };
    throw e;
  }
}

/** 操作は 1 つずつ行う。モデルの保存とは別の列なので、遅くても、保存を待たせない */
export class Unsaved {
  private readonly shelf: Shelf;
  private readonly limit: number;
  private queue: Promise<unknown> = Promise.resolve();
  /** もとの内容は大きいので、画面からは変わったときにだけ送ってもらい、書き出した形で覚えておく */
  private readonly bases = new Map<string, string>();

  /** 場所がリンクに替わり、番号が変わったモデルの控え。今の番号での名前から、置いてある名前を引く */
  private readonly moved = new Map<string, string>();
  /** 控えごとの、届いた数 */
  private readonly arrivals = new Map<string, number>();

  constructor(shelf: Shelf, limit = MAX_TOTAL) {
    this.shelf = shelf;
    this.limit = limit;
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work).catch((e) => {
      throw e instanceof BaseNeeded || e instanceof UnsavedMoved ? e : whyNot(e);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * 置いてある名前。今の番号のものを先に使う。older は、同じ画面が、場所が替わる前に残した控えで、もう使わない
   */
  private async placeOf(id: string, edit: string): Promise<{ name: string; older?: string }> {
    const name = nameOf(id, edit);
    const before = this.moved.get(name);
    if (before === undefined) return { name };
    return (await this.shelf.read(name, 1)) ? { name, older: before } : { name: before };
  }

  /**
   * from の番号で置いてある控えを、id のモデルの控えとしても扱う。同じ場所だと確かめてから呼ぶ。
   * 今の番号の控えもあれば、そちらを使う
   */
  link(from: string, id: string, edit: string): void {
    if (from !== id) this.moved.set(nameOf(id, edit), nameOf(from, edit));
  }

  /** 控えが届き始めたときに呼ぶ */
  arrived(id: string, edit: string): void {
    const name = nameOf(id, edit);
    this.arrivals.set(name, (this.arrivals.get(name) ?? 0) + 1);
  }

  /**
   * 保存が届いたときに呼び、書き終えてから、答えの関数で控えを消す。
   * 保存している間に届いた控えは、保存したものより新しい編集なので、消さない
   */
  saving(id: string): (edit: string) => Promise<void> {
    const before = new Map([...this.arrivals].filter(([name]) => name.startsWith(`${id}.`)));
    return (edit) => {
      const name = nameOf(id, edit);
      if (this.arrivals.get(name) !== before.get(name)) return Promise.resolve();
      return this.remove(id, edit).catch(() => undefined);
    };
  }

  /** base は、前に送ったものと同じなら省ける。place は、画面に出している場所 */
  put(id: string, edit: string, place: string, model: Model, base?: Base): Promise<void> {
    const name = nameOf(id, edit);
    return this.inTurn(async () => {
      if (base) {
        this.bases.delete(name);
        this.bases.set(
          name,
          `"baseRevision":${JSON.stringify(base.revision)},"base":${JSON.stringify(base.model)}`,
        );
        for (const old of [...this.bases.keys()].slice(0, -MAX_BASES)) this.bases.delete(old);
      }
      const kept = this.bases.get(name);
      if (kept === undefined) throw new BaseNeeded();
      const head = JSON.stringify({ formatVersion: 1, place, editedAt: new Date().toISOString() });
      const text = `${head.slice(0, -1)},${kept},"model":${JSON.stringify(model)}}\n`;
      const others = (await this.shelf.list()).filter((i) => i.name !== name);
      const total = others.reduce((sum, i) => sum + i.size, Buffer.byteLength(text));
      if (total > this.limit) {
        throw new UnsavedError(
          message("unsaved.limit", { size: `${Math.round(this.limit / 1024 / 1024)} MB` }),
        );
      }
      await this.shelf.write(name, text);
    });
  }

  /** そのモデルの控え。新しい順 */
  list(id: string): Promise<{ edit: string; time: number }[]> {
    return this.inTurn(async () => {
      const found = [];
      for (const { name, time } of await this.shelf.list()) {
        const edit = name.match(NAME)?.[2];
        if (edit !== undefined && (await this.placeOf(id, edit)).name === name) found.push({ edit, time });
      }
      return found.sort((a, b) => b.time - a.time);
    });
  }

  /** すべてのモデルの控え。新しい順。場所を読めないものは省く。場所は、使う側が確かめる */
  all(): Promise<
    { id: string; edit: string; time: number; place: string; editedAt: string; isNew: boolean }[]
  > {
    return this.inTurn(async () => {
      const found = [];
      for (const { name, time } of await this.shelf.list()) {
        const [, id, edit] = name.match(NAME) ?? [];
        const text = edit && (await this.shelf.read(name, HEAD))?.toString("utf8");
        // 文字の中の " には \ が付くので、場所の中身と取り違えることはない
        const head = text && Head.safeParse(jsonIn(`${text.split(',"base":', 1)[0]}}`)).data;
        if (!id || !edit || !head) continue;
        const { place, editedAt, baseRevision } = head;
        found.push({ id, edit, time, place, editedAt, isNew: baseRevision === null });
      }
      return found.sort((a, b) => b.time - a.time);
    });
  }

  /** なければ undefined */
  read(id: string, edit: string): Promise<ReadKept | undefined> {
    return this.inTurn(async () => {
      const content = await this.shelf.read((await this.placeOf(id, edit)).name);
      return content && { version: versionOf(content), ...parse(content) };
    });
  }

  /** 画面に見せたときの版のままでなければ投げる */
  private async check(name: string, version: string): Promise<void> {
    const content = await this.shelf.read(name);
    if (!content || versionOf(content) !== version) throw new UnsavedMoved();
  }

  /**
   * 戻した画面の編集として、番号だけを替える。写して消すのと違い、途中で落ちても、どちらか 1 つが残る。
   * 替えた答えが届かず、もう一度頼まれたときも、できたと答える
   */
  take(id: string, edit: string, as: string, version: string): Promise<void> {
    const to = nameOf(id, as);
    return this.inTurn(async () => {
      const { name: from, older } = await this.placeOf(id, edit);
      if (!(await this.shelf.read(from, 1))) return this.check(to, version);
      await this.check(from, version);
      await this.shelf.rename(from, to);
      if (older) await this.shelf.remove(older);
    });
  }

  /** version を渡すと、見せたあとで変わったものは消さない */
  remove(id: string, edit: string, version?: string): Promise<void> {
    return this.inTurn(async () => {
      const { name, older } = await this.placeOf(id, edit);
      if (version !== undefined) await this.check(name, version);
      if (older) await this.shelf.remove(older);
      await this.shelf.remove(name);
      this.bases.delete(name);
    });
  }

  /** 古くなったものを消す。起動したときに呼ぶ。消せなくても、知らせない */
  expire(now = Date.now()): Promise<void> {
    return this.inTurn(async () => {
      for (const { name, time } of await this.shelf.list()) {
        if (now - time <= KEPT_FOR) continue;
        // 新しい版が残したものの扱いは、その版が決める
        const content = NAME.test(name) ? await this.shelf.read(name) : undefined;
        if (content && isNewer(jsonIn(content), 1)) continue;
        await this.shelf.remove(name);
      }
    }).catch(() => undefined);
  }
}
