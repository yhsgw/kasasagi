// 取り入れる操作のテストで使う。モデルをでたらめに変えた相手を作り、守るはずの性質を確かめる。
// 乱数は種から決まるので、失敗したら、出た種で同じことを繰り返せる。
import { expect } from "vitest";
import { adopt as adoptWith } from "../src/core/compare/adopt.ts";
import { choose, everything, type Plan, planAll, unchoose } from "../src/core/compare/choose.ts";
import type { Difference, Renames } from "../src/core/compare/diff.ts";
import { compareWith, contentOf, NO_RENAMES, type Other } from "../src/core/compare/evaluate.ts";
import { follow, renamesBetween, startLineage } from "../src/core/compare/lineage.ts";
import { type Pairing, renamesFrom } from "../src/core/compare/renames.ts";
import type { Skipped } from "../src/core/dialects/dialect.ts";
import { dialectOf } from "../src/core/dialects/index.ts";
import { atMostOne, hasParentKey, uniqueKeys } from "../src/core/dialects/keys.ts";
import { defaultPrimaryKeyName } from "../src/core/dialects/postgresql/check.ts";
import * as edit from "../src/core/edit.ts";
import { EditError } from "../src/core/edit.ts";
import { validateModel } from "../src/core/file.ts";
import { placeAdded } from "../src/core/layout.ts";
import {
  CARDINALITIES,
  type Database,
  emptyModel,
  freeName,
  type Item,
  isView,
  itemsOf,
  type Model,
  own,
  type Relation,
  relationKey,
  resolveType,
  type Table,
  type View,
} from "../src/core/model.ts";
import { viewSources } from "../src/core/views.ts";
import { random } from "./generate.ts";
import { checkDesign } from "./texts.ts";

type Rand = () => number;

/** 画面と同じように、足したものを図に置く */
const adopt = (plan: Plan, mine: Model, chosen: ReadonlySet<string>) =>
  adoptWith(plan, mine, chosen, placeAdded);
const pick = <T>(rand: Rand, items: readonly T[]): T | undefined => items[Math.floor(rand() * items.length)];
const some = <T>(rand: Rand, items: readonly T[], rate = 0.5): T[] => items.filter(() => rand() < rate);
const maybeReversed = <T>(rand: Rand, items: readonly T[]): readonly T[] =>
  rand() < 0.4 ? items.toReversed() : items;

/** 種類の名前と、値。どの DB でも、型とデフォルトが合う組にしている */
const TYPES: Record<Database, readonly [type: string, defaults: readonly string[]][]> = {
  postgresql: [
    ["integer", ["0", "1"]],
    ["bigint", ["5"]],
    ["text", ["'a'", "'b'"]],
    ["varchar(20)", ["'x'"]],
    ["numeric(10,2)", ["0"]],
    ["timestamptz", ["now()"]],
  ],
  mysql: [
    ["int", ["0", "1"]],
    ["bigint", ["5"]],
    ["varchar(20)", ["'x'", "'y'"]],
    ["varchar(50)", ["'a'"]],
    ["decimal(10,2)", ["0.00"]],
    ["datetime", ["CURRENT_TIMESTAMP"]],
  ],
  mariadb: [
    ["int", ["0", "1"]],
    ["bigint", ["5"]],
    ["varchar(20)", ["'x'", "'y'"]],
    ["varchar(50)", ["'a'"]],
    ["decimal(10,2)", ["0.00"]],
    ["datetime", ["CURRENT_TIMESTAMP"]],
  ],
  sqlite: [
    ["INTEGER", ["0", "1"]],
    ["TEXT", ["'a'", "'b'"]],
    ["REAL", ["1.5"]],
    ["NUMERIC", ["0"]],
  ],
  bigquery: [
    ["INT64", ["0", "1"]],
    ["STRING", ["'a'", "'b'"]],
    ["DATE", ["CURRENT_DATE()"]],
    ["TIMESTAMP", ["CURRENT_TIMESTAMP()"]],
  ],
};
const WORDS = ["顧客", "注文", "明細", "在庫", "備考", "状態"];

const quote = (database: Database, name: string): string =>
  ["mysql", "mariadb", "bigquery"].includes(database) ? `\`${name}\`` : `"${name.replaceAll('"', '""')}"`;

/** テーブルのカラムを、そのまま読むだけのビュー */
export function plainView(database: Database, name: string, t: Table, names: readonly string[]): View {
  const q = (n: string) => quote(database, n);
  return {
    name,
    sql: [
      "SELECT",
      ...names.map((n, i) => `  t.${q(n)}${i < names.length - 1 ? "," : ""}`),
      `FROM ${q(t.name)} t`,
    ],
    columns: names.map((n) => ({ name: n })),
  };
}

/** 種類ごとの、1 回の変更。できないときは EditError を投げるか、同じモデルを返す */
type Change = (m: Model, rand: Rand) => Model;
const column = (rand: Rand, t: Table | undefined) => t && pick(rand, t.columns)?.name;

/** 主キーに名前のある DB か */
const namesKeys = ({ database }: Model): boolean => database === "postgresql" || database === "sqlite";
/** 主キーの名前だけを変える。画面には、名前を変える操作がない */
const nameKey = (m: Model, table: string, name: string | undefined): Model => ({
  ...m,
  tables: m.tables.map((t) =>
    t.name === table && t.primaryKey
      ? { ...t, primaryKey: { ...(name === undefined ? {} : { name }), columns: t.primaryKey.columns } }
      : t,
  ),
});
/** 書かないか、既定と同じ名前を書くか、別の名前を書く */
const someKeyName = (rand: Rand, table: string): string | undefined =>
  pick(rand, [undefined, defaultPrimaryKeyName(table), `${table.slice(0, 20)}_id_pk`]);

const CHANGES: Record<string, Change> = {
  addTable: (m) => edit.addTable(m, { x: 0, y: 0 }).model,
  renameTable(m, rand) {
    const t = pick(rand, m.tables);
    if (!t) return m;
    const names = itemsOf(m).map((x) => x.name);
    // DB でテーブルを改名しても、主キーは、付いていた名前のまま残る
    const kept = m.database === "postgresql" && rand() < 0.5;
    const from = kept ? nameKey(m, t.name, t.primaryKey?.name ?? defaultPrimaryKeyName(t.name)) : m;
    return edit.renameTable(from, t.name, freeName(`${t.name.slice(0, 20)}_new`, names));
  },
  primaryKeyName(m, rand) {
    const t = pick(
      rand,
      m.tables.filter((x) => x.primaryKey),
    );
    return t && namesKeys(m) ? nameKey(m, t.name, someKeyName(rand, t.name)) : m;
  },
  deleteTable(m, rand) {
    const t = pick(rand, m.tables);
    return t ? edit.deleteTable(m, t.name) : m;
  },
  describe(m, rand) {
    const t = pick(rand, itemsOf(m));
    if (!t) return m;
    const patch = pick(rand, [
      { logicalName: pick(rand, WORDS) },
      { logicalName: undefined, comment: undefined },
      { logicalName: pick(rand, WORDS), comment: "説明\n2 行目" },
    ]) as { logicalName?: string; comment?: string };
    const c = rand() < 0.6 ? pick(rand, t.columns)?.name : undefined;
    if (isView(t))
      return c === undefined ? edit.updateView(m, t.name, patch) : edit.updateViewColumn(m, t.name, c, patch);
    return c === undefined ? edit.updateTable(m, t.name, patch) : edit.updateColumn(m, t.name, c, patch);
  },
  addColumn(m, rand) {
    const t = pick(rand, m.tables);
    return t ? edit.addColumn(m, t.name, Math.floor(rand() * (t.columns.length + 1))) : m;
  },
  renameColumn(m, rand) {
    const t = pick(rand, m.tables);
    const c = column(rand, t);
    if (!t || !c) return m;
    const names = t.columns.map((x) => x.name);
    return edit.renameColumn(m, t.name, c, freeName(`${c.slice(0, 20)}_new`, names));
  },
  deleteColumn(m, rand) {
    const t = pick(rand, m.tables);
    const c = column(rand, t);
    return t && c && t.columns.length > 1 ? edit.deleteColumn(m, t.name, c) : m;
  },
  moveColumn(m, rand) {
    const t = pick(rand, m.tables);
    const c = column(rand, t);
    return t && c ? edit.moveColumn(m, t.name, c, rand() < 0.5 ? 1 : -1) : m;
  },
  type(m, rand) {
    const t = pick(rand, m.tables);
    const c = column(rand, t);
    const [type, defaults] = pick(rand, TYPES[m.database]) ?? [];
    if (!t || !c || !type) return m;
    const initial = rand() < 0.3 ? pick(rand, defaults ?? []) : undefined;
    return edit.updateColumn(m, t.name, c, { type, default: initial, identity: undefined });
  },
  required(m, rand) {
    const t = pick(rand, m.tables);
    const c = t && pick(rand, t.columns);
    return t && c ? edit.updateColumn(m, t.name, c.name, { notNull: c.notNull ? undefined : true }) : m;
  },
  identity(m, rand) {
    const t = pick(rand, m.tables);
    const c = t && pick(rand, t.columns);
    if (!t || !c || dialectOf(m).identities.length === 0) return m;
    const identity = c.identity ? undefined : pick(rand, dialectOf(m).identities)?.[0];
    const type = TYPES[m.database][0]?.[0] as string;
    return edit.updateColumn(m, t.name, c.name, {
      identity,
      ...(identity ? { type, default: undefined } : {}),
    });
  },
  domain(m, rand) {
    const type = pick(rand, TYPES[m.database])?.[0] as string;
    const d = pick(rand, m.domains);
    const how = rand();
    if (!d || how < 0.2) return edit.addDomain(m, { name: `型${m.domains.length}`, type });
    if (how < 0.5)
      return edit.updateDomain(m, d.name, { ...d, type, comment: rand() < 0.5 ? "説明" : undefined });
    if (how < 0.6) return edit.deleteDomain(m, d.name);
    const t = pick(rand, m.tables);
    const c = t && pick(rand, t.columns);
    return t && c && !c.identity
      ? edit.updateColumn(m, t.name, c.name, { domain: d.name, default: undefined })
      : m;
  },
  primaryKey(m, rand) {
    const t = pick(rand, m.tables);
    const c = column(rand, t);
    return t && c ? edit.setPrimaryKey(m, t.name, c, !t.primaryKey?.columns.includes(c)) : m;
  },
  unique: (m, rand) => key(m, rand, true),
  index: (m, rand) => key(m, rand, false),
  /** 名前を、別のテーブルのインデックスへ移す */
  moveName(m, rand) {
    const from = pick(
      rand,
      m.tables.filter((t) => (t.indexes?.length ?? 0) > 0),
    );
    const to = pick(
      rand,
      m.tables.filter((t) => t !== from && t.columns.length > 0),
    );
    const index = from?.indexes?.[0];
    const c = column(rand, to);
    if (!from || !to || !index || !c) return m;
    const next = edit.putIndex(m, from.name, 0, undefined);
    return edit.putIndex(next, to.name, to.indexes?.length ?? 0, {
      name: index.name,
      columns: [{ name: c }],
    });
  },
  addRelation(m, rand) {
    const [parent, child] = [pick(rand, m.tables), pick(rand, m.tables)];
    const keys = parent && pick(rand, uniqueKeys(parent));
    const columns = child && some(rand, child.columns).slice(0, keys?.length);
    if (!parent || !child || !keys || columns?.length !== keys.length) return m;
    // 画面ではキーの並びになるが、取り込んだものや、別の DB から変えたものは、違うことがある
    const pairs = maybeReversed(rand, keys).map((p, i) => ({ parent: p, child: columns[i]?.name as string }));
    return edit.addRelation(m, { parent: parent.name, child: child.name, pairs }).model;
  },
  /** 2 つのカラムのキーを作り、新しいカラムから参照する。キーの並びは、あとで変わることがある */
  addComposite(m, rand) {
    const [parent, child] = [pick(rand, m.tables), pick(rand, m.tables)];
    const keys = parent && maybeReversed(rand, some(rand, parent.columns)).slice(0, 2);
    if (!parent || !child || keys?.length !== 2 || dialectOf(m).noIndexes) return m;
    const name = freeName(`${parent.name.slice(0, 20)}_key`, edit.objectNames(m, parent.name));
    const columns = keys.map((c) => c.name);
    const keyed = edit.putUnique(m, parent.name, parent.uniques?.length ?? 0, { name, columns });
    const names = child.columns.map((c) => c.name);
    const pairs = maybeReversed(rand, columns).map((p, i) => ({
      parent: p,
      child: freeName(`ref_${i}`, names),
      create: true,
    }));
    return edit.addRelation(keyed, { parent: parent.name, child: child.name, pairs }).model;
  },
  /** キーの並びを逆にし、それを参照するリレーションも、同じ名前のまま逆にする */
  reverseKey(m, rand) {
    const r = pick(
      rand,
      m.relations.filter((x) => x.parent.columns.length > 1),
    );
    if (!r) return m;
    const isSame = (columns: readonly string[]) =>
      columns.toSorted().join("\n") === r.parent.columns.toSorted().join("\n");
    const flip = <T extends { columns: string[] }>(x: T): T =>
      isSame(x.columns) ? { ...x, columns: x.columns.toReversed() } : x;
    return {
      ...m,
      tables: m.tables.map((t) =>
        t.name === r.parent.table
          ? { ...t, primaryKey: t.primaryKey && flip(t.primaryKey), uniques: t.uniques?.map(flip) }
          : t,
      ),
      relations: m.relations.map((x) =>
        x.parent.table === r.parent.table && isSame(x.parent.columns)
          ? {
              ...x,
              parent: { ...x.parent, columns: x.parent.columns.toReversed() },
              child: { ...x.child, columns: x.child.columns.toReversed() },
            }
          : x,
      ),
    };
  },
  changeRelation(m, rand) {
    const r = pick(rand, m.relations);
    if (!r) return m;
    const how = rand();
    if (how < 0.3) return edit.deleteRelation(m, relationKey(r));
    if (how < 0.5) return edit.updateRelation(m, relationKey(r), { name: `${r.name.slice(0, 30)}_x` }).model;
    if (how < 0.7)
      return edit.updateRelation(m, relationKey(r), { childCardinality: pick(rand, CARDINALITIES) ?? "0..n" })
        .model;
    const onDelete = pick(rand, [undefined, "cascade", "restrict"] as const);
    return edit.updateRelation(m, relationKey(r), { onDelete }).model;
  },
  addView(m, rand) {
    const t = pick(
      rand,
      m.tables.filter((x) => x.columns.length > 0),
    );
    if (!t) return m;
    const name = freeName(
      "view_1",
      itemsOf(m).map((x) => x.name),
    );
    const view = plainView(
      m.database,
      name,
      t,
      t.columns.slice(0, 3).map((c) => c.name),
    );
    return { ...m, views: [...m.views, view], layout: { ...m.layout, [name]: { x: 0, y: 0 } } };
  },
  renameView(m, rand) {
    const v = pick(rand, m.views);
    return v
      ? edit.renameView(
          m,
          v.name,
          freeName(
            `${v.name}_new`,
            itemsOf(m).map((x) => x.name),
          ),
        )
      : m;
  },
  deleteView(m, rand) {
    const v = pick(rand, m.views);
    return v ? edit.deleteView(m, v.name) : m;
  },
  /** 同じ名前の、テーブルとビューを入れ替える */
  swapKind(m, rand) {
    const [t, source] = [pick(rand, m.tables), pick(rand, m.tables)];
    if (!t || !source || t === source || source.columns.length === 0) return m;
    const next = edit.deleteTable(m, t.name);
    const view = plainView(m.database, t.name, source, [source.columns[0]?.name as string]);
    return { ...next, views: [...next.views, view], layout: { ...next.layout, [t.name]: { x: 0, y: 0 } } };
  },
  changeView(m, rand) {
    const v = pick(rand, m.views);
    const t = pick(
      rand,
      m.tables.filter((x) => x.columns.length > 0),
    );
    if (!v || !t) return m;
    const next = plainView(
      m.database,
      v.name,
      t,
      some(rand, t.columns, 0.7).map((c) => c.name),
    );
    if (next.columns.length === 0) return m;
    const changed = edit.setViewColumns(m, v.name, next.columns);
    return edit.setViewSql(changed, v.name, next.sql.join("\n"));
  },
  viewSetting(m, rand) {
    const v = pick(rand, m.views);
    const { views, storage } = dialectOf(m);
    if (!v) return m;
    if (views.materialized && rand() < 0.4) return edit.setMaterialized(m, v.name, !v.materialized);
    if (!v.materialized) {
      if (views.security && rand() < 0.5)
        return edit.updateView(m, v.name, { security: v.security ? undefined : "invoker" });
      if (!views.checkOption) return m;
      return edit.updateView(m, v.name, { checkOption: v.checkOption ? undefined : "cascaded" });
    }
    const c = pick(rand, v.columns)?.name;
    if (!c) return m;
    if (storage)
      return rand() < 0.5
        ? edit.updateStorage(m, v.name, { clusterBy: v.clusterBy ? undefined : [c] })
        : edit.updateView(m, v.name, { refreshMinutes: v.refreshMinutes ? undefined : 60 });
    if (v.indexes && rand() < 0.4) return edit.putIndex(m, v.name, 0, undefined);
    const name = freeName(`${v.name}_idx`, edit.objectNames(m, v.name));
    return edit.putIndex(m, v.name, v.indexes?.length ?? 0, { name, columns: [{ name: c }] });
  },
  storage(m, rand) {
    const { storage } = dialectOf(m);
    const t = pick(rand, m.tables);
    if (!storage || !t) return m;
    if (rand() < 0.5) {
      const columns = some(rand, t.columns)
        .slice(0, 2)
        .map((c) => c.name);
      return edit.updateStorage(m, t.name, { clusterBy: columns.length > 0 ? columns : undefined });
    }
    const date = t.columns.find((c) => resolveType(m, c) === "DATE")?.name;
    return edit.updateStorage(m, t.name, { partitionBy: t.partitionBy || !date ? undefined : date });
  },
};

function key(m: Model, rand: Rand, isUnique: boolean): Model {
  const t = pick(rand, m.tables);
  if (!t || dialectOf(m).noIndexes) return m;
  const list = (isUnique ? t.uniques : t.indexes) ?? [];
  const at = Math.floor(rand() * (list.length + 1));
  const old = list[at];
  const how = rand();
  const put = isUnique ? edit.putUnique : edit.putIndex;
  if (old && how < 0.4) return put(m, t.name, at, undefined);
  const name = freeName(`${t.name.slice(0, 20)}_${isUnique ? "key" : "idx"}`, edit.objectNames(m, t.name));
  if (old && how < 0.6) return put(m, t.name, at, { ...old, name } as never);
  const columns = maybeReversed(rand, some(rand, t.columns, 0.3).slice(0, 2)).map((c) => c.name);
  if (columns.length === 0) return m;
  const value = isUnique ? { columns } : { columns: columns.map((c) => ({ name: c })) };
  return put(m, t.name, at, { name: old?.name ?? name, ...value } as never);
}

export interface Scrambled {
  mine: Model;
  theirs: Model;
  /** 本当に改名したもの。利用者が決める組の代わりにする */
  pairings: Pairing[];
}

/** できない編集なら undefined */
function attempted(run: () => Model | undefined): Model | undefined {
  try {
    return run();
  } catch (e) {
    if (e instanceof EditError) return undefined;
    throw e;
  }
}

/**
 * でたらめに変える。改名は、開いている間の記録から求める。
 * settle は、変えるたびに直すこと。直せないときは undefined を返し、その変更をやめる
 */
export function scramble(
  base: Model,
  rand: Rand,
  times: number,
  settle: (m: Model) => Model | undefined = (m) => m,
): Scrambled {
  let named = structuredClone(base);
  if (namesKeys(base))
    for (const t of base.tables) if (rand() < 0.3) named = nameKey(named, t.name, someKeyName(rand, t.name));
  // 複合キーの参照は、例のモデルにほとんどないので、半分では、はじめから持たせる
  if (rand() < 0.5) {
    const composite = attempted(() => settle(CHANGES.addComposite?.(named, rand) ?? named));
    named = composite ?? named;
  }
  const mine = startLineage(placeAdded(named));
  let theirs = mine;
  const names = Object.keys(CHANGES);
  for (let done = 0, tried = 0; done < times && tried < times * 20; tried++) {
    const change = CHANGES[pick(rand, names) as string] as Change;
    const next = attempted(() => follow(theirs, (m) => settle(change(m, rand)) ?? m)) ?? theirs;
    if (next !== theirs) done++;
    theirs = next;
  }
  const { tables, columns } = renamesBetween(theirs, mine);
  const pairings: Pairing[] = [...tables].map(([to, from]) => ({ object: "table", mine: from, theirs: to }));
  for (const [t, map] of columns)
    for (const [to, from] of map)
      pairings.push({ object: "column", table: tables.get(t) ?? t, mine: from, theirs: to });
  return { mine, theirs, pairings };
}

/** DB に流して取り込んだときの形にする。型ドメイン、配置、手で決めた多重度は、DB には残らない */
export function asImported(m: Model): Model {
  return {
    ...m,
    name: "imported",
    domains: [],
    tables: m.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c) => ({ ...c, domain: undefined, type: resolveType(m, c) })),
      // PostgreSQL から取り込むと、既定の名前は書かない
      ...(t.primaryKey && m.database === "postgresql" && t.primaryKey.name === defaultPrimaryKeyName(t.name)
        ? { primaryKey: { columns: t.primaryKey.columns } }
        : {}),
    })),
    relations: m.relations.map((r) => {
      const child = m.tables.find((t) => t.name === r.child.table) as Table;
      return { ...r, childCardinality: atMostOne(child, r.child.columns) ? "0..1" : "0..n" };
    }),
    layout: {},
  };
}

export const otherOf = (
  model: Model,
  kind: "database" | "model",
  skipped: readonly Skipped[] = [],
): Other => ({ model, skipped, theirs: { kind, database: model.database } });

/** 選んだ改名のあとで残るはずの違いの、名前と内容。改名したものは、新しい名前で書く */
function keysAfter(plan: Plan, chosen: ReadonlySet<string>): string[] {
  const renamed = [...chosen]
    .map((id) => plan.differences.get(id) as Difference)
    .filter((d) => d.op === "rename");
  const tables = new Map(
    renamed.filter((d) => d.object === "table" || d.object === "view").map((d) => [d.name, String(d.theirs)]),
  );
  const columns = new Map(
    renamed.filter((d) => d.object === "column").map((d) => [`${d.table}\n${d.name}`, String(d.theirs)]),
  );
  const relations = new Map(
    renamed.filter((d) => d.object === "relation").map((d) => [`${d.table}\n${d.name}`, String(d.theirs)]),
  );
  return [...plan.differences.values()]
    .filter((d) => !chosen.has(d.id) && judgedAlone(plan, chosen)(d))
    .map((d) => {
      const table = d.table === undefined ? undefined : (tables.get(d.table) ?? d.table);
      const name =
        d.object === "table" || d.object === "view"
          ? (tables.get(d.name) ?? d.name)
          : d.object === "column"
            ? (columns.get(`${d.table}\n${d.name}`) ?? d.name)
            : d.object === "relation"
              ? (relations.get(`${d.table}\n${d.name}`) ?? d.name)
              : d.name;
      return describeKey({ ...d, name, ...(table === undefined ? {} : { table }) });
    })
    .sort();
}
/** 型と組で比べるデフォルトは、型だけを取り入れると、同じかどうかの判断が変わることがある。それを除く */
function judgedAlone(plan: Plan, chosen: ReadonlySet<string>): (d: Difference) => boolean {
  const ds = [...chosen].map((id) => plan.differences.get(id) as Difference);
  const tables = new Set(ds.filter((d) => d.field === "type").map((d) => d.table));
  for (const d of ds) if (d.op === "rename" && tables.has(d.name)) tables.add(String(d.theirs));
  const domain = ds.some((d) => d.object === "domain");
  return (d) => d.field !== "default" || !(domain || tables.has(d.table));
}
const describeKey = (d: Difference): string =>
  [d.op, d.object, d.table ?? "", d.name, d.field ?? "", d.certainty].join(" | ");

/** 取り入れたあとも残る改名の組 */
function pairingsAfter(plan: Plan, pairings: readonly Pairing[], chosen: ReadonlySet<string>): Pairing[] {
  const done = [...chosen]
    .map((id) => plan.differences.get(id) as Difference)
    .filter((d) => d.op === "rename");
  const tables = new Map(done.filter((d) => d.object !== "column").map((d) => [d.name, String(d.theirs)]));
  return pairings
    .filter(
      (p) =>
        // 同じ名前のリレーションやインデックスの改名は、カラムの改名ではない
        !done.some(
          (d) =>
            d.name === p.mine &&
            (p.object === "column"
              ? d.object === "column" && d.table === p.table
              : d.object === "table" || d.object === "view"),
        ),
    )
    .map((p) => (p.table === undefined ? p : { ...p, table: tables.get(p.table) ?? p.table }));
}

/** 参照先のキーを確かめた回数。0 なら、確かめたことにならない */
export const referable = { plans: 0, keys: 0 };

/**
 * 選んだものを取り入れて、次のことを確かめる。
 * モデルが成り立つ。選んだものだけが変わる。触っていないテーブル、配置、型ドメイン、多重度、論理名は変わらない。
 */
export function expectAdopted(plan: Plan, pairings: readonly Pairing[], chosen: ReadonlySet<string>): Model {
  const { mine, other } = plan;
  const before = structuredClone(mine);
  const { model } = adopt(plan, mine, chosen);
  expect(mine).toEqual(before);
  validateModel(JSON.parse(JSON.stringify(model)));

  const renames = renamesFrom(pairingsAfter(plan, pairings, chosen), model, other.model);
  const left = compareWith(model, other, renames).differences.filter(judgedAlone(plan, chosen));
  const found = beforeSettled(plan, chosen, left).map(describeKey);
  expect(withoutAutomatic(plan, chosen, found)).toEqual(
    withoutAutomatic(plan, chosen, keysAfter(plan, chosen)),
  );
  // 改名していなければ、残った違いの内容も同じ
  const ds = [...chosen].map((id) => plan.differences.get(id) as Difference);
  if (!ds.some((d) => d.op === "rename")) {
    const contents = new Map([...plan.differences.values()].map((d) => [d.id, contentOf(d)]));
    // 並びをそろえただけで、ほかは同じもの
    const isReordered = (d: Difference): boolean => {
      const old = plan.differences.get(d.id);
      // 名前とほかの所が両方違うと、変更ではなく、消えたものと増えたものになる
      const isWhole = d.op === "change" || d.op === "remove";
      if (d.object !== "relation" || !isWhole || d.field !== undefined || !old) return false;
      const [now, was] = [d.mine as Relation, old.mine as Relation];
      const back = withEnds(now, was);
      const before = contentOf(old);
      return (
        isSamePairs(now, was) &&
        mustReorder(model, back, mine, was) &&
        withLimits(contentOf({ ...d, mine: back }), before) === before
      );
    };
    // 並び順は足したカラムを含めて、ビューのカラムは論理名とコメントを含めて書くので変わる
    const changed = left.filter(
      (d) =>
        d.field !== "columnOrder" &&
        !isReordered(d) &&
        !(d.field === "columns" && ds.some((x) => x.table === d.name && x.field === "description")) &&
        contents.has(d.id) &&
        contents.get(d.id) !== withLimits(contentOf(d), contents.get(d.id) ?? ""),
    );
    expect(changed).toEqual([]);
  }
  expectKept(plan, model, ds);
  // どちらの側でも作れる外部キーは、一部だけを取り入れても、キーと並びが食い違わない
  if ([mine, other.model].every((m) => m.relations.every((r) => canRefer(m, r) && !isOutOfOrder(m, r))))
    expect(model.relations.filter((r) => isOutOfOrder(model, r)).map(relationKey)).toEqual([]);
  // どちらの側でも参照先がキーなら、一部だけを取り入れても、キーのままになる
  if ([mine, other.model].every((m) => m.relations.every((r) => canRefer(m, r)))) {
    expect(model.relations.filter((r) => !canRefer(model, r)).map(relationKey)).toEqual([]);
    for (const d of plan.differences.values()) referable.keys += d.object === "primaryKey" ? 1 : 0;
    referable.plans++;
  }
  return model;
}
/**
 * 名前のほかが同じものが、どちらかの側に 2 つ以上あると、どれの改名かが決まらず、消えたものと増えたものとして出る。
 * その 1 つを取り入れると、残りが 1 つずつになって、改名と決まることがある。初めに出ていた形に戻す。
 * 手元に残ったものの中身が変わっていないことは、expectKept が見る
 */
function beforeSettled(plan: Plan, chosen: ReadonlySet<string>, left: readonly Difference[]): Difference[] {
  const settled = new Map(left.map((d) => [d, settledFrom(plan, chosen, d)]));
  const names = new Set(
    [...settled].flatMap(([d, from]) => (from ? [`${d.object}\n${d.table}\n${d.name}`] : [])),
  );
  return left.flatMap((d) => {
    // 組が決まると、リレーションの子の件数の違いも、初めて出る
    if (d.field === "childCardinality" && names.has(`${d.object}\n${d.table}\n${d.name}`)) return [];
    return settled.get(d) ?? [d];
  });
}
function settledFrom(plan: Plan, chosen: ReadonlySet<string>, d: Difference): Difference[] | undefined {
  if (d.op !== "rename" || !["unique", "index", "relation"].includes(d.object)) return undefined;
  const all = [...plan.differences.values()];
  const tableNow = (x: Difference) =>
    all.find((y) => chosen.has(y.id) && y.object === "table" && y.op === "rename" && y.name === x.table)
      ?.theirs ?? x.table;
  const same = all.filter((x) => x.object === d.object && tableNow(x) === d.table);
  const open = (op: Difference["op"], name: unknown) =>
    same.find((x) => x.op === op && x.name === name && !chosen.has(x.id));
  const [gone, came] = [open("remove", d.name), open("add", d.theirs)];
  if (!gone || !came) return undefined;
  const textOf = (x: Difference) =>
    JSON.stringify({ ...((x.mine ?? x.theirs) as object), name: "", childCardinality: "" });
  const settled = same.some((x) => chosen.has(x.id) && [gone, came].some((y) => textOf(x) === textOf(y)));
  const [now, then] = [gone, came].map((x) => ({ ...x, table: d.table }) as Difference);
  return settled && now && then ? [now, then] : undefined;
}
const isOutOfOrder = (m: Model, r: Relation): boolean => dialectOf(m).isOutOfOrder?.(m, r) === true;
const withEnds = (r: Relation, { parent, child }: Relation): Relation => ({ ...r, parent, child });
const isSamePairs = (a: Relation, b: Relation): boolean => {
  const pairs = ({ parent, child }: Relation) =>
    parent.columns.map((c, i) => `${c}\n${child.columns[i]}`).sort();
  return JSON.stringify(pairs(a)) === JSON.stringify(pairs(b));
};
/**
 * 元の並びに戻すと、外部キーを作れなくなるか。MySQL と MariaDB では、このときだけ、選んでいないリレーションの
 * 並びも変える。BigQuery では、作れるかを確かめていないので、元の並びのキーがあったのに、並びが変わったときだけ
 * そろえる。old は、取り入れる前の mine でのリレーション
 */
function mustReorder(m: Model, r: Relation, mine: Model, old: Relation): boolean {
  if (m.database !== "bigquery")
    return isOutOfOrder({ ...m, relations: m.relations.map((x) => (isSameRelation(x, r) ? r : x)) }, r);
  const hasSame = (x: Model, { parent }: Relation) =>
    uniqueKeys(x.tables.find((t) => t.name === parent.table) as Table).some(
      (k) => k.join("\n") === parent.columns.join("\n"),
    );
  return canRefer(m, r) && hasSame(mine, old) && !hasSame(m, r);
}
const isSameRelation = (a: Relation, b: Relation): boolean => relationKey(a) === relationKey(b);
const canRefer = (m: Model, r: Relation): boolean =>
  hasParentKey(m.database, m.tables.find((t) => t.name === r.parent.table) as Table, r.parent.columns);

/**
 * MySQL と MariaDB は、外部キーのカラムに自動でインデックスを作るので、その違いは、両方に外部キーがある間は出ない。
 * リレーションを取り入れると、手元のインデックスは変わらなくても、出るかどうかが変わる
 */
function withoutAutomatic(plan: Plan, chosen: ReadonlySet<string>, keys: readonly string[]): string[] {
  const { database } = plan.mine;
  const relations = [...chosen].some((id) => plan.differences.get(id)?.object === "relation");
  const automatic = relations && (database === "mysql" || database === "mariadb");
  return keys.filter((k) => !(automatic && / \| index \| /.test(k))).sort();
}

/** 多重度の上限は、ユニーク制約に合わせて変わる */
const withLimits = (now: string, before: string): string => {
  const cardinality = /"childCardinality":"[^"]*"/;
  return now.replace(cardinality, cardinality.exec(before)?.[0] ?? "");
};

function expectKept(plan: Plan, model: Model, chosen: readonly Difference[]): void {
  const { mine } = plan;
  const renamed = new Map(
    chosen
      .filter((d) => d.op === "rename" && (d.object === "table" || d.object === "view"))
      .map((d) => [d.name, String(d.theirs)]),
  );
  const nameOf = (n: string) => renamed.get(n) ?? n;
  const items = new Map(itemsOf(model).map((t) => [t.name, t]));
  const touched = new Set(chosen.map((d) => (d.object === "relation" ? "" : (d.table ?? d.name))));
  const gone = new Set(
    chosen
      .filter((d) => d.op === "remove" && (d.object === "table" || d.object === "view"))
      .map((d) => d.name),
  );
  for (const t of itemsOf(mine)) {
    if (gone.has(t.name)) continue;
    const now = items.get(nameOf(t.name)) as Item;
    expect(now, t.name).toBeDefined();
    expect(own(model.layout, now.name), t.name).toEqual(own(mine.layout, t.name));
    if (!touched.has(t.name)) expect(now, "触っていないものは、同じオブジェクトのまま").toBe(t);
    const described = chosen.some(
      (d) => d.name === t.name && d.table === undefined && d.field === "description",
    );
    if (!described) expect([now.logicalName, now.comment]).toEqual([t.logicalName, t.comment]);
    if (isView(t) || isView(now)) continue;
    const lost = chosen.some((d) => d.object === "column" && d.op === "remove" && d.table === t.name);
    if (!lost && !chosen.some((d) => d.object === "primaryKey" && d.table === t.name))
      expect(now.primaryKey?.name, `${t.name} の主キーの名前`).toBe(t.primaryKey?.name);
    for (const c of t.columns) {
      const ds = chosen.filter((d) => d.object === "column" && d.table === t.name && d.name === c.name);
      if (ds.some((d) => d.op === "remove")) continue;
      const to = ds.find((d) => d.op === "rename")?.theirs ?? c.name;
      const kept = now.columns.find((x) => x.name === to);
      expect(kept, `${t.name}.${c.name}`).toBeDefined();
      const has = (field: string) => ds.some((d) => d.field === field);
      if (!has("type")) expect(kept?.domain).toBe(c.domain);
      if (!has("description")) expect([kept?.logicalName, kept?.comment]).toEqual([c.logicalName, c.comment]);
    }
  }
  for (const d of mine.domains) {
    const now = model.domains.find((x) => x.name === d.name);
    const ds = chosen.filter((x) => x.object === "domain" && x.name === d.name);
    const users = chosen.some((x) => x.field === "type" && x.object === "column");
    if (ds.length === 0 && !users) expect(now).toBe(d);
    if (ds.length === 0) expect(now?.comment).toBe(d.comment);
  }
  const columnNow = (t: string, c: string) =>
    String(
      chosen.find((d) => d.object === "column" && d.op === "rename" && d.table === t && d.name === c)
        ?.theirs ?? c,
    );
  for (const t of itemsOf(mine)) {
    if (gone.has(t.name)) continue;
    const kept = <T extends { name: string }>(list: readonly T[] | undefined) =>
      (list ?? []).filter(
        (k) =>
          !chosen.some(
            (d) => (d.object === "unique" || d.object === "index") && d.table === t.name && d.name === k.name,
          ),
      );
    const now = items.get(nameOf(t.name)) as Item;
    const indexes = kept(t.indexes).map((i) => ({
      ...i,
      columns: i.columns.map((c) => ({ ...c, name: columnNow(t.name, c.name) })),
    }));
    for (const i of indexes) expect(now.indexes, `${t.name}.${i.name}`).toContainEqual(i);
    if (isView(t) || isView(now)) continue;
    const uniques = kept(t.uniques).map((u) => ({
      ...u,
      columns: u.columns.map((c) => columnNow(t.name, c)),
    }));
    for (const u of uniques) expect(now.uniques, `${t.name}.${u.name}`).toContainEqual(u);
  }
  const relations = new Map(model.relations.map((r) => [relationKey(r), r]));
  for (const r of mine.relations) {
    const ds = chosen.filter(
      (d) => d.object === "relation" && d.table === r.child.table && d.name === r.name,
    );
    if (ds.some((d) => d.op === "remove") || gone.has(r.child.table) || gone.has(r.parent.table)) continue;
    const name = String(ds.find((d) => d.op === "rename")?.theirs ?? r.name);
    const now = relations.get(relationKey({ name, child: { ...r.child, table: nameOf(r.child.table) } }));
    expect(now, r.name).toBeDefined();
    if (now && !ds.some((d) => d.field === undefined)) {
      expect([now.onDelete, now.onUpdate], r.name).toEqual([r.onDelete, r.onUpdate]);
      const endOf = (end: Relation["child"]) => ({
        table: nameOf(end.table),
        columns: end.columns.map((c) => columnNow(end.table, c)),
      });
      const kept = { ...now, parent: endOf(r.parent), child: endOf(r.child) };
      if (mustReorder(model, kept, mine, r)) expect(isSamePairs(now, kept), r.name).toBe(true);
      else expect([now.parent, now.child], r.name).toEqual([kept.parent, kept.child]);
    }
    if (ds.some((d) => d.field === "childCardinality")) continue;
    expect(now?.childCardinality.startsWith("1"), "多重度の下限").toBe(r.childCardinality.startsWith("1"));
    const keys = chosen.some(
      (d) => d.table === r.child.table && ["primaryKey", "unique", "index"].includes(d.object),
    );
    if (!keys && ds.length === 0) expect(now?.childCardinality).toBe(r.childCardinality);
  }
}

/** 1 つの種で、全部と、でたらめな一部を取り入れる */
export function tryAdoption(s: Scrambled, other: Other, rand: Rand): { chosen: number; model: Model } {
  const pairings = some(rand, s.pairings, 0.7);
  const renames: Renames = renamesFrom(pairings, s.mine, other.model);
  const plan = planAll(s.mine, other, renames);
  let count = 0;

  const all = everything(plan);
  const blocked = [...plan.blocked].filter(([, b]) => b.reason !== "unreadable");
  expect(blocked).toEqual([]);
  const { model } = adopt(plan, s.mine, all);
  const left = compareWith(model, other, NO_RENAMES).differences;
  expect(left.filter((d) => !plan.blocked.has(d.id)).map((d) => [d.id, d.op, d.mine, d.theirs])).toEqual([]);
  expectAdopted(plan, pairings, all);
  count += all.size;

  // 初めの選択と、でたらめに選んだもの、そこから外したもの
  const ids = [...plan.differences.keys()];
  const half = choose(plan, new Set(), some(rand, ids, rand()));
  const fewer = unchoose(plan, half, some(rand, [...half], 0.3));
  for (const chosen of [plan.initial, half, fewer]) {
    expectAdopted(plan, pairings, chosen);
    count += chosen.size;
  }
  for (const id of plan.initial) expect(plan.differences.get(id)?.op).not.toBe("remove");
  return { chosen: count, model };
}

/** なくなったものを読むビューを、今あるテーブルを読む形に直す。本物の DB では、読めないビューは作れない */
function repairViews(m: Model): Model {
  let next = m;
  for (const [name, [source]] of viewSources(m)) {
    const v = m.views.find((x) => x.name === name) as View;
    const t = m.tables.find((x) => x.name === source);
    if (t && v.columns.length > 0 && v.columns.every((c) => t.columns.some((x) => x.name === c.name)))
      continue;
    const to = m.tables.find((x) => x.columns.length > 0);
    if (!to) return edit.deleteView(next, name);
    const names = to.columns.slice(0, 2).map((c) => c.name);
    const plain = plainView(m.database, name, to, names);
    next = edit.setViewSql(edit.setViewColumns(next, name, plain.columns), name, plain.sql.join("\n"));
  }
  return next;
}
const hasErrors = (m: Model): boolean => checkDesign(m).some((i) => i.severity === "error");

/** 例のモデルに、テーブルを読むだけのビューを足したもの */
export function withPlainViews(base: Model): Model {
  const views = base.tables.slice(0, 3).map((t, i) => {
    const names = t.columns.slice(0, 3).map((c) => c.name);
    const view = plainView(base.database, `${t.name}_view`, t, names);
    if (i > 0 || dialectOf(base).views.materialized !== "postgresql") return view;
    const index = { name: `${view.name}_idx`, columns: [{ name: names[0] as string }] };
    return { ...view, materialized: true as const, indexes: [index] };
  });
  return placeAdded({ ...base, views });
}

/**
 * 本物の DB から読んだ相手でも、同じ性質を確かめる。
 * roundTrip は、空の DB に DDL を流して、取り込む。全部を取り入れたモデルの DDL も、同じように流せて、同じ定義になる
 */
export async function adoptionFromDatabase(
  base: Model,
  roundTrip: (m: Model) => Promise<{ model: Model; skipped: readonly Skipped[] }>,
  seeds: { from: number; count: number },
): Promise<void> {
  const mine = withPlainViews(base);
  const pairOf = (type: string, initial: string | undefined) => `${type}\n${initial}`;
  const known = new Set([
    ...TYPES[mine.database].flatMap(([type, defaults]) => defaults.map((d) => pairOf(type, d))),
    ...mine.tables.flatMap((t) => t.columns.map((c) => pairOf(resolveType(mine, c), c.default))),
  ]);
  /** 型ドメインの型を変えると、デフォルトの型と合わなくなることがある。DB は断るので、外す */
  const fitting = (m: Model): Model => ({
    ...m,
    tables: m.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c) =>
        c.default === undefined || known.has(pairOf(resolveType(m, c), c.default))
          ? c
          : { ...c, default: undefined },
      ),
    })),
  });
  await withSeeds(seeds.from, seeds.count, async (rand) => {
    const s = scramble(mine, rand, 1 + Math.floor(rand() * 9), (m) => {
      const next = repairViews(fitting(m));
      return hasErrors(next) ? undefined : next;
    });
    const { model, skipped } = await roundTrip(s.theirs);
    const adopted = tryAdoption(s, otherOf(model, "database", skipped), rand).model;
    expect(checkDesign(adopted).filter((i) => i.severity === "error")).toEqual([]);
    const back = await roundTrip(adopted);
    const again = compareWith(adopted, otherOf(back.model, "database", back.skipped), NO_RENAMES);
    // ビューの SELECT 文は、DB が書き直すと、同じとは言い切れないことがある
    expect(again.differences.filter((d) => d.field !== "sql")).toEqual([]);
  });
}

/** 主キー (key) と、それを (order) の並びで参照する外部キー */
export function compositeKey(database: Database, key: "ab" | "ba", order: "ab" | "ba"): Model {
  const columns = (names: string) => [...names].map((name) => ({ name, type: "integer" }));
  const x = { a: "x", b: "y" };
  return placeAdded({
    ...emptyModel("x", database),
    tables: [
      {
        name: "p",
        columns: columns("ab").map((c) => ({ ...c, notNull: true })),
        primaryKey: { name: "p_key", columns: [...key] },
      },
      { name: "t", columns: columns("xy") },
    ],
    relations: [
      {
        name: "t_fkey",
        parent: { table: "p", columns: [...order] },
        child: { table: "t", columns: [...order].map((c) => x[c as "a" | "b"]) },
        childCardinality: "0..n",
      },
    ],
  });
}
/**
 * 並びを問わない DB で、キーと外部キーの並びを変えた DB から、キーだけを取り入れる。
 * リレーションは書いたままで、その DDL は DB に流せて、違いも残らない
 */
export async function keepsOrderFromDatabase(
  database: Database,
  roundTrip: (m: Model) => Promise<{ model: Model; skipped: readonly Skipped[] }>,
): Promise<void> {
  const mine = compositeKey(database, "ab", "ab");
  const { model, skipped } = await roundTrip(compositeKey(database, "ba", "ba"));
  expect(model.relations[0]?.parent.columns).toEqual(["b", "a"]);
  const plan = planAll(mine, otherOf(model, "database", skipped), NO_RENAMES);
  expect([...plan.differences.keys()]).toEqual(["primaryKey:p"]);
  const adopted = expectAdopted(plan, [], everything(plan));
  expect(adopted.relations).toEqual(mine.relations);
  const back = await roundTrip(adopted);
  const again = compareWith(adopted, otherOf(back.model, "database", back.skipped), NO_RENAMES);
  expect(again.differences).toEqual([]);
}

/** ユニーク制約が、DB で、同じ名前のままインデックスに作り直されていたら、取り入れて DB と同じにする */
export async function changesKeyKindFromDatabase(
  database: Database,
  roundTrip: (m: Model) => Promise<{ model: Model; skipped: readonly Skipped[] }>,
): Promise<void> {
  const design = (keys: Partial<Table>): Model =>
    placeAdded({
      ...emptyModel("x", database),
      tables: [{ name: "t", columns: ["a", "b"].map((name) => ({ name, type: "integer" })), ...keys }],
    });
  const mine = design({ uniques: [{ name: "k", columns: ["a"] }] });
  for (const unique of [false, true]) {
    const index = { name: "k", ...(unique ? { unique } : {}), columns: [{ name: "b" }] };
    const { model, skipped } = await roundTrip(design({ indexes: [index] }));
    const other = otherOf(model, "database", skipped);
    const plan = planAll(mine, other, NO_RENAMES);
    expect([...plan.initial]).toEqual(["unique:t.k"]);
    const adopted = expectAdopted(plan, [], everything(plan));
    expect(compareWith(adopted, other, NO_RENAMES).differences).toEqual([]);
    expect((await roundTrip(adopted)).model.tables).toEqual(model.tables);
  }
}

/** 失敗したときに、同じ種で繰り返せるように、種を理由に入れる */
export async function withSeeds(
  from: number,
  count: number,
  run: (rand: Rand, seed: number) => void | Promise<void>,
): Promise<void> {
  for (let seed = from; seed < from + count; seed++) {
    try {
      await run(random(seed), seed);
    } catch (e) {
      (e as Error).message = `種 ${seed}: ${(e as Error).message}`;
      throw e;
    }
  }
}
