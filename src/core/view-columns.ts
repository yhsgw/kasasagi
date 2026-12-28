// ビューのカラムの候補を、SELECT 文から作る。入れるかどうかは、利用者が決める。
import { type Message, message } from "../i18n/message.ts";
import { dialectOf } from "./dialects/index.ts";
import { type Model, resolveType, type View, type ViewColumn } from "./model.ts";
import type { Output, Query, Source } from "./sql/query.ts";
import { queryOf, targetFinder } from "./views.ts";

export interface PlannedColumn {
  /** 名前が分からなければ、空にする */
  column: ViewColumn;
  /** 今のビューにもあるカラムか */
  known: boolean;
}

export interface ColumnPlan {
  columns: PlannedColumn[];
  /** 今のビューにだけあるカラム */
  removed: string[];
}

const UNKNOWN_STAR = message("read.unknownStar");

/** 読み取れなければ、理由を返す */
export function planColumns(model: Model, view: View): ColumnPlan | { problem: Message } {
  const query = queryOf(model.database, view.sql);
  if (query.problem !== undefined) return { problem: query.problem.text };
  if (!query.outputs?.length) return { problem: message("read.unknownColumns") };

  const find = targetFinder(model);
  const items = new Map<string, readonly ViewColumn[]>(model.views.map((v) => [v.name, v.columns]));
  // 型ドメインは、元の型にする。ビューのカラムには書けない
  for (const t of model.tables)
    items.set(
      t.name,
      t.columns.map((c) => ({ name: c.name, logicalName: c.logicalName, type: resolveType(model, c) })),
    );
  /** モデルにあり、カラムも書いてあるものだけ */
  const columnsOf = (source: Source | undefined): readonly ViewColumn[] | undefined => {
    const target = source && find(source.path, view.name);
    const columns = typeof target === "object" ? items.get(target.name) : undefined;
    return columns?.length ? columns : undefined;
  };

  const read: ViewColumn[] = [];
  for (const output of query.outputs) {
    if (!output.star) {
      read.push(plain(output, columnsOf, dialectOf(model).views.names));
      continue;
    }
    const lists = mergesColumns(query) ? [] : (output.from?.sources ?? []).map(columnsOf);
    if (lists.length === 0 || lists.includes(undefined)) return { problem: UNKNOWN_STAR };
    for (const c of lists.flatMap((l) => l ?? [])) read.push(shown(c, c.name));
  }

  const key = (name: string) => name.toLowerCase();
  const old = new Map(view.columns.map((c) => [key(c.name), c]));
  const columns = read.map((c): PlannedColumn => {
    const before = c.name === "" ? undefined : old.get(key(c.name));
    // 型のほかは、利用者が書いたものを残す
    return before ? { column: { ...c, ...before, ...typeOf(c) }, known: true } : { column: c, known: false };
  });
  const left = new Set(read.map((c) => key(c.name)));
  return { columns, removed: view.columns.filter((c) => !left.has(key(c.name))).map((c) => c.name) };
}

const typeOf = (c: ViewColumn) => (c.type === undefined ? {} : { type: c.type });

/** 元のカラムから、ビューでも同じ意味になるものだけを写す */
const shown = (c: ViewColumn, name: string): ViewColumn => ({
  name,
  ...(c.logicalName === undefined ? {} : { logicalName: c.logicalName }),
  ...typeOf(c),
});

/** 同じ名前のカラムを 1 つにまとめる JOIN があり、* の中身が単純な並びにならないか */
const mergesColumns = ({ tokens }: Query): boolean =>
  tokens.some((t) => t.kind === "word" && (t.value === "using" || t.value === "natural"));

function plain(
  { name = "", from }: Output,
  columnsOf: (source: Source | undefined) => readonly ViewColumn[] | undefined,
  names: "fold" | "insensitive" | "exact",
): ViewColumn {
  const wanted = from?.column;
  if (!from || wanted === undefined) return { name };
  const lists = from.sources.map(columnsOf);
  // 中身の分からない元が混ざっていると、そちらのカラムかもしれない
  if (lists.includes(undefined)) return { name };
  const same = (a: string, b: string) => (names === "exact" ? a === b : a.toLowerCase() === b.toLowerCase());
  const found = lists.flatMap((l) => l?.filter((c) => same(c.name, wanted)) ?? []);
  const [only] = found;
  if (!only || found.length > 1) return { name };
  return shown(only, same(name, only.name) ? only.name : name);
}
