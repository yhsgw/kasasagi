// 主キー、ユニーク制約、ユニークなインデックスの見方。どの DB でも同じ。
import { type Database, type Model, type Relation, resolveType, type Table } from "../model.ts";
import { isSerial } from "./mysql/types.ts";

/** 設計に書いてある、値の組が重複しないと決まっているカラムの組 */
export function uniqueKeys(t: Table): string[][] {
  return [
    ...(t.primaryKey ? [t.primaryKey.columns] : []),
    ...(t.uniques ?? []).map((u) => u.columns),
    ...(t.indexes ?? []).filter((i) => i.unique).map((i) => i.columns.map((c) => c.name)),
  ];
}

/** 外部キーの列だけで子が 1 件に決まるなら、親 1 件に対する子は多くても 1 件 */
export function atMostOne(child: Table, columns: readonly string[]): boolean {
  return uniqueKeys(child).some((key) => key.every((c) => columns.includes(c)));
}

/** 参照先のカラムの組が、並び順を除いて、設計に書いてある主キーかユニークか */
export function isReferable(parent: Table, columns: readonly string[]): boolean {
  const wanted = [...columns].sort().join("\n");
  return uniqueKeys(parent).some((k) => [...k].sort().join("\n") === wanted);
}

/** 設計に書いてある、外部キーの参照先になれるキー。BigQuery では、主キーだけ */
export const writtenKeys = (database: Database, t: Table): string[][] =>
  database === "bigquery" ? (t.primaryKey ? [t.primaryKey.columns] : []) : uniqueKeys(t);

/** 設計に書かなくても、DB がユニーク制約を付ける型か。自動採番のカラムには付かない */
export const isUniqueType = (database: Database, type: string): boolean =>
  (database === "mysql" || database === "mariadb") && isSerial(type);

/** 外部キーの参照先になれるキー。DB が自動で付けるものも数える */
export const parentKeys = (model: Pick<Model, "database" | "domains">, t: Table): string[][] => [
  ...writtenKeys(model.database, t),
  ...t.columns.filter((c) => isUniqueType(model.database, resolveType(model, c))).map((c) => [c.name]),
];

/** 並び順を除いて、外部キーの参照先になれるカラムの組か */
export function hasParentKey(
  model: Pick<Model, "database" | "domains">,
  parent: Table,
  columns: readonly string[],
): boolean {
  const wanted = [...columns].sort().join("\n");
  return parentKeys(model, parent).some((k) => [...k].sort().join("\n") === wanted);
}

/** 外部キーのカラムに、必須のものがあるか */
export function hasRequired(child: Table, r: Relation): boolean {
  return r.child.columns.some(
    (n) => child.primaryKey?.columns.includes(n) || child.columns.find((c) => c.name === n)?.notNull,
  );
}

/** その動作を指定している項目 */
export const actionField = (r: Relation, action: Relation["onDelete"]): "onDelete" | "onUpdate" =>
  r.onDelete === action ? "onDelete" : "onUpdate";

export const relationTables = (model: Model, r: Relation) => ({
  parent: model.tables.find((t) => t.name === r.parent.table),
  child: model.tables.find((t) => t.name === r.child.table),
});
