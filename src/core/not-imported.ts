// 取り込めなかった定義の記録。モデルの隣のファイルに残し、DDL に含まれないものとして知らせる。
// 接続先、利用者の名前、日時、取り込んだ人は書かない。
import { type Message, message, type Text, translator } from "../i18n/message.ts";
import { isRecord } from "../i18n/received.ts";
import { notesFrom } from "./compare/diff.ts";
import { noteText } from "./compare/report.ts";
import { safeLine, visible } from "./compare/safe-text.ts";
import type { Skipped } from "./dialects/dialect.ts";
import { dialectOf } from "./dialects/index.ts";
import { isNoteCode, readDetail, targetText } from "./dialects/note-text.ts";
import type { Detail, NoteCode } from "./dialects/notes.ts";
import {
  jsonErrorPosition,
  repeatedProperties,
  type TextPosition,
  unreadablePosition,
} from "./json-position.ts";
import { compare, type Database, isDatabase, itemsOf, type Model } from "./model.ts";

export interface NotImportedItem {
  /**
   * 取り込んだときの、DB での名前から決まる。改名しても変えない。
   * 改名して空いた名前に作ったものとは、名前が重なる。そのときは、あとのものに番号を足す
   */
  id: string;
  code: NoteCode;
  /** 取り込んだときの、DB での名前 */
  name: string;
  /** 持ち主の、今のモデルでの名前。テーブルにもビューにも付かないものと、持ち主ごと取り込めなかったものにはない */
  table?: string;
  details: Detail[];
  handled?: true;
  memo?: string;
}
export interface NotImported {
  formatVersion: 1;
  /** 取り込んだ DB の種類。モデルを変換しても変えない */
  database: Database;
  notImported: NotImportedItem[];
}

/** モデルの隣に置く、決まった名前 */
export const notImportedPathOf = (model: string): string => model.replace(/(\.json)?$/, "-not-imported.json");

// ---- ファイル ----

/** 記録を読めない理由。中身は入れない */
export type Unread =
  /** 新しい版の kasasagi が書いたもの */
  | { problem: "newer" }
  /** at は、壊れている項目の場所 */
  | { problem: "broken"; position?: TextPosition; at?: string };
/** 読むのに失敗したとき */
export const UNREAD: Unread = { problem: "broken" };
export const isUnread = (found: NotImported | Unread): found is Unread => "problem" in found;

/** 読めないことを知らせる文 */
export function describeUnread(file: string, found: Unread): Message {
  if (found.problem === "newer") return message("notImported.newer", { file });
  const { position, at } = found;
  const place = position
    ? message("notImported.position", { ...position })
    : at === undefined
      ? message("notImported.shape")
      : message("notImported.shapeAt", { at });
  return message("notImported.broken", { file, place });
}

/** 一部だけを使うと、抜けている定義を見落とすので、読めないところがあれば、全体を読めないものとする */
export function readNotImported(content: Uint8Array): NotImported | Unread {
  const given = new TextDecoder("utf-8", { ignoreBOM: true }).decode(content);
  const unreadable = unreadablePosition(content, given);
  if (unreadable) return { problem: "broken", position: unreadable };
  const text = given.charCodeAt(0) === 0xfeff ? given.slice(1) : given;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { problem: "broken", position: jsonErrorPosition(text) };
  }
  const [repeated] = repeatedProperties(text);
  return repeated ? { problem: "broken", position: repeated.position } : checkNotImported(raw);
}

/** サーバーから届いたものにも使う */
export function checkNotImported(raw: unknown): NotImported | Unread {
  const broken = (at?: string): Unread => ({ problem: "broken", ...(at === undefined ? {} : { at }) });
  if (!isRecord(raw)) return broken();
  const { formatVersion, database, notImported } = raw;
  if (typeof formatVersion === "number" && Number.isInteger(formatVersion) && formatVersion > 1)
    return { problem: "newer" };
  if (formatVersion !== 1) return broken("formatVersion");
  if (!hasOnly(raw, ["formatVersion", "database", "notImported"])) return broken();
  if (typeof database !== "string") return broken("database");
  if (!isDatabase(database)) return { problem: "newer" };
  if (!Array.isArray(notImported)) return broken("notImported");
  const items: NotImportedItem[] = [];
  const ids = new Set<string>();
  for (const [i, each] of notImported.entries()) {
    const item = readItem(each);
    if (item === "newer") return { problem: "newer" };
    if (item === undefined || ids.has(item.id)) return broken(`notImported[${i}]`);
    ids.add(item.id);
    items.push(item);
  }
  return { formatVersion, database, notImported: items };
}

const hasOnly = (raw: Record<string, unknown>, names: readonly string[]): boolean =>
  Object.keys(raw).every((name) => names.includes(name));
const ITEM = ["id", "code", "name", "table", "details", "handled", "memo"];

/** サーバーと画面のやり取りで使う。1 つでも読めなければ undefined */
export function readItems(raw: unknown): NotImportedItem[] | undefined {
  const found = checkNotImported({ formatVersion: 1, database: "postgresql", notImported: raw });
  return isUnread(found) ? undefined : found.notImported;
}

function readItem(raw: unknown): NotImportedItem | "newer" | undefined {
  if (!isRecord(raw) || !hasOnly(raw, ITEM)) return undefined;
  const { id, code, name, table, details, handled = false, memo = "" } = raw;
  if (typeof id !== "string" || id === "" || typeof code !== "string" || typeof name !== "string")
    return undefined;
  if (!(table === undefined || (typeof table === "string" && table !== ""))) return undefined;
  if (!Array.isArray(details) || typeof handled !== "boolean" || typeof memo !== "string") return undefined;
  if (!isNoteCode(code)) return "newer";
  const read: Detail[] = [];
  for (const d of details) {
    const detail = readDetail(d);
    if (detail === "unknown") return "newer";
    if (detail === undefined) return undefined;
    read.push(detail.value);
  }
  return itemOf({ id, code, name, table, details: read, handled, memo });
}

/** 書く項目の順をそろえ、意味のない項目を省く */
const itemOf = (i: {
  id: string;
  code: NoteCode;
  name: string;
  table?: string | undefined;
  details: Detail[];
  handled?: boolean | undefined;
  memo?: string | undefined;
}): NotImportedItem => ({
  id: i.id,
  code: i.code,
  name: i.name,
  ...(i.table === undefined ? {} : { table: i.table }),
  details: i.details,
  ...(i.handled ? { handled: true } : {}),
  ...(i.memo ? { memo: i.memo } : {}),
});

/** 差分が読みやすいように、id の順に並べる */
export const serializeNotImported = ({ database, notImported }: NotImported): string =>
  `${JSON.stringify(
    {
      formatVersion: 1,
      database,
      notImported: notImported.toSorted((a, b) => compare(a.id, b.id)).map(itemOf),
    },
    null,
    2,
  )}\n`;

// ---- 中身 ----

/** 定義ではない知らせと、利用者の名前が入るもの */
const LEFT_OUT: readonly NoteCode[] = ["databaseVersion", "wal", "definer"];

/**
 * 残す文の範囲。記録は Git に入るので、作り直すのに要らず、秘密が入りやすいものは、種類と名前だけにする。
 * 制約トリガーは、呼び出す関数の引数が定義に入る。DB が返したエラーの文には、読んでいた文の一部が入ることがある
 */
const NAME_ONLY: readonly NoteCode[] = ["constraintTrigger", "statement", "viewError"];
function keptDetail(code: NoteCode, detail: Detail): Detail[] {
  if (NAME_ONLY.includes(code) || detail === "") return [];
  if (typeof detail === "string") return [detail];
  // つないだデータベースの名前が入る
  if (detail.code === "databaseAlias") return [];
  if (detail.code === "columnsOnlyGrant") return [{ code: "columnsOnly" }];
  return [detail];
}

/** 取り込みの知らせから作る。table には、model にあるものだけを入れる */
export function itemsFrom(model: Model, skipped: readonly Skipped[]): NotImportedItem[] {
  const names = new Set(itemsOf(model).map((t) => t.name));
  const kept = skipped.filter((s) => !LEFT_OUT.includes(s.code));
  const owners = new Map<string, string>();
  for (const s of kept) {
    const [note] = notesFrom([s]);
    if (note && s.table !== undefined && names.has(s.table) && !owners.has(note.id))
      owners.set(note.id, s.table);
  }
  return notesFrom(kept).map(({ id, code, name, details }) =>
    itemOf({ id, code, name, table: owners.get(id), details: details.flatMap((d) => keptDetail(code, d)) }),
  );
}

/** 同じ定義かを見分ける中身。持ち主の改名と、印には関わらない。調べていないことは、理由が変わっても同じ */
export const contentOf = ({ code, name, details }: NotImportedItem): string =>
  JSON.stringify([code, name, ...(code === "notChecked" ? [] : [details])]);
/** DB の名前が同じでも、持ち主が違えば別の定義。持ち主の分からないものは、同じとみなす */
const isSame = (a: NotImportedItem, b: NotImportedItem): boolean =>
  a.code === b.code &&
  a.name === b.name &&
  (a.table === b.table || a.table === undefined || b.table === undefined);
/** 前からあるものには、その id を付ける。別の定義がその id を使っていれば、番号を足す */
export function identify(
  items: readonly NotImportedItem[],
  before: readonly NotImportedItem[],
  others: readonly NotImportedItem[] = [],
): NotImportedItem[] {
  const taken = new Set(before.map((i) => i.id));
  const reserved = new Set([...others, ...items].map((i) => i.id));
  const nameOf = ({ code, name }: NotImportedItem) => `${code}\n${name}`;
  const byName = Map.groupBy(before, nameOf);
  const used = new Set<NotImportedItem>();
  return items.map((item) => {
    const same = byName.get(nameOf(item))?.filter((i) => isSame(i, item) && !used.has(i)) ?? [];
    const known = same.find((i) => i.table === item.table) ?? same[0];
    if (known) used.add(known);
    let id = known?.id ?? item.id;
    for (let n = 2; !known && taken.has(id); n++) {
      const next = `${item.id}#${n}`;
      if (!reserved.has(next)) id = next;
    }
    taken.add(id);
    return { ...item, id };
  });
}

/** 中身の同じものに、前の印とメモを残す。前の記録は、先に書いたものほど優先する */
export function withMarks(
  items: readonly NotImportedItem[],
  ...before: readonly (readonly NotImportedItem[])[]
): NotImportedItem[] {
  const maps = before.map((list) => new Map(list.map((i) => [i.id, i])));
  return items.map((item) => {
    const old = maps
      .map((byId) => byId.get(item.id))
      .find((o) => o !== undefined && contentOf(o) === contentOf(item));
    return itemOf({ ...item, handled: old?.handled, memo: old?.memo });
  });
}

/** テーブルとビューの改名に合わせる。renames は、前の名前から今の名前を引く。いくつもあれば、同時に替える */
export const renameOwners = (
  items: readonly NotImportedItem[],
  renames: ReadonlyMap<string, string>,
): NotImportedItem[] =>
  items.map((i) => {
    const to = i.table === undefined ? undefined : renames.get(i.table);
    return to === undefined ? i : itemOf({ ...i, table: to });
  });

/** モデルの保存と一緒に、記録に当てる変更 */
export interface RecordChange {
  /** 改名したテーブルとビューの、前の名前と今の名前 */
  renamed: [string, string][];
  /** 取り込みと取り入れ。known は、変える前にあると分かっていたもの。知らなかったものは、ほかで足されたものなので残す */
  set?: { database: Database; known: string[]; items: NotImportedItem[] } | undefined;
}
/** 変更を当てる。記録がなく、書くものもなければ undefined。keeps なら、なくなったものも残す */
export function applyChange(
  found: NotImported | undefined,
  { renamed, set }: RecordChange,
  keeps = false,
): NotImported | undefined {
  const before = renameOwners(found?.notImported ?? [], new Map(renamed));
  if (!set) return found && { ...found, notImported: before };
  const known = new Set(set.known);
  // 知らなかったものと名前が重なっても、置き換えない
  const unknown = before.filter((i) => !known.has(i.id));
  const wanted = identify(set.items, unknown, before);
  const replaced = new Set([...(keeps ? [] : known), ...wanted.map((i) => i.id)]);
  const items = [...withMarks(wanted, before, wanted), ...before.filter((i) => !replaced.has(i.id))];
  if (!found && items.length === 0) return undefined;
  return { formatVersion: 1, database: set.database, notImported: items };
}

/** 記録の中身を、知らせ方で分けたもの */
export interface Summary {
  /** DDL に含まれないことを知らせるもの */
  open: NotImportedItem[];
  /** 対応済みにしたもの */
  handled: NotImportedItem[];
  /** 対応済みにしていないもののうち、持ち主がモデルにないもの。改名したか、消したか */
  elsewhere: NotImportedItem[];
}
export function summarize({ notImported }: NotImported, model: Model): Summary {
  const names = new Set(itemsOf(model).map((t) => t.name));
  const isHere = (i: NotImportedItem) => i.table === undefined || names.has(i.table);
  const open = notImported.filter((i) => !i.handled);
  return {
    open: open.filter(isHere),
    handled: notImported.filter((i) => i.handled),
    elsewhere: open.filter((i) => !isHere(i)),
  };
}
/** 調べていないもの。あるかどうか分からないので、取り込めなかったものとは分けて数える */
export function splitUnchecked<T extends { code: string }>(
  items: readonly T[],
): { missing: T[]; unchecked: T[] } {
  const isUnchecked = (i: T) => i.code === "notChecked";
  return { missing: items.filter((i) => !isUnchecked(i)), unchecked: items.filter(isUnchecked) };
}
export const ownersOf = (items: readonly NotImportedItem[]): string[] =>
  [...new Set(items.flatMap((i) => i.table ?? []))].sort(compare);

/** 出す名前。取り込んだあとで持ち主を改名していれば、今の持ち主と、取り込んだときの名前を出す */
export function placeOf(item: NotImportedItem, database: Database): { name: Text; imported?: string } {
  const { code, name, table } = item;
  // SQLite は、大文字と小文字が違っても同じ名前とみなす
  const fold = (s: string) => (database === "sqlite" ? s.toLowerCase() : s);
  if (table === undefined || name === table || fold(name).startsWith(`${fold(table)}.`))
    return { name: targetText(item) };
  // PostgreSQL では、次のものの名前に、テーブルの名前が付いていない
  if (database === "postgresql" && ["index", "indexOption", "indexCollation", "statistics"].includes(code))
    return { name: `${table}.${name}` };
  return { name: table, imported: name };
}

/** 説明の文。説明は、1 件ずつ分ける */
export const describeItem = (item: NotImportedItem) =>
  item.details.map((detail) => noteText({ ...item, details: [detail], review: true }).detail);

// ---- DDL ----

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const definitions = (n: number) => count(n, "definition", "definitions");
/** 調べていないものを、取り込めなかったとは書かない */
function couldNot(items: readonly NotImportedItem[]): string {
  const { missing, unchecked } = splitUnchecked(items);
  const verbs = [...(missing.length > 0 ? ["import"] : []), ...(unchecked.length > 0 ? ["check"] : [])];
  return `that kasasagi couldn't ${verbs.join(" or ")}`;
}

/** DDL の先頭に入れる行。コメントは、いつも英語。記録がないか空なら、何も入れない */
export function noticeLines(found: NotImported | Unread | undefined, model: Model): string[] {
  if (found === undefined) return [];
  if (isUnread(found))
    return [
      "NOT CHECKED: kasasagi couldn't read its record of the definitions that it couldn't import, so this DDL may be missing some.",
    ];
  const { open: all, handled, elsewhere } = summarize(found, model);
  const { missing: open, unchecked } = splitUnchecked(all);
  const { say } = translator("en");
  const lines: string[] = [];
  const placeText = (item: NotImportedItem) => {
    const { name, imported } = placeOf(item, found.database);
    return `${say(name)}${imported === undefined ? "" : ` (imported as ${imported})`}`;
  };
  if (open.length > 0) {
    lines.push(
      `NOT INCLUDED: ${definitions(open.length)} that kasasagi couldn't import. Add ${open.length === 1 ? "it" : "them"} yourself if the new database needs ${open.length === 1 ? "it" : "them"}.`,
    );
    if (found.database !== model.database)
      lines.push(
        `${open.length === 1 ? "It comes" : "They come"} from the original ${dialectOf(found).label} database, and may not work as written.`,
      );
    const written = namesIn(model);
    if (open.some((i) => isUsed(i, written)))
      lines.push(
        "Create the types, sequences, and functions before running this DDL. Statements that use them fail without them.",
      );
    for (const item of open) {
      const details = describeItem(item).map(say);
      const body = details.length === 0 ? "" : `: ${details.join("; ")}`;
      lines.push(`  ${say(noteText({ ...item, review: true }).kind)} ${placeText(item)}${body}`);
    }
  }
  if (unchecked.length > 0) {
    lines.push(
      "NOT CHECKED: kasasagi couldn't check whether the original database has the following. If it does, they aren't in this DDL.",
    );
    for (const item of unchecked)
      lines.push(`  ${placeText(item)}: ${describeItem(item).map(say).join("; ")}`);
  }
  if (elsewhere.length > 0)
    lines.push(
      `${elsewhere.length}${open.length > 0 ? " more" : ""} ${elsewhere.length === 1 ? "definition" : "definitions"} ${couldNot(elsewhere)} ${elsewhere.length === 1 ? "belongs" : "belong"} to tables that aren't in this model: ${ownersOf(elsewhere).map(visible).join(", ")}`,
    );
  if (handled.length > 0)
    lines.push(
      lines.length > 0
        ? `${handled.length} more ${handled.length === 1 ? "is" : "are"} marked as handled.`
        : `${definitions(handled.length)} ${couldNot(handled)} ${handled.length === 1 ? "is" : "are"} marked as handled.`,
    );
  return lines;
}

/** DDL の中で、型、シーケンス、関数の名前が出てくる所 */
const namesIn = (model: Model): string =>
  [
    ...model.domains.map((d) => d.type),
    ...model.tables.flatMap((t) => t.columns.flatMap((c) => [c.type ?? "", c.default ?? ""])),
    ...model.views.flatMap((v) => v.sql),
  ].join("\n");

/** DDL が使っている型、シーケンス、関数か。名前が出てくるかだけを見る */
function isUsed({ code, name }: NotImportedItem, written: string): boolean {
  if (code !== "type" && code !== "sequence" && code !== "routine") return false;
  // PostgreSQL の関数の名前には、引数の型が付いている
  const plain = code === "routine" ? name.replace(/\(.*$/s, "") : name;
  if (plain === "") return false;
  const escaped = plain.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_$])${escaped}(?![\\p{L}\\p{N}_$])`, "u").test(written);
}

/** DDL の初めの説明のうしろに、一覧を足す。1 件は必ず 1 行。改行などを残すと、コメントの外に出て SQL として動く */
export function withNotice(ddl: string, lines: readonly string[]): string {
  if (lines.length === 0) return ddl;
  // はじめの 2 行は、モデルの名前と DB の種類
  const end = ddl.indexOf("\n", ddl.indexOf("\n") + 1) + 1;
  const added = ["--", ...lines.map((line) => safeLine(`-- ${line}`))].map((line) => `${line}\n`).join("");
  return ddl.slice(0, end) + added + ddl.slice(end);
}
