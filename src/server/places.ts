// 画面から開ける範囲。場所を受け取って、一覧、開く、読む、書くのは、すべてここを通す。
// 開けるのは、名前が .kasasagi.json で終わり、ホームの中か、起動のときに渡したフォルダの中にあるものと、
// 起動のときに渡したファイルだけ。確かめるのは、リンクをたどった先の本当の場所。

import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, lstat, opendir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import type { Database } from "../core/model.ts";
import { notImportedPathOf } from "../core/not-imported.ts";
import { type Message, message, TextError } from "../i18n/message.ts";
import { FixedStore, fold, inFolder } from "./folder.ts";
import { fileNameOf, NameError, SUFFIX } from "./new-name.ts";
import type { Recent } from "./recent.ts";
import { reviewedPathOf } from "./reviewed.ts";
import { codeOf, followLinks, type ModelStore } from "./store.ts";

/** 1 度に返す、フォルダとモデルそれぞれの数 */
const MAX_LISTED = 500;
/** 1 つのフォルダで調べる数 */
const MAX_SCANNED = 20_000;

/** 開けない。範囲の外にあるのか、ないのかは、区別して伝えない */
export class PlaceError extends TextError {
  override name = "PlaceError";
}
const denied = () => new PlaceError(message("server.placeDenied"));

export interface OpenedModel {
  id: string;
  /** 本当の場所 */
  path: string;
  store: ModelStore;
  /** 確認済みの記録。場所はモデルの隣に決まっている */
  reviews(): Promise<ModelStore>;
  /** 取り込めなかった定義の記録。場所は、同じようにモデルの隣 */
  notImported(): Promise<ModelStore>;
  /** 起動のときに渡された、まだないファイルに使う DB の種類 */
  database: Database | undefined;
  /** 一度はあったファイルか。なくなったことと、まだないことを分ける */
  existed: boolean;
  /** このサーバーが、最後に読めたか、書いた版 */
  readable?: string;
}

export interface Listed {
  place: string;
  label: string;
  /** 上のフォルダ。範囲の外なら null */
  parent: string | null;
  folders: { name: string; place: string }[];
  models: { name: string; id: string }[];
  /** 多すぎて、全部は入っていない */
  more: boolean;
  /** 新しいモデルを作れる(書く権限がある)か */
  writable: boolean;
}

export type Given = { kind: "folder"; path: string } | { kind: "file"; path: string; id: string };

const collator = new Intl.Collator("ja", { numeric: true });
const byName = (a: { name: string }, b: { name: string }) =>
  collator.compare(a.name, b.name) || (a.name < b.name ? -1 : 1);

const statOf = (path: string): Promise<Stats | undefined> => stat(path).catch(() => undefined);
const isInside = (path: string, folder: string) =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

export class Places {
  /** 起動のときに渡されたもの */
  readonly given: Given[] = [];
  private readonly roots: string[] = [];
  /** 範囲の外にあっても開いてよいファイル。同じフォルダのほかのものは見せない */
  private readonly alone = new Set<string>();
  private readonly known = new Map<string, string>();
  private readonly spellings = new Map<string, string[]>();
  private readonly opened = new Map<string, OpenedModel>();
  private turn: Promise<unknown> = Promise.resolve();
  private readonly prefix: string;
  private readonly home: string | undefined;
  /** 最近使ったファイル。コンテナの中と、残さないように言われたときはない */
  recent: Recent | undefined;

  /**
   * prefix は、コンテナの中で、ホストの場所の前に付く部分。画面には出さない。
   * home は、~ と短く書くホストの場所。範囲に入れるかどうかは、別に addHome で決める
   */
  constructor(options: { prefix?: string; home?: string | undefined } = {}) {
    this.prefix = options.prefix ?? "";
    this.home = options.home === "/" ? undefined : options.home;
  }

  // ---- 起動のときに、端末で指定されたもの ----

  /** ホームの中を開けるようにする。決まらないときと / のときは、何もしない */
  static async withHome(home: string): Promise<Places> {
    const real = isAbsolute(home) ? await realpath(home).catch(() => undefined) : undefined;
    if (real === undefined || real === "/" || !(await statOf(real))?.isDirectory()) return new Places();
    const places = new Places({ home: real });
    places.roots.push(real);
    return places;
  }

  /** 一覧に出さずに、範囲だけを広げる */
  async allow(folder: string): Promise<string> {
    const real = await realpath(folder);
    if (!this.roots.includes(real)) this.roots.push(real);
    return real;
  }

  async addFolder(folder: string): Promise<void> {
    const real = await this.allow(folder);
    const at = await stat(real);
    for (const g of this.given) {
      const other = g.kind === "folder" && (await statOf(g.path));
      if (other && other.dev === at.dev && other.ino === at.ino) return;
    }
    this.given.push({ kind: "folder", path: real });
  }

  /**
   * ファイルと、そのフォルダを開けるようにする。リンクなら、リンクのあるフォルダと、先のファイルだけ。
   * alone なら、フォルダは開けるようにしない
   */
  async addFile(file: string, options: { database?: Database | undefined; alone?: boolean } = {}) {
    const folder = await realpath(dirname(file));
    const path = await followLinks(join(folder, basename(file)));
    if (!options.alone) await this.allow(folder);
    this.alone.add(path);
    const model = await this.turnFor(() => this.enter(path));
    if (!this.given.some((g) => g.kind === "file" && g.id === model.id)) {
      model.database = options.database;
      this.given.push({ kind: "file", path: model.path, id: model.id });
    }
    return model;
  }

  // ---- 範囲の確認 ----

  /** path は、リンクをたどった先の本当の場所。. で始まるものは、渡したフォルダより上にあるときだけ許す */
  private includes(path: string): boolean {
    return this.roots.some(
      (root) =>
        isInside(path, root) &&
        !path
          .slice(root.length)
          .split(sep)
          .some((part) => part.startsWith(".")),
    );
  }

  private isOpenable(path: string): boolean {
    return path.endsWith(SUFFIX) && (this.alone.has(path) || this.includes(path));
  }

  /** 画面から来た場所の形。直すと、確かめた場所と使う場所がずれる余地ができるので、直さずに断る */
  private check(place: string): void {
    const parts = place.split(sep).slice(1);
    if (!isAbsolute(place) || place.length > 4096 || place.includes("\0")) throw denied();
    if (place !== "/" && parts.some((p) => p === "" || p === "." || p === "..")) throw denied();
  }

  /** 画面から来た場所を、本当の場所にする。範囲に入っているかは、まだ確かめていない */
  private async realOf(place: string): Promise<string> {
    this.check(place);
    return await realpath(this.prefix + place).catch(() => {
      throw denied();
    });
  }

  /** 起動のときに渡されたファイルが、今あるか */
  async exists(path: string): Promise<boolean> {
    return (await statOf(path)) !== undefined;
  }

  /** 初めに中を見せるフォルダ。渡されたものがあれば、ホームより先にする */
  get base(): string | undefined {
    const [folder] = this.given.flatMap((g) => (g.kind === "folder" ? [g.path] : []));
    return folder ?? this.roots.find((r) => r !== this.home) ?? this.roots[0];
  }

  /** コンテナの中か。渡したフォルダのほかは、起動したあとに開けるようにできない */
  get isContainer(): boolean {
    return this.prefix !== "";
  }

  // ---- 画面とやり取りする場所 ----

  /** 画面に渡す場所。コンテナの中の場所は出さない */
  placeOf(path: string): string {
    return this.prefix !== "" && isInside(path, this.prefix) ? path.slice(this.prefix.length) || "/" : path;
  }

  /** ~ を使った短い書き方 */
  labelOf(path: string): string {
    const place = this.placeOf(path);
    return this.home !== undefined && isInside(place, this.home)
      ? `~${place.slice(this.home.length)}`
      : place;
  }

  // ---- 番号 ----

  private turnFor<T>(work: () => Promise<T>): Promise<T> {
    const run = this.turn.then(work);
    this.turn = run.catch(() => undefined);
    return run;
  }

  /** 場所から決まる番号。起動し直しても同じになる。つづりだけが違う同じファイルには、同じ番号を返す */
  private async idOf(path: string): Promise<string> {
    const id = createHash("sha256").update(this.placeOf(path)).digest("base64url").slice(0, 22);
    if (this.known.has(id)) return id;
    const key = fold(path);
    const similar = this.spellings.get(key) ?? [];
    for (const other of similar) {
      if (await isSameFile(this.known.get(other) as string, path)) return other;
    }
    this.known.set(id, path);
    this.spellings.set(key, [...similar, id]);
    return id;
  }

  /** 確かめ終えた場所を、開いたものの一覧に入れる。同じファイルを 2 つに分けないよう、1 つずつ行う */
  private async enter(path: string): Promise<OpenedModel> {
    const id = await this.idOf(path);
    const already = this.opened.get(id);
    if (already) return already;
    const at = await lstat(path).catch((e) => {
      if (codeOf(e) === "ENOENT") return undefined;
      throw e;
    });
    // 先のないリンクも、ここで断る。「まだないファイル」にすると、保存でリンクを置き換えてしまう
    if (at && !at.isFile()) throw denied();
    // 別の場所にもつながっているフォルダから届いた、同じファイル。リンクの数が 1 なら、別の名前ではない
    if (at?.nlink === 1) {
      for (const model of this.opened.values()) {
        const other = await statOf(model.path);
        if (other?.dev === at.dev && other.ino === at.ino) return model;
      }
    }
    const real = this.known.get(id) as string;
    const records = new Map<string, ModelStore>();
    const recordAt = (path: string, outside: Message) => async () => {
      const target = await this.recordOf(path, real, outside);
      const store = records.get(target) ?? new FixedStore(target);
      records.set(target, store);
      return store;
    };
    const model: OpenedModel = {
      id,
      path: real,
      store: new FixedStore(real),
      reviews: recordAt(reviewedPathOf(real), message("server.reviewsOutside")),
      notImported: recordAt(notImportedPathOf(real), message("server.notImportedOutside")),
      database: undefined,
      existed: at !== undefined,
    };
    this.opened.set(id, model);
    return model;
  }

  /** モデルの隣に置く記録の場所。リンクなら、先が範囲の中か、同じフォルダのときだけ使う */
  private async recordOf(path: string, model: string, outside: Message): Promise<string> {
    const target = await followLinks(path);
    if (target !== path && dirname(target) !== dirname(model) && !this.includes(target)) {
      throw new PlaceError(outside);
    }
    return target;
  }

  // ---- 画面から使うもの ----

  /** フォルダの中を 1 段だけ返す。モデルでないファイルは、数も伝えない */
  async list(place: string): Promise<Listed> {
    const folder = await this.realOf(place);
    if (!this.includes(folder) || !(await statOf(folder))?.isDirectory()) throw denied();
    const folders: { name: string; place: string }[] = [];
    const found: { name: string; path: string }[] = [];
    let scanned = 0;
    let writable = false;
    try {
      await inFolder(folder, async (via) => {
        writable = await isWritable(via);
        for await (const item of await opendir(via)) {
          if (++scanned > MAX_SCANNED) break;
          if (item.name.startsWith(".")) continue;
          const path = join(folder, item.name);
          if (item.isDirectory()) folders.push({ name: item.name, place: this.placeOf(path) });
          else if (item.isFile() && this.isOpenable(path)) found.push({ name: item.name, path });
          else if (item.isSymbolicLink()) {
            const real = await realpath(path).catch(() => undefined);
            const at = real === undefined ? undefined : await statOf(real);
            if (real === undefined || !at) continue;
            if (at.isDirectory() && this.includes(real))
              folders.push({ name: item.name, place: this.placeOf(real) });
            else if (at.isFile() && item.name.endsWith(SUFFIX) && this.isOpenable(real))
              found.push({ name: item.name, path: real });
          }
        }
      });
    } catch (e) {
      if (codeOf(e) === "EACCES" || codeOf(e) === "EPERM") {
        throw new PlaceError(message("server.folderDenied"));
      }
      throw e;
    }
    const more = scanned > MAX_SCANNED || folders.length > MAX_LISTED || found.length > MAX_LISTED;
    const models: Listed["models"] = [];
    for (const { name, path } of found.sort(byName).slice(0, MAX_LISTED)) {
      models.push({ name, id: await this.turnFor(() => this.idOf(path)) });
    }
    const parent = dirname(folder);
    return {
      place: this.placeOf(folder),
      label: this.labelOf(folder),
      parent: parent !== folder && this.includes(parent) ? this.placeOf(parent) : null,
      folders: folders.sort(byName).slice(0, MAX_LISTED),
      models,
      more,
      writable,
    };
  }

  /**
   * フォルダの中の、新しいモデルを開く。ファイルは、最初に保存したときにできる。
   * 名前を使えないとき、同じ名前があるとき、書けないフォルダのときは、NameError で理由を伝える
   */
  async create(place: string, typed: string): Promise<OpenedModel> {
    const folder = await this.realOf(place);
    if (!this.includes(folder) || !(await statOf(folder))?.isDirectory()) throw denied();
    const name = fileNameOf(typed);
    await inFolder(folder, async (via) => {
      if (!(await isWritable(via))) throw new NameError(message("server.folderReadOnly"));
      // 大文字と小文字や、文字の組み立て方だけが違う名前は、ほかの OS では同じファイルになる
      for await (const item of await opendir(via)) {
        if (fold(item.name) === fold(name))
          throw new NameError(message("newName.taken", { name: item.name }));
      }
    });
    const path = join(folder, name);
    if (!this.isOpenable(path)) throw denied();
    const model = await this.turnFor(() => this.enter(path));
    // 前に開いたファイルがなくなったあとの、同じ名前。なくなったものとは扱わない
    model.existed = false;
    return model;
  }

  // ---- 最近使ったファイル ----

  /** 開けたか、保存できたモデルを残す。失敗しても、開くことと保存は止めない */
  used(model: OpenedModel): void {
    void this.recent?.add(model.path);
  }

  /** 今開けるものだけを返す。any は、出せないものも含めて、記録があるか */
  async listRecent(): Promise<{ recent: { name: string; folder: string; id: string }[]; any: boolean }> {
    const kept = (await this.recent?.list()) ?? [];
    const recent: { name: string; folder: string; id: string }[] = [];
    for (const place of kept) {
      const path = await this.realOf(place).catch(() => undefined);
      if (path === undefined || !this.isOpenable(path) || !(await statOf(path))?.isFile()) continue;
      const id = await this.turnFor(() => this.idOf(path));
      if (recent.some((r) => r.id === id)) continue;
      recent.push({ name: basename(path), folder: this.labelOf(dirname(path)), id });
    }
    return { recent, any: kept.length > 0 };
  }

  async clearRecent(): Promise<void> {
    await this.recent?.clear();
  }

  /**
   * 場所からモデルを開く。missing は、ファイルがなくなっていてもよいとき(編集の残っているタブからの保存)で、
   * 範囲の中のフォルダがあれば受け付ける
   */
  async open(place: string, missing = false): Promise<OpenedModel> {
    this.check(place);
    const path = await this.realOf(place).catch(async (e) => {
      if (!missing) throw e;
      return join(await this.realOf(dirname(place)), basename(place));
    });
    if (!this.isOpenable(path)) throw denied();
    return this.turnFor(() => this.enter(path));
  }

  /**
   * 保存していない編集の残っているモデル。ファイルもフォルダも、もうないことがある。
   * 範囲の外のものは、あることも伝えないように、undefined を返す。isNew は、まだ保存していない新しいモデルか
   */
  async leftBehind(
    place: string,
    isNew: boolean,
  ): Promise<{ id: string; name: string; folder: string; missing: boolean } | undefined> {
    try {
      this.check(place);
      // 今あるところまで上がり、そこから先は、書いてあったとおりにつなぐ
      let real: string | undefined;
      let above = place;
      for (; real === undefined; above = dirname(above)) {
        real = await realpath(this.prefix + above).catch(() => undefined);
        if (real !== undefined) break;
        if (above === "/") return undefined;
      }
      const path = join(real as string, place.slice(above.length));
      if (!this.isOpenable(path)) return undefined;
      const model = await this.turnFor(() => this.enter(path));
      const missing = !(await this.exists(model.path));
      if (missing && !isNew) model.existed = true;
      return { id: model.id, name: basename(path), folder: this.labelOf(dirname(path)), missing };
    } catch {
      // リンクに替わったものなど、今は開けないもの
      return undefined;
    }
  }

  /** フォルダごと、なくなっているか */
  async isFolderGone(model: OpenedModel): Promise<boolean> {
    return !(await this.exists(dirname(model.path)));
  }

  /** 番号からモデルを開く。知らない番号なら undefined */
  async find(id: string): Promise<OpenedModel | undefined> {
    const already = this.opened.get(id);
    if (already) return already;
    if (!this.known.has(id)) {
      // 前の起動で開いた URL かもしれない。渡されたフォルダの直下だけを探す
      for (const g of this.given) {
        if (g.kind === "folder") await this.list(this.placeOf(g.path)).catch(() => undefined);
      }
    }
    const path = this.known.get(id);
    return path === undefined ? undefined : this.open(this.placeOf(path)).catch(() => undefined);
  }
}

const isWritable = (folder: string): Promise<boolean> =>
  access(folder, constants.W_OK | constants.X_OK).then(
    () => true,
    () => false,
  );

/** つづりだけが違う 2 つの場所が、同じファイルか */
async function isSameFile(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const [x, y] = await Promise.all([statOf(a), statOf(b)]);
  if (x && y) return x.dev === y.dev && x.ino === y.ino;
  if (x || y) return false;
  // どちらもまだないとき。フォルダのつづりを変えても同じものに届くなら、大文字と小文字を区別しないディスク
  for (let folder = dirname(a); folder !== dirname(folder); folder = dirname(folder)) {
    const name = basename(folder);
    const swapped = name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase();
    if (swapped === name) continue;
    const [real, other] = await Promise.all([statOf(folder), statOf(join(dirname(folder), swapped))]);
    return real !== undefined && other !== undefined && real.dev === other.dev && real.ino === other.ino;
  }
  return false;
}
