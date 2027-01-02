// 保存していない編集の控え。画面が落ちても、次に開いたときに戻せるように、本人だけが読めるフォルダに残す。
// 中身は設計そのものなので、失敗の文と記録に、中身と場所を出さない。
import { createHash } from "node:crypto";
import { lstat, mkdir, opendir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as z from "zod";
import { ModelFileError, readModelFile, serializeModel } from "../core/file.ts";
import { FORMAT_VERSION, type Model } from "../core/model.ts";
import { message, TextError } from "../i18n/message.ts";
import { inFolder } from "./folder.ts";
import { isNewerChange, SaveChange } from "./not-imported.ts";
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
  /** 取り込めなかった定義の記録に、保存のときに当てる変更 */
  notImported?: SaveChange | undefined;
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
  notImported: z.unknown().optional(),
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
  const change = SaveChange.optional().safeParse(found.notImported);
  if (!change.success) return { problem: isNewerChange(found.notImported) ? "newer" : "broken" };
  try {
    // モデルのファイルを開くときと、同じ確かめ方を通す
    const [base, model] = [found.base, found.model].map(
      (m) => readModelFile(Buffer.from(JSON.stringify(m))).model,
    ) as [Model, Model];
    return {
      ...{ editedAt: found.editedAt, base: { revision: found.baseRevision, model: base }, model },
      ...(change.data && { notImported: change.data }),
    };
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

  /** 場所がリンクに替わり、番号が変わったモデルの控え。今の番号での名前から、前の番号での名前を引く */
  private moved = new Map<string, string[]>();
  /**
   * 控えごとの、片付いた番号。画面は、控えを送るたびに番号を 1 つ進める。この番号までのものは、残したか、もう要らない。
   * 届く順は、遅れた要求があると入れ替わるので、新しさは番号だけで決める
   */
  private readonly done = new Map<string, number>();
  /** 保存したか元に戻したときに添えられた番号。控えを消さなかったときも、ここまでのものがあとから届いたら残さない */
  private readonly passed = new Map<string, number>();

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
   * 置いてある名前。同じ画面が、場所が替わる前と後に残した控えが、両方あることもある。
   * どちらが新しいかは、番号では決まらない
   */
  private namesOf(id: string, edit: string): string[] {
    const name = nameOf(id, edit);
    return [name, ...(this.moved.get(name) ?? [])];
  }

  /**
   * from の番号で置いてある控えを、id のモデルの控えとしても扱う。同じ場所だと確かめてから呼ぶ。
   * 場所は元に戻ることもあるので、前に覚えたものは忘れる
   */
  link(edits: readonly { from: string; id: string; edit: string }[]): void {
    this.moved = new Map();
    for (const { from, id, edit } of edits) {
      if (from !== id)
        this.moved.set(nameOf(id, edit), [...this.namesOf(id, edit).slice(1), nameOf(from, edit)]);
    }
  }

  /**
   * 番号が count までの控えを消す。画面が、その内容まで保存したか、元に戻したときに呼ぶ。あとの編集の控えは消さない。
   * 起動し直すと番号は分からなくなるので、そのときは、保存した内容 model と同じものだけを消す
   */
  settle(id: string, edit: string, count: number, model?: Model): Promise<void> {
    const name = nameOf(id, edit);
    return this.inTurn(async () => {
      this.passed.set(name, Math.max(count, this.passed.get(name) ?? 0));
      const last = this.done.get(name);
      if (last !== undefined && last > count) return;
      if (last === undefined && model && !(await this.isSame(name, model))) return;
      await this.shelf.remove(name);
      this.bases.delete(name);
      // 消せなかったときは、次の機会にもう一度消せるよう、覚えない
      this.done.set(name, count);
    });
  }

  private async isSame(name: string, model: Model): Promise<boolean> {
    const content = await this.shelf.read(name);
    const kept = content && parse(content);
    return !!kept && !("problem" in kept) && serializeModel(kept.model) === serializeModel(model);
  }

  /** count は、画面の付けた番号。base は、前に送ったものと同じなら省ける。place は、画面に出している場所 */
  put(
    id: string,
    edit: string,
    place: string,
    model: Model,
    count: number,
    base?: Base,
    notImported?: SaveChange,
  ): Promise<void> {
    const name = nameOf(id, edit);
    return this.inTurn(async () => {
      // 画面があきらめたあとか、その内容まで保存したあとで届いたもの
      if (count <= Math.max(this.done.get(name) ?? 0, this.passed.get(name) ?? 0)) return;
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
      const more = notImported ? `,"notImported":${JSON.stringify(notImported)}` : "";
      const text = `${head.slice(0, -1)},${kept},"model":${JSON.stringify(model)}${more}}\n`;
      const others = (await this.shelf.list()).filter((i) => i.name !== name);
      const total = others.reduce((sum, i) => sum + i.size, Buffer.byteLength(text));
      if (total > this.limit) {
        throw new UnsavedError(
          message("unsaved.limit", { size: `${Math.round(this.limit / 1024 / 1024)} MB` }),
        );
      }
      await this.shelf.write(name, text);
      this.done.set(name, count);
    });
  }

  /** そのモデルの控え。新しい順。同じ画面のものが 2 つあれば、新しいほうだけにする。片付くと、もう片方が出る */
  list(id: string): Promise<{ edit: string; time: number }[]> {
    return this.inTurn(async () => {
      const found = (await this.shelf.list())
        .flatMap(({ name, time }) => {
          const edit = name.match(NAME)?.[2];
          return edit !== undefined && this.namesOf(id, edit).includes(name) ? [{ edit, time }] : [];
        })
        .sort((a, b) => b.time - a.time);
      return found.filter((f, i) => found.findIndex((g) => g.edit === f.edit) === i);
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

  /** なければ undefined。2 つあれば、新しいほう */
  read(id: string, edit: string): Promise<ReadKept | undefined> {
    return this.inTurn(async () => {
      const names = this.namesOf(id, edit);
      let [name = ""] = names;
      if (names.length > 1) {
        const there = (await this.shelf.list()).filter((i) => names.includes(i.name));
        name = there.sort((a, b) => b.time - a.time)[0]?.name ?? name;
      }
      const content = await this.shelf.read(name);
      return content && { version: versionOf(content), ...parse(content) };
    });
  }

  /** 画面に見せた版のもの。見せていない編集を失わないよう、なければ投げる */
  private async seen(names: readonly string[], version: string): Promise<string> {
    for (const name of names) {
      const content = await this.shelf.read(name);
      if (content && versionOf(content) === version) return name;
    }
    throw new UnsavedMoved();
  }

  /**
   * 戻した画面の編集として、番号だけを替える。写して消すのと違い、途中で落ちても、どちらか 1 つが残る。
   * 替えた答えが届かず、もう一度頼まれたときも、できたと答える
   */
  take(id: string, edit: string, as: string, version: string): Promise<void> {
    const to = nameOf(id, as);
    return this.inTurn(async () => {
      const from = await this.seen([...this.namesOf(id, edit), to], version);
      if (from === to) return;
      await this.shelf.rename(from, to);
      // この画面がこれから送るものは、どれもこれより新しい
      this.done.set(to, 0);
    });
  }

  /** 見せた版のものだけを消す */
  remove(id: string, edit: string, version: string): Promise<void> {
    return this.inTurn(async () => {
      const name = await this.seen(this.namesOf(id, edit), version);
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
        const kept = content && parse(content);
        if (kept && "problem" in kept && kept.problem === "newer") continue;
        await this.shelf.remove(name);
      }
    }).catch(() => undefined);
  }
}
