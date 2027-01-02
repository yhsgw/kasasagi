// 取り込めなかった定義の記録を、比べた相手の DB に合わせる。相手のテーブルは、比較で決めた組で、こちらの名前に直す。
import type { Renames } from "./compare/diff.ts";
import type { Other } from "./compare/evaluate.ts";
import { itemsOf, type Model } from "./model.ts";
import {
  contentOf,
  itemsFrom,
  type NotImported,
  type NotImportedItem,
  type RecordChange,
} from "./not-imported.ts";

/** 記録を作れる相手か。別のモデルのファイルには、取り込めなかった定義がない */
export const isFromDatabase = ({ theirs }: Pick<Other, "theirs">): boolean =>
  theirs.kind === "database" || theirs.kind === "file";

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
 * 相手にないテーブルのものと、権限が足りず見えていないかもしれないものは、なくなったとはみなさない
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
  const items = itemsIn(other, names).filter(isAsked);
  const ids = new Set(items.map((i) => i.id));
  const before = found?.notImported ?? [];
  const byId = new Map(before.map((i) => [i.id, i]));
  const gone = other.partial
    ? []
    : before.filter((i) => isAsked(i) && !ids.has(i.id) && (i.table === undefined || isSeen.has(i.table)));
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
