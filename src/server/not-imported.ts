// 取り込めなかった定義の記録の、ファイルの読み書き。モデルの保存と一緒に変えるときは、2 つを食い違わせない。
import * as z from "zod";
import { readModelFile } from "../core/file.ts";
import { DATABASES, itemsOf } from "../core/model.ts";
import {
  applyChange,
  checkNotImported,
  isUnread,
  type NotImported,
  type RecordChange,
  readItems,
  readNotImported,
  serializeNotImported,
  type Unread,
} from "../core/not-imported.ts";
import { type Message, message, sentences, type Text, TextError } from "../i18n/message.ts";
import { ConflictError, codeOf, fileProblem, type ModelStore } from "./store.ts";

/** 記録が使えないので、断る理由 */
export class RecordError extends TextError {
  override name = "RecordError";
}

export interface RecordFile {
  revision: string | null;
  /** 書かれているとおりの文字。ファイルがなければ undefined */
  text: string | undefined;
  found: NotImported | Unread | undefined;
}
export async function readRecord(store: ModelStore): Promise<RecordFile> {
  const file = await store.readContent();
  if (!file) return { revision: null, text: undefined, found: undefined };
  const { content, revision } = file;
  return { revision, text: content.toString("utf8"), found: readNotImported(content) };
}

// ---- 画面からの要求 ----

const Base = z.string().nullable();
const Items = z.unknown().transform((raw, c) => {
  const items = readItems(raw);
  if (items) return items;
  c.addIssue("broken");
  return z.NEVER;
});
const Setting = z.strictObject({
  database: z.enum(DATABASES),
  known: z.array(z.string()),
  items: Items,
});
/** モデルの保存に添えるもの。fresh は、別名で保存するとき。前からある記録には混ぜない */
export const SaveChange = z.strictObject({
  renamed: z.array(z.tuple([z.string(), z.string()])),
  set: Setting.optional(),
  fresh: z.boolean().default(false),
});
export type SaveChange = z.infer<typeof SaveChange>;
/** 読めない変更が、新しい版の kasasagi のものか */
export function isNewerChange(raw: unknown): boolean {
  const Loose = z.looseObject({ set: z.looseObject({ database: z.unknown(), items: z.unknown() }) });
  const set = Loose.safeParse(raw).data?.set;
  const found = set && checkNotImported({ formatVersion: 1, database: set.database, notImported: set.items });
  return found !== undefined && isUnread(found) && found.problem === "newer";
}
/** 記録だけを変えるもの。印を付けるか外す、モデルにないテーブルのものを消す、今の DB に合わせる */
export const RecordRequest = z.union([
  z.strictObject({ baseRevision: Base, id: z.string(), handled: z.boolean() }),
  z.strictObject({ baseRevision: Base, forget: z.array(z.string()) }),
  z.strictObject({ baseRevision: Base, set: Setting }),
]);
export type RecordRequest = z.infer<typeof RecordRequest>;

/** 記録だけを書き換える。読めない記録は、書き換えない */
export async function changeRecord(
  record: ModelStore,
  model: ModelStore,
  request: RecordRequest,
): Promise<RecordFile> {
  const now = await readRecord(record);
  if (now.revision !== request.baseRevision) throw new ConflictError(message("server.notImportedChanged"));
  const { found } = now;
  if (found && isUnread(found)) throw new RecordError(message("server.notImportedUnread"));
  let next: NotImported | undefined;
  if ("set" in request) next = applyChange(found, { renamed: [], set: request.set });
  else if (!found) next = undefined;
  else if ("id" in request)
    next = {
      ...found,
      notImported: found.notImported.map((i) => {
        if (i.id !== request.id) return i;
        const { handled: _, ...rest } = i;
        return request.handled ? { ...rest, handled: true } : rest;
      }),
    };
  else {
    // 保存した内容にまだあるテーブルのものは、消さない
    const file = await model.readContent();
    const names = new Set(file ? itemsOf(readModelFile(file.content).model).map((t) => t.name) : []);
    const ids = new Set(request.forget);
    const isGone = (table: string | undefined) => table !== undefined && !names.has(table);
    next = { ...found, notImported: found.notImported.filter((i) => !(ids.has(i.id) && isGone(i.table))) };
  }
  if (!next) return now;
  const text = serializeNotImported(next);
  return { revision: await record.write(text, now.revision), text, found: next };
}

// ---- モデルの保存と一緒に ----

/** ほかで書き換えられていたときに、読み直して当て直す回数 */
const TRIES = 5;

interface Written {
  /** 前の内容に戻す */
  revert(): Promise<void>;
}
/** 変更を当てて書く。keeps なら、なくなったものも残す。書くものがなければ undefined。読めない記録には触らず、unread を返す */
async function writeChange(
  store: () => Promise<ModelStore>,
  change: SaveChange,
  keeps = false,
): Promise<Written | "unread" | undefined> {
  for (let tries = 1; ; tries++) {
    const record = await store().catch((e) => {
      // 使えないリンクなど。別名で保存するときは、その理由で断る
      if (change.fresh) throw new RecordError(reasonOf(e));
      return undefined;
    });
    const before = await (record && readRecord(record).catch(() => undefined));
    if (change.fresh && record && (!before || before.revision !== null))
      throw new RecordError(message("server.notImportedTaken", { file: record.fileName }));
    if (!record || !before || (before.found && isUnread(before.found))) return "unread";
    const { set } = change;
    const next =
      applyChange(before.found as NotImported | undefined, change as RecordChange, keeps) ??
      // 別名で保存する元に空の記録があるなら、抜けがないと分かっているので、先でも同じにする
      (change.fresh && set ? { formatVersion: 1, database: set.database, notImported: [] } : undefined);
    if (!next) return undefined;
    const text = serializeNotImported(next);
    if (before.found && text === serializeNotImported(before.found as NotImported)) return undefined;
    try {
      const revision = await record.write(text, before.revision);
      const { text: old } = before;
      return {
        revert: async () => {
          if (old === undefined) await record.remove(revision);
          else await record.write(old, revision);
        },
      };
    } catch (e) {
      if (e instanceof ConflictError && tries < TRIES) continue;
      throw new RecordError(
        message("server.notImportedFailed", { file: record.fileName, reason: reasonOf(e) }),
      );
    }
  }
}
const unexpected = (e: unknown): Message =>
  message("server.failedCode", { code: codeOf(e) ?? (e as Error).name });

/** モデルごとに、1 つずつ行う */
const turns = new WeakMap<ModelStore, Promise<unknown>>();

/**
 * 記録に足してから、モデルを書き、なくなったものを記録から除く。どこで止まっても、抜けている定義を知らせない状態は残らない。
 * モデルを書けなければ、記録を前の内容に戻す
 */
export function saveWith(
  model: ModelStore,
  record: () => Promise<ModelStore>,
  change: SaveChange,
  text: string,
  base: string | null,
  tell: (text: Text) => void,
): Promise<{ revision: string; unread: boolean }> {
  const run = (turns.get(model) ?? Promise.resolve()).then(async () => {
    // ほかで変わっていれば、どちらも書かない
    if ((await model.revision()) !== base) throw new ConflictError(message("server.fileChanged"));
    const written = await writeChange(record, change, true);
    let revision: string;
    try {
      revision = await model.write(text, base);
    } catch (e) {
      // 置いたあとの片付けで失敗したときは、モデルは新しくなっている
      const isWritten = (await model.read().catch(() => null))?.text === text;
      if (!isWritten && written !== undefined && written !== "unread")
        await written.revert().catch(() => tell(left(e)));
      throw e;
    }
    const { set } = change;
    const wanted = new Set(set?.items.map((i) => i.id));
    const gone = set?.known.filter((id) => !wanted.has(id)) ?? [];
    if (set && gone.length > 0) {
      const less = { renamed: [], fresh: false, set: { ...set, known: gone, items: [] } };
      // 除けなくても、余計に知らせるだけで、モデルは保存できている
      await writeChange(record, less).catch((e) =>
        tell(sentences(reasonOf(e), message("server.notImportedMore"))),
      );
    }
    return { revision, unread: written === "unread" };
  });
  turns.set(
    model,
    run.catch(() => undefined),
  );
  return run;
}
const reasonOf = (e: unknown): Text => (e instanceof TextError ? e.text : (fileProblem(e) ?? unexpected(e)));
const left = (e: unknown): Text => sentences(reasonOf(e), message("server.notImportedLeft"));
