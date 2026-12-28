// モデルの編集操作。どれも元のモデルを変えず、新しいモデルを返す。
// 名前で参照しているので、改名と削除のときの参照の書き換えは、ここだけで行う。

import { type Key, message, TextError } from "../i18n/message.ts";
import { dialectOf } from "./dialects/index.ts";
import {
  type Column,
  type Database,
  type Domain,
  emptyModel,
  freeName,
  type Index,
  type Item,
  isView,
  itemsOf,
  MATERIALIZED_ONLY,
  type Model,
  nameProblem,
  PLAIN_ONLY,
  type Position,
  type PrimaryKey,
  type Relation,
  relationKey,
  resolveType,
  type Table,
  type Unique,
  type View,
  type ViewColumn,
} from "./model.ts";
import { queryOf } from "./views.ts";

/** 利用者に見せる理由つきで、編集を断る */
export class EditError extends TextError {
  override name = "EditError";
}

/** 名前を変えた記録。item がなければテーブルかビュー、あればその中のカラムの名前 */
export interface Renamed {
  item?: string;
  from: string;
  to: string;
}
let log: Renamed[] | undefined;

/** 編集の間に行った改名を、順に集める。結果のモデルを見比べても、改名と作り直しは区別できないため */
export function logRenames<T>(run: () => T): { result: T; renamed: Renamed[] } {
  const renamed: Renamed[] = [];
  log = renamed;
  try {
    return { result: run(), renamed };
  } finally {
    log = undefined;
  }
}

type Exists = Extract<Key, `edit.exists.${string}`>;
/** taken は、もう使われている名前。exists は、その中にあったときの文 */
function assertName(name: string, taken: readonly string[] = [], exists: Exists = "edit.exists.table"): void {
  const problem = nameProblem(name);
  if (problem) throw new EditError(problem);
  if (taken.includes(name)) throw new EditError(message(exists, { name }));
}

function assertType(model: Model, type: string): void {
  const problem = dialectOf(model).typeProblem(type);
  if (problem) throw new EditError(problem);
}

export { freeName };

const swap = (from: string, to: string) => (name: string) => (name === from ? to : name);
const nonEmpty = <T>(items: T[]): T[] | undefined => (items.length > 0 ? items : undefined);

export function findTable(model: Model, name: string): Table {
  const table = model.tables.find((t) => t.name === name);
  if (!table) throw new EditError(message("edit.noTable", { name }));
  return table;
}

function mapTable(model: Model, name: string, change: (t: Table) => Table): Model {
  findTable(model, name);
  return { ...model, tables: model.tables.map((t) => (t.name === name ? change(t) : t)) };
}

export function findView(model: Model, name: string): View {
  const view = model.views.find((v) => v.name === name);
  if (!view) throw new EditError(message("edit.noView", { name }));
  return view;
}

function mapView(model: Model, name: string, change: (v: View) => View): Model {
  findView(model, name);
  return { ...model, views: model.views.map((v) => (v.name === name ? change(v) : v)) };
}

export function findItem(model: Model, name: string): Item {
  return model.views.find((v) => v.name === name) ?? findTable(model, name);
}

/** テーブルとマテリアライズドビューの、どちらにもある項目を変える */
function patchItem(
  model: Model,
  name: string,
  patch: (item: Item) => Partial<Pick<View, "indexes" | "partitionBy" | "clusterBy">>,
): Model {
  return isView(findItem(model, name))
    ? mapView(model, name, (v) => ({ ...v, ...patch(v) }))
    : mapTable(model, name, (t) => ({ ...t, ...patch(t) }));
}

/** テーブルとビューの名前は、重ねられない */
function assertItemName(model: Model, name: string): void {
  assertName(
    name,
    model.views.map((v) => v.name),
    "edit.exists.view",
  );
  assertName(
    name,
    model.tables.map((t) => t.name),
    "edit.exists.table",
  );
}

const renameKey = (layout: Model["layout"], from: string, to: string): Model["layout"] =>
  Object.fromEntries(Object.entries(layout).map(([n, p]) => [n === from ? to : n, p]));
const withoutKey = (layout: Model["layout"], name: string): Model["layout"] =>
  Object.fromEntries(Object.entries(layout).filter(([n]) => n !== name));

// ---- モデル ----

export function updateModelInfo(model: Model, patch: { name?: string; schema?: string | undefined }): Model {
  if (patch.name !== undefined) assertName(patch.name);
  if (patch.schema !== undefined) assertName(patch.schema);
  return { ...model, ...patch };
}

/** DB の種類を選び直す。型や名前の決まりが違うので、何も作っていないときだけ変えられる */
export function chooseDatabase(model: Model, database: Database): Model {
  if (model.database === database) return model;
  if (itemsOf(model).length > 0 || model.domains.length > 0) {
    throw new EditError(message("edit.databaseFixed"));
  }
  return emptyModel(model.name, database);
}

// ---- テーブル ----

export function addTable(model: Model, position: Position): { model: Model; name: string } {
  const name = freeName(
    "table_1",
    itemsOf(model).map((t) => t.name),
  );
  const table: Table = {
    name,
    columns: [{ name: "id", ...dialectOf(model).keyColumn }],
    primaryKey: { columns: ["id"] },
  };
  return {
    name,
    model: moveTables({ ...model, tables: [...model.tables, table] }, { [name]: position }),
  };
}

export function updateTable(
  model: Model,
  name: string,
  patch: { logicalName?: string | undefined; comment?: string | undefined },
): Model {
  if (patch.logicalName !== undefined) assertName(patch.logicalName);
  return mapTable(model, name, (t) => ({ ...t, ...patch }));
}

export function renameTable(model: Model, from: string, to: string): Model {
  if (from === to) return model;
  findTable(model, from);
  assertItemName(model, to);
  log?.push({ from, to });
  const re = swap(from, to);
  const relations = model.relations.map((r) =>
    r.parent.table === from || r.child.table === from
      ? {
          ...r,
          parent: { ...r.parent, table: re(r.parent.table) },
          child: { ...r.child, table: re(r.child.table) },
        }
      : r,
  );
  return {
    ...model,
    tables: model.tables.map((t) => (t.name === from ? { ...t, name: to } : t)),
    relations,
    layout: renameKey(model.layout, from, to),
  };
}

export function deleteTable(model: Model, name: string): Model {
  findTable(model, name);
  return {
    ...model,
    tables: model.tables.filter((t) => t.name !== name),
    relations: model.relations.filter((r) => r.parent.table !== name && r.child.table !== name),
    layout: withoutKey(model.layout, name),
  };
}

export function moveTables(model: Model, positions: Record<string, Position>): Model {
  const layout = { ...model.layout };
  for (const [name, p] of Object.entries(positions)) {
    if (!itemsOf(model).some((t) => t.name === name)) throw new EditError(message("edit.noItem", { name }));
    layout[name] = { x: Math.round(p.x), y: Math.round(p.y) };
  }
  return { ...model, layout };
}

/** テーブルかビューを消す */
export const deleteItem = (model: Model, name: string): Model =>
  isView(findItem(model, name)) ? deleteView(model, name) : deleteTable(model, name);

// ---- ビュー ----

export function addView(model: Model, position: Position): { model: Model; name: string } {
  const name = freeName(
    "view_1",
    itemsOf(model).map((t) => t.name),
  );
  const next = { ...model, views: [...model.views, { name, sql: [], columns: [] }] };
  return { name, model: moveTables(next, { [name]: position }) };
}

/** SELECT 文は変えない。古い名前を書いているビューは、画面と設計の検査で知らせる */
export function renameView(model: Model, from: string, to: string): Model {
  if (from === to) return model;
  findView(model, from);
  assertItemName(model, to);
  log?.push({ from, to });
  return { ...mapView(model, from, (v) => ({ ...v, name: to })), layout: renameKey(model.layout, from, to) };
}

export function deleteView(model: Model, name: string): Model {
  findView(model, name);
  return {
    ...model,
    views: model.views.filter((v) => v.name !== name),
    layout: withoutKey(model.layout, name),
  };
}

export type ViewPatch = Partial<Omit<View, "name" | "columns" | "materialized" | "indexes">>;

export function updateView(model: Model, name: string, patch: ViewPatch): Model {
  if (patch.logicalName !== undefined) assertName(patch.logicalName);
  for (const minutes of [patch.refreshMinutes, patch.stalenessMinutes]) {
    if (minutes !== undefined && !(Number.isInteger(minutes) && minutes > 0))
      throw new EditError(message("edit.positiveInteger"));
  }
  return mapView(model, name, (v) => ({ ...v, ...patch }));
}

/** 入力した文を、1 行ずつに分けて入れる。文の終わりの ; は、なくてもよいので外す */
export function setViewSql(model: Model, name: string, text: string): Model {
  const split = (s: string) => (s.trim() === "" ? [] : s.trimEnd().split(/\r\n|[\r\n]/));
  let sql = split(text);
  if (queryOf(model.database, sql).problem !== undefined) {
    const shorter = split(text.trimEnd().replace(/;$/, ""));
    if (queryOf(model.database, shorter).problem === undefined) sql = shorter;
  }
  if (sql.join("\n") === findView(model, name).sql.join("\n")) return model;
  return mapView(model, name, (v) => ({ ...v, sql }));
}

/** 普通のビューと、マテリアライズドビューを切り替える。変えたあとの種類で使えない指定は外す */
export function setMaterialized(model: Model, name: string, on: boolean): Model {
  if ((findView(model, name).materialized === true) === on) return model;
  if (on && !dialectOf(model).views.materialized) throw new EditError(message("edit.noMaterialized"));
  const unusable: readonly string[] = on ? PLAIN_ONLY : [...MATERIALIZED_ONLY, "materialized"];
  return mapView(model, name, (v) => {
    const left = Object.fromEntries(Object.entries(v).filter(([key]) => !unusable.includes(key)));
    return { ...(left as View), ...(on ? { materialized: true } : {}) };
  });
}

/** 仮の名前のカラムを、末尾に足す */
export function addViewColumn(model: Model, view: string): Model {
  return mapView(model, view, (v) => {
    const name = freeName(
      "column_1",
      v.columns.map((c) => c.name),
    );
    return { ...v, columns: [...v.columns, { name }] };
  });
}

export function updateViewColumn(
  model: Model,
  view: string,
  column: string,
  patch: Partial<Omit<ViewColumn, "name">>,
): Model {
  if (patch.logicalName !== undefined) assertName(patch.logicalName);
  if (patch.type !== undefined) assertType(model, patch.type);
  return mapView(model, view, (v) => ({
    ...v,
    columns: v.columns.map((c) => (c.name === column ? { ...c, ...patch } : c)),
  }));
}

export function renameViewColumn(model: Model, view: string, from: string, to: string): Model {
  if (from === to) return model;
  assertName(
    to,
    findView(model, view).columns.map((c) => c.name),
    "edit.exists.column",
  );
  log?.push({ item: view, from, to });
  return mapView(model, view, (v) => ({
    ...v,
    columns: v.columns.map((c) => (c.name === from ? { ...c, name: to } : c)),
    ...renamedUses(model, v, from, to),
  }));
}

export function deleteViewColumn(model: Model, view: string, column: string): Model {
  return setViewColumns(
    model,
    view,
    findView(model, view).columns.filter((c) => c.name !== column),
  );
}

export function moveViewColumn(model: Model, view: string, column: string, by: number): Model {
  const columns = moveBy(findView(model, view).columns, column, by);
  return columns ? mapView(model, view, (v) => ({ ...v, columns })) : model;
}

/** カラムを入れ替える。なくなったカラムを使うインデックスなどは、テーブルのカラムを消したときと同じく消す */
export function setViewColumns(model: Model, view: string, columns: readonly ViewColumn[]): Model {
  const names: string[] = [];
  for (const c of columns) {
    assertName(c.name, names, "edit.exists.column");
    names.push(c.name);
  }
  return mapView(model, view, (v) => {
    let next: View = { ...v, columns: [...columns] };
    for (const c of v.columns) {
      if (!names.includes(c.name)) next = { ...next, ...remainingUses(model, next, c.name) };
    }
    return next;
  });
}

// ---- カラム ----

/** 仮の名前のカラムを足す。at を省くと末尾に足す */
export function addColumn(model: Model, table: string, at?: number): Model {
  const type = dialectOf(model).defaultType;
  return mapTable(model, table, (t) => {
    const name = freeName(
      "column_1",
      t.columns.map((c) => c.name),
    );
    return { ...t, columns: t.columns.toSpliced(at ?? t.columns.length, 0, { name, type }) };
  });
}

export type ColumnPatch = Partial<Omit<Column, "name">>;

export function updateColumn(model: Model, table: string, column: string, patch: ColumnPatch): Model {
  if (patch.logicalName !== undefined) assertName(patch.logicalName);
  if (patch.type !== undefined) assertType(model, patch.type);
  if (patch.domain !== undefined && !model.domains.some((d) => d.name === patch.domain)) {
    throw new EditError(message("edit.noDomain", { name: patch.domain }));
  }
  return mapTable(model, table, (t) => ({
    ...t,
    columns: t.columns.map((c) => {
      if (c.name !== column) return c;
      const next = { ...c, ...patch };
      // type と domain は、後から指定したほうだけを残す
      if (patch.domain !== undefined) next.type = undefined;
      else if (patch.type !== undefined) next.domain = undefined;
      else if (next.type === undefined && next.domain === undefined) next.type = resolveType(model, c);
      return next;
    }),
  }));
}

/** パーティションの式が、このカラムを使っているか。BigQuery のカラムの名前は、大文字と小文字を区別しない */
function partitionUses(model: Model, t: Item, column: string): boolean {
  const used = t.partitionBy === undefined ? undefined : dialectOf(model).storage?.columnOf(t.partitionBy);
  return used?.toLowerCase() === column.toLowerCase();
}

/** カラムの改名に合わせて直した、インデックス、パーティション、クラスタリング */
function renamedUses(model: Model, t: Item, from: string, to: string) {
  const re = swap(from, to);
  return {
    ...(t.indexes
      ? {
          indexes: t.indexes.map((i) => ({
            ...i,
            columns: i.columns.map((c) => ({ ...c, name: re(c.name) })),
          })),
        }
      : {}),
    ...(partitionUses(model, t, from)
      ? { partitionBy: dialectOf(model).storage?.withColumn(t.partitionBy ?? "", to) }
      : {}),
    ...(t.clusterBy ? { clusterBy: t.clusterBy.map(re) } : {}),
  };
}

/** カラムの削除のあとに残る、インデックス、パーティション、クラスタリング */
function remainingUses(model: Model, t: Item, column: string) {
  return {
    ...(t.indexes
      ? { indexes: nonEmpty(t.indexes.filter((i) => !i.columns.some((c) => c.name === column))) }
      : {}),
    ...(partitionUses(model, t, column) ? { partitionBy: undefined } : {}),
    ...(t.clusterBy ? { clusterBy: nonEmpty(t.clusterBy.filter((c) => c !== column)) } : {}),
  };
}

export function renameColumn(model: Model, table: string, from: string, to: string): Model {
  if (from === to) return model;
  const target = findTable(model, table);
  assertName(
    to,
    target.columns.map((c) => c.name),
    "edit.exists.column",
  );
  log?.push({ item: table, from, to });
  const re = swap(from, to);
  const renamed = mapTable(model, table, (t) => ({
    ...t,
    columns: t.columns.map((c) => (c.name === from ? { ...c, name: to } : c)),
    primaryKey: t.primaryKey && { ...t.primaryKey, columns: t.primaryKey.columns.map(re) },
    uniques: t.uniques?.map((u) => ({ ...u, columns: u.columns.map(re) })),
    ...renamedUses(model, t, from, to),
  }));
  const fix = (end: Relation["parent"]) =>
    end.table === table ? { ...end, columns: end.columns.map(re) } : end;
  return {
    ...renamed,
    relations: model.relations.map((r) =>
      r.parent.table === table || r.child.table === table
        ? { ...r, parent: fix(r.parent), child: fix(r.child) }
        : r,
    ),
  };
}

/**
 * カラムを消す。そのカラムを使う制約、索引、リレーションは丸ごと消す
 * (PostgreSQL の DROP COLUMN と同じ考え方。残りの列だけの制約は意味が変わるため)。
 * 主キーとクラスタリングは、残りの列があれば残す。
 */
export function deleteColumn(model: Model, table: string, column: string): Model {
  const uses = (end: Relation["parent"]) => end.table === table && end.columns.includes(column);
  const next = mapTable(model, table, (t) => ({
    ...t,
    columns: t.columns.filter((c) => c.name !== column),
    primaryKey: withoutKeyColumn(t.primaryKey, column),
    uniques: t.uniques && nonEmpty(t.uniques.filter((u) => !u.columns.includes(column))),
    ...remainingUses(model, t, column),
  }));
  return { ...next, relations: model.relations.filter((r) => !uses(r.parent) && !uses(r.child)) };
}

/** カラムを by 行だけ動かす。端を越えるときは、何も変えない */
export function moveColumn(model: Model, table: string, column: string, by: number): Model {
  const columns = moveBy(findTable(model, table).columns, column, by);
  return columns ? mapTable(model, table, (t) => ({ ...t, columns })) : model;
}

function moveBy<T extends { name: string }>(
  columns: readonly T[],
  column: string,
  by: number,
): T[] | undefined {
  const from = columns.findIndex((c) => c.name === column);
  const to = from + by;
  const moved = columns[from];
  if (!moved || by === 0 || to < 0 || to >= columns.length) return undefined;
  return columns.toSpliced(from, 1).toSpliced(to, 0, moved);
}

function withoutKeyColumn(pk: PrimaryKey | undefined, column: string): PrimaryKey | undefined {
  const columns = pk?.columns.filter((c) => c !== column) ?? [];
  return columns.length > 0 ? { ...pk, columns } : undefined;
}

export function setPrimaryKey(model: Model, table: string, column: string, on: boolean): Model {
  return mapTable(model, table, (t) => {
    if (!on) return { ...t, primaryKey: withoutKeyColumn(t.primaryKey, column) };
    if (t.primaryKey?.columns.includes(column)) return t;
    return {
      ...t,
      primaryKey: { ...t.primaryKey, columns: [...(t.primaryKey?.columns ?? []), column] },
      columns: t.columns.map((c) => (c.name === column ? { ...c, notNull: true } : c)),
    };
  });
}

// ---- ユニーク制約とインデックス ----

function assertColumns(t: Item, columns: readonly string[]): void {
  if (columns.length === 0) throw new EditError(message("edit.chooseColumns"));
  if (new Set(columns).size !== columns.length) throw new EditError(message("edit.sameColumnTwice"));
  for (const c of columns) {
    if (!t.columns.some((x) => x.name === c)) throw new EditError(message("edit.noColumn", { name: c }));
  }
}

/** table(マテリアライズドビューでもよい)に制約か索引を作るときに、使えない名前。重複できない範囲は、DB の種類で違う */
export function objectNames(model: Model, table: string): string[] {
  const shared = dialectOf(model).indexScope === "schema";
  const items = shared ? itemsOf(model) : [findItem(model, table)];
  return items.flatMap((t) => [
    ...(shared ? [t.name] : []),
    ...(isView(t) ? [] : (t.uniques ?? [])).map((u) => u.name),
    ...(t.indexes ?? []).map((i) => i.name),
  ]);
}

/** at の位置の要素を置き換える。at が末尾なら追加、value が undefined なら削除 */
function replaceAt<T>(items: readonly T[], at: number, value: T | undefined): T[] | undefined {
  const next = [...items];
  next.splice(at, 1, ...(value === undefined ? [] : [value]));
  return nonEmpty(next);
}

export function putUnique(model: Model, table: string, at: number, value: Unique | undefined): Model {
  const t = findTable(model, table);
  if (value) {
    const own = t.uniques?.[at]?.name;
    assertName(
      value.name,
      objectNames(model, table).filter((n) => n !== own),
      "edit.exists.object",
    );
    assertColumns(t, value.columns);
  }
  return mapTable(model, table, (x) => ({ ...x, uniques: replaceAt(x.uniques ?? [], at, value) }));
}

export function putIndex(model: Model, table: string, at: number, value: Index | undefined): Model {
  const t = findItem(model, table);
  if (value) {
    const own = t.indexes?.[at]?.name;
    assertName(
      value.name,
      objectNames(model, table).filter((n) => n !== own),
      "edit.exists.object",
    );
    assertColumns(
      t,
      value.columns.map((c) => c.name),
    );
  }
  return patchItem(model, table, (x) => ({ indexes: replaceAt(x.indexes ?? [], at, value) }));
}

// ---- データの分け方と並べ方 ----

export function updateStorage(
  model: Model,
  table: string,
  patch: Partial<Pick<Table, "partitionBy" | "clusterBy">>,
): Model {
  const { storage } = dialectOf(model);
  if (!storage) throw new EditError(message("edit.noStorage"));
  const problem = patch.partitionBy === undefined ? undefined : storage.problem(patch.partitionBy);
  if (problem) throw new EditError(problem);
  if (patch.clusterBy) {
    assertColumns(findItem(model, table), patch.clusterBy);
    if (patch.clusterBy.length > storage.maxCluster) {
      throw new EditError(message("edit.clusterColumns", { max: storage.maxCluster }));
    }
  }
  return patchItem(model, table, () => patch);
}

// ---- 型ドメイン ----

export function addDomain(model: Model, domain: Domain): Model {
  assertName(
    domain.name,
    model.domains.map((d) => d.name),
    "edit.exists.domain",
  );
  assertType(model, domain.type);
  return { ...model, domains: [...model.domains, domain] };
}

export function updateDomain(model: Model, name: string, next: Domain): Model {
  assertName(
    next.name,
    model.domains.map((d) => d.name).filter((n) => n !== name),
    "edit.exists.domain",
  );
  assertType(model, next.type);
  const domains = model.domains.map((d) => (d.name === name ? next : d));
  if (next.name === name) return { ...model, domains };
  return { ...model, domains, tables: mapDomainUsers(model, name, (c) => ({ ...c, domain: next.name })) };
}

/** 型ドメインを消す。使っていたカラムには、元の型を直接書く */
export function deleteDomain(model: Model, name: string): Model {
  const type = model.domains.find((d) => d.name === name)?.type;
  return {
    ...model,
    domains: model.domains.filter((d) => d.name !== name),
    tables: mapDomainUsers(model, name, (c) => ({ ...c, domain: undefined, type })),
  };
}

function mapDomainUsers(model: Model, domain: string, change: (c: Column) => Column): Table[] {
  return model.tables.map((t) =>
    t.columns.some((c) => c.domain === domain)
      ? { ...t, columns: t.columns.map((c) => (c.domain === domain ? change(c) : c)) }
      : t,
  );
}

// ---- リレーション ----

export interface RelationInput {
  parent: string;
  child: string;
  /** 親のカラムと、対応する子のカラム。create が真なら、子にカラムを新しく作る */
  pairs: { parent: string; child: string; create?: boolean }[];
}

/** 親のカラムに対応する、子の新しいカラムの名前の案。customers.id → customer_id */
export function foreignKeyColumnName(parentTable: string, parentColumn: string): string {
  if (parentColumn !== "id") return parentColumn;
  const singular = /[^s]s$/.test(parentTable) ? parentTable.slice(0, -1) : parentTable;
  return `${singular}_id`;
}

export function addRelation(model: Model, input: RelationInput): { model: Model; key: string } {
  const parent = findTable(model, input.parent);
  const child = findTable(model, input.child);
  if (input.pairs.length === 0) throw new EditError(message("edit.choosePairs"));
  const created: Column[] = [];
  for (const pair of input.pairs) {
    if (!pair.create) continue;
    const from = parent.columns.find((c) => c.name === pair.parent);
    if (!from) throw new EditError(message("edit.noColumn", { name: pair.parent }));
    assertName(
      pair.child,
      [...child.columns, ...created].map((c) => c.name),
      "edit.exists.column",
    );
    created.push({
      name: pair.child,
      logicalName: from.logicalName,
      ...(from.domain !== undefined
        ? { domain: from.domain }
        : { type: dialectOf(model).referenceType(from.type ?? "") }),
      notNull: input.parent === input.child ? undefined : true,
    });
  }
  const next =
    created.length > 0
      ? mapTable(model, input.child, (t) => ({ ...t, columns: [...t.columns, ...created] }))
      : model;
  const columns = input.pairs.map((p) => p.child);
  assertColumns(
    parent,
    input.pairs.map((p) => p.parent),
  );
  assertColumns(findTable(next, input.child), columns);
  const siblings = model.relations.filter((r) => r.child.table === input.child).map((r) => r.name);
  const relation: Relation = {
    name: freeName([input.child, ...columns, "fkey"].join("_"), siblings),
    parent: { table: input.parent, columns: input.pairs.map((p) => p.parent) },
    child: { table: input.child, columns },
    childCardinality: "0..n",
  };
  return { model: { ...next, relations: [...next.relations, relation] }, key: relationKey(relation) };
}

export type RelationPatch = Partial<Pick<Relation, "name" | "childCardinality" | "onDelete" | "onUpdate">>;

/** リレーションの属性を変える。親と子を変えるときは、作り直す */
export function updateRelation(
  model: Model,
  key: string,
  patch: RelationPatch,
): { model: Model; key: string } {
  const target = model.relations.find((r) => relationKey(r) === key);
  if (!target) throw new EditError(message("edit.noRelationship"));
  if (patch.name !== undefined) {
    const siblings = model.relations.filter((r) => r !== target && r.child.table === target.child.table);
    assertName(
      patch.name,
      siblings.map((r) => r.name),
      "edit.exists.relationship",
    );
  }
  const next = { ...target, ...patch };
  return {
    model: { ...model, relations: model.relations.map((r) => (r === target ? next : r)) },
    key: relationKey(next),
  };
}

export function deleteRelation(model: Model, key: string): Model {
  return { ...model, relations: model.relations.filter((r) => relationKey(r) !== key) };
}
