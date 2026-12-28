// 編集の前後のモデルを比べて、何が変わったかを短い言葉で表す。
// 編集は変えたところだけを作り直すので、同じオブジェクトなら変わっていないとみなせる。
import { type Message, message, paragraph, type Text } from "../i18n/message.ts";
import { type Item, isView, itemsOf, type Model, own, relationKey } from "./model.ts";
import { viewsNaming } from "./views.ts";

export interface Change {
  /** 変わったテーブルとビューのうち、変えたあとのモデルにあるもの */
  tables: string[];
  /** テーブルの内容は変わらず、リレーションだけが変わったときの relationKey の値 */
  relations: string[];
  text: Text;
}

const label = (t: Item): string => t.logicalName ?? t.name;

function moved(a: Model, b: Model, name: string): boolean {
  const [p, q] = [own(a.layout, name), own(b.layout, name)];
  return p?.x !== q?.x || p?.y !== q?.y;
}

/**
 * from から to へ変わったところ。undone は、from が編集後、to が編集前(元に戻したとき)なら真。
 * 追加や削除は、利用者が行った編集の向きで表す。
 */
export function describeChange(from: Model, to: Model, undone = true): Change {
  const items = itemsOf(to);
  const old = new Map(itemsOf(from).map((t) => [t.name, t]));
  const now = new Map(items.map((t) => [t.name, t]));
  const gone = itemsOf(from).filter((t) => !now.has(t.name));
  const changed: Item[] = [];
  const appeared: Item[] = [];
  for (const t of items) {
    const before = old.get(t.name);
    if (before) {
      if (before !== t || moved(from, to, t.name)) changed.push(t);
      continue;
    }
    // 名前だけが変わったテーブルは、カラムの並びが同じものを指したまま残る
    const renamed = gone.findIndex((g) => g.columns === t.columns);
    if (renamed < 0) appeared.push(t);
    else {
      gone.splice(renamed, 1);
      changed.push(t);
    }
  }

  const found = new Set([...changed, ...appeared]);
  const tables = items.filter((t) => found.has(t)).map((t) => t.name);
  const count = found.size + gone.length;
  if (count > 0) {
    const [added, deleted] = undone ? [gone, appeared] : [appeared, gone];
    const what = count === 1 ? label([...found, ...gone][0] as Item) : countItems([...found, ...gone]);
    const text =
      added.length === count
        ? message("change.added", { what })
        : deleted.length === count
          ? message("change.deleted", { what })
          : what;
    return { tables, relations: [], text };
  }

  const known = new Set(from.relations);
  const left = new Set(to.relations);
  const relations = to.relations.filter((r) => !known.has(r));
  const all = relations.length > 0 ? relations : from.relations.filter((r) => !left.has(r));
  if (all.length > 0) {
    const text =
      all.length === 1
        ? message("change.relationship", { name: all[0]?.name ?? "" })
        : message("change.relationships", { count: all.length });
    return { tables: [], relations: relations.map(relationKey), text };
  }
  return {
    tables: [],
    relations: [],
    text: from.domains === to.domains ? message("change.settings") : message("change.domains"),
  };
}

/** 「2 テーブル」「3 ビュー」。両方あれば「5 個」 */
export function countItems(items: readonly Item[]): Message {
  const [count, views] = [items.length, items.filter(isView).length];
  return message(views === 0 ? "common.tables" : views === count ? "common.views" : "common.items", {
    count,
  });
}

/** 改名か削除で SELECT 文に古い名前が残るビューを、知らせる文。なければ undefined */
export function describeImpact(before: Model, after: Model): Text | undefined {
  if (before.views.length === 0) return undefined;
  const sqls = new Set(after.views.map((v) => v.sql));
  // 編集で残ったビューだけを見る。取り込みでは、全部が入れ替わる
  const left = before.views.filter((v) => sqls.has(v.sql)).map((v) => v.name);
  if (left.length === 0) return undefined;
  const afterItems = itemsOf(after);
  const now = new Map(afterItems.map((t) => [t.name, t]));
  const old = new Set(itemsOf(before).map((t) => t.name));

  for (const t of itemsOf(before)) {
    const next = now.get(t.name);
    if (!next) {
      const renamed = afterItems.find((x) => !old.has(x.name) && x.columns === t.columns);
      const text = tell(
        t.name,
        viewsNaming(before, t.name, left),
        renamed && { from: t.name, to: renamed.name },
      );
      if (text) return text;
      continue;
    }
    if (next.columns === t.columns) continue;
    const names = new Set(next.columns.map((c) => c.name));
    const at = t.columns.findIndex((c) => !names.has(c.name));
    const column = t.columns[at]?.name;
    if (column === undefined) continue;
    const same = next.columns.length === t.columns.length;
    const users = viewsNaming(before, t.name, left, column);
    const text = tell(
      column,
      users,
      same && { from: `${t.name}.${column}`, to: next.columns[at]?.name ?? "" },
    );
    if (text) return text;
  }
  return undefined;
}

const SHOWN = 5;

function tell(
  name: string,
  views: readonly string[],
  renamed: { from: string; to: string } | false | undefined,
): Text | undefined {
  if (views.length === 0) return undefined;
  const count = views.length;
  const more = count > SHOWN ? [message("common.more", { count: count - SHOWN })] : [];
  const text = message("impact.views", { name, count, views: [...views.slice(0, SHOWN), ...more] });
  return renamed ? paragraph(message("impact.renamed", renamed), text) : text;
}

/** 削除したもののほかに、一緒に消えたもの。なければ undefined */
export function lostByRemoval(before: Model, after: Model): readonly Message[] | undefined {
  const left = new Set(after.relations.map(relationKey));
  const survivors = new Map(itemsOf(after).map((t) => [t.name, t]));
  const relations = before.relations.filter(
    (r) => !left.has(relationKey(r)) && (r.parent.table !== r.child.table || survivors.has(r.child.table)),
  ).length;
  let [uniques, indexes, security, checks] = [0, 0, false, false];
  const uniquesOf = (t: Item) => (isView(t) ? 0 : (t.uniques?.length ?? 0));
  for (const t of itemsOf(before)) {
    const now = survivors.get(t.name);
    if (!now) continue;
    uniques += uniquesOf(t) - uniquesOf(now);
    indexes += (t.indexes?.length ?? 0) - (now.indexes?.length ?? 0);
    // ビューの種類を変えると外れる。権限の指定がなくなると、見える範囲が変わる
    if (isView(t) && isView(now)) {
      security ||= t.security !== undefined && now.security === undefined;
      checks ||= t.checkOption !== undefined && now.checkOption === undefined;
    }
  }
  const lost = [
    relations > 0 && message("change.relationships", { count: relations }),
    uniques > 0 && message("change.uniques", { count: uniques }),
    indexes > 0 && message("change.indexes", { count: indexes }),
    security && message("change.security"),
    checks && message("change.checkOption"),
  ].filter((x) => x !== false);
  return lost.length > 0 ? lost : undefined;
}
