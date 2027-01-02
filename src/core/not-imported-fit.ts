// 取り込めなかった定義の記録を、読んだ DB に合わせる。記録から除くのは、DB からなくなったと言い切れるものだけ。
// 比べた相手のテーブルは、比較で決めた組で、こちらの名前に直す。
import type { Renames } from "./compare/diff.ts";
import type { Other } from "./compare/evaluate.ts";
import { isNoteCode } from "./dialects/note-text.ts";
import type { NoteCode } from "./dialects/notes.ts";
import { itemsOf, type Model } from "./model.ts";
import {
  contentOf,
  identify,
  itemsFrom,
  type NotImported,
  type NotImportedItem,
  type RecordChange,
} from "./not-imported.ts";

/** 記録を作れる相手か。別のモデルのファイルには、取り込めなかった定義がない */
export const isFromDatabase = ({ theirs }: Pick<Other, "theirs">): boolean =>
  theirs.kind === "database" || theirs.kind === "file";

/** 読んだ DB か、DB から書き出したファイル */
export type Seen = Pick<Other, "model" | "skipped" | "partial" | "unsure">;
/** BigQuery の定義のファイルはテーブルごとなので、テーブルとして取り込めないものは、ファイルがないだけかもしれない */
const OWN_FILE: readonly NoteCode[] = ["externalTable", "snapshot", "notTable", "otherDataset"];
/** その名前のファイルを読んだか。テーブルに作り直したか、別の種類になった */
const isRead = ({ model, skipped }: Seen, name: string): boolean =>
  itemsOf(model).some((t) => t.name === name || `${model.schema}.${t.name}` === name) ||
  skipped.some((s) => OWN_FILE.includes(s.code) && s.name === name);
/** MariaDB の、期間の重なりを断るキー */
const isOverlaps = ({ code, details }: NotImportedItem): boolean =>
  (code === "constraint" || code === "primaryKey") && details.includes("WITHOUT OVERLAPS");
/** 読んだ中にない定義が、DB からなくなったと言い切れるか */
const isSure = (seen: Seen, { code, name }: NotImportedItem): boolean =>
  // 調べていないことは、その種類を調べられたかで見る。名前が種類でないもの(WITHOUT OVERLAPS)は、
  // 調べられない間は、読むたびにテーブルごとに出るので、出なければ調べられている
  isSureOf(seen, code === "notChecked" && isNoteCode(name) ? name : code) &&
  !(seen.model.database === "bigquery" && OWN_FILE.includes(code) && !isRead(seen, name));
const isSureOf = ({ partial, unsure, skipped }: Seen, code: NoteCode): boolean =>
  // SQLite のファイルには、まだ反映していない変更が入っていないことがある
  !partial && !unsure?.includes(code) && !skipped.some((s) => s.code === "wal");

/** 相手にもあるテーブルとビュー。相手の名前から、こちらの名前を引く */
function namesOf(model: Model, other: Model, tables: Renames["tables"]): Map<string, string> {
  const theirs = new Set(itemsOf(other).map((t) => t.name));
  const taken = new Set(tables.values());
  return new Map(
    itemsOf(model).flatMap(({ name }): [string, string][] => {
      const same = tables.get(name) ?? (taken.has(name) ? undefined : name);
      return same !== undefined && theirs.has(same) ? [[same, name]] : [];
    }),
  );
}

/** 相手の一覧を、こちらの名前にしたもの。図にないテーブルのものは、DDL に関わらないので省く */
function itemsIn(other: Other, names: ReadonlyMap<string, string>): NotImportedItem[] {
  return itemsFrom(other.model, other.skipped).flatMap((item) => {
    if (item.table === undefined) return [item];
    const table = names.get(item.table);
    return table === undefined ? [] : [{ ...item, table }];
  });
}

export interface Fit {
  added: number;
  /** 中身の変わったもの */
  changed: number;
  gone: number;
  /** 記録を合わせる変更 */
  set: NonNullable<RecordChange["set"]>;
}

/**
 * 相手と記録の違い。owners を渡すと、そのテーブルとビューのものだけを見る。
 * 相手にないテーブルのものと、見えていないだけかもしれないものは、なくなったとはみなさない
 */
export function fitTo(
  found: NotImported | undefined,
  model: Model,
  other: Other,
  tables: Renames["tables"],
  owners?: ReadonlySet<string>,
): Fit {
  const names = namesOf(model, other.model, tables);
  const isSeen = new Set(names.values());
  const isAsked = ({ table }: NotImportedItem) => !owners || (table !== undefined && owners.has(table));
  const before = found?.notImported ?? [];
  // 記録にその種類の定義があれば、前に調べてある。調べられない相手と合わせても、調べていないことにはしない。
  // なければ、調べて 0 件だったのか、調べていないのかが分からないので、足す。
  // 選んで取り入れるテーブルの今の定義は、前に調べてあっても、調べていない
  const isChecked = (i: NotImportedItem) =>
    i.code === "notChecked" &&
    !owners &&
    !before.some((b) => b.code === i.code && b.name === i.name) &&
    before.some((b) => (i.table === undefined ? b.code === i.name : b.table === i.table && isOverlaps(b)));
  const theirItems = itemsIn(other, names).filter((i) => isAsked(i) && !isChecked(i));
  const items = identify(theirItems, before);
  const ids = new Set(items.map((i) => i.id));
  const byId = new Map(before.map((i) => [i.id, i]));
  // 持ち主のないものは、持ち主がこちらの図にないだけで、相手にはあるかもしれない
  const theirs = new Set(itemsFrom(other.model, other.skipped).map((i) => JSON.stringify([i.code, i.name])));
  // 変換する前の DB のものは、変換した先になくても、もとの DB からなくなったとは言えない。すべて合わせるときは、利用者に件数を見せている
  const isOrigin = !owners || found?.database === other.model.database;
  const isGone = (item: NotImportedItem) =>
    isOrigin &&
    isSure(other, item) &&
    (item.table === undefined ? !theirs.has(JSON.stringify([item.code, item.name])) : isSeen.has(item.table));
  const gone = before.filter((i) => isAsked(i) && !ids.has(i.id) && isGone(i));
  const replaced = new Set([...ids, ...gone.map((i) => i.id)]);
  const isLeft = before.some((i) => !replaced.has(i.id));
  const isChanged = (i: NotImportedItem) => {
    const old = byId.get(i.id);
    return old !== undefined && contentOf(old) !== contentOf(i);
  };
  return {
    added: items.filter((i) => !byId.has(i.id)).length,
    changed: items.filter(isChanged).length,
    gone: gone.length,
    set: {
      // 変換したモデルの記録に、変換する前の DB のものが残っていれば、そちらの種類のままにする
      database: found && isLeft ? found.database : model.database,
      known: gone.map((i) => i.id),
      items,
    },
  };
}

/** 取り込んだときの名前から、DB でのテーブルの名前を探す */
function ownerIn(names: ReadonlySet<string>, { name }: NotImportedItem): string | undefined {
  if (names.has(name)) return name;
  for (let at = name.lastIndexOf("."); at > 0; at = name.lastIndexOf(".", at - 1))
    if (names.has(name.slice(0, at))) return name.slice(0, at);
  return undefined;
}

/**
 * 取り込んだ DB で、図を置き換えるときの変更。present は、置き換える前の図。
 * 見えていないだけかもしれないものは、持ち主が取り込んだ図にあれば残す。持ち主のないものは、同じ名前のテーブルが 1 つでも
 * あれば残す。別の DB を取り込んだときに、前の DB のものが残り続けないようにするため
 */
export function replaceBy(
  before: Pick<NotImported, "database" | "notImported">,
  present: Model,
  seen: Seen,
): NonNullable<RecordChange["set"]> {
  const { model } = seen;
  const names = new Set(itemsOf(model).map((t) => t.name));
  // 図での名前は、取り込むと DB の名前に戻る
  const placed = before.notImported.map(({ table, ...item }): NotImportedItem => {
    const owner = table === undefined || names.has(table) ? table : ownerIn(names, item);
    return owner === undefined ? item : { ...item, table: owner };
  });
  const isLost = new Set(
    before.notImported.filter((i, n) => i.table !== undefined && placed[n]?.table === undefined),
  );
  const items = identify(itemsFrom(model, seen.skipped), placed);
  const ids = new Set(items.map((i) => i.id));
  const isAlike =
    itemsOf(present).some((t) => names.has(t.name)) || placed.some((i) => i.table !== undefined);
  const kept = placed.filter(
    (item, n) =>
      before.database === model.database &&
      !ids.has(item.id) &&
      !isSure(seen, item) &&
      (item.table !== undefined || (isAlike && !isLost.has(before.notImported[n] as NotImportedItem))),
  );
  const known = before.notImported.map((i) => i.id);
  return { database: model.database, known, items: [...items, ...kept] };
}
