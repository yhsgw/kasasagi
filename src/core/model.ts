// モデルの基本。メモリ上の形は、ファイルの形(schema.ts)と同じにしている。
import type { Column, Model, Relation, Table, View } from "./schema.ts";

export type {
  Column,
  Domain,
  Index,
  IndexColumn,
  Model,
  Position,
  PrimaryKey,
  Relation,
  Table,
  Unique,
  View,
  ViewColumn,
} from "./schema.ts";

export const FORMAT = "kasasagi";

export const DATABASES = ["postgresql", "mysql", "mariadb", "sqlite", "bigquery"] as const;
export type Database = (typeof DATABASES)[number];
export const isDatabase = (value: unknown): value is Database => DATABASES.some((d) => d === value);

/** 扱えるいちばん新しい版 */
export const FORMAT_VERSION = 3;
/**
 * ファイルに書く版。その内容を読むのに必要な、いちばん古い版にする。
 * ビューのない PostgreSQL のモデルは版 1 のままで、古い kasasagi でも開ける。
 */
export const formatVersionOf = (database: Database, hasViews: boolean): 1 | 2 | 3 =>
  hasViews ? 3 : database === "postgresql" ? 1 : 2;

export const REFERENTIAL_ACTIONS = ["noAction", "restrict", "cascade", "setNull", "setDefault"] as const;
export type ReferentialAction = (typeof REFERENTIAL_ACTIONS)[number];

/** 自動採番の種類。always は、値を指定した INSERT を断る */
export type Identity = "always" | "byDefault";

export const CARDINALITIES = ["0..1", "1", "0..n", "1..n"] as const;
export type Cardinality = (typeof CARDINALITIES)[number];

/** 呼び出した人の権限で動くビューか。省略すると、作った人の権限で動く */
export const VIEW_SECURITIES = ["invoker"] as const;
/** ビューを通した更新で、条件に合わない行を断るか。local は、このビューの条件だけを調べる */
export const CHECK_OPTIONS = ["local", "cascaded"] as const;

/** マテリアライズドビューだけの指定と、普通のビューだけの指定 */
export const MATERIALIZED_ONLY = [
  "indexes",
  "noData",
  "partitionBy",
  "clusterBy",
  "autoRefresh",
  "refreshMinutes",
  "stalenessMinutes",
  "nonIncremental",
] as const satisfies (keyof View)[];
export const PLAIN_ONLY = ["security", "checkOption"] as const satisfies (keyof View)[];

/** 制御文字(改行、タブ、NUL など)を含む文字列か */
export function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** 名前として使えない理由 */
export type NameProblem = "empty" | "spaces" | "control" | "reserved";
export const NAME_PROBLEMS: Record<NameProblem, string> = {
  empty: "名前を入力してください",
  spaces: "名前の前後に空白は使えません",
  control: "名前に改行などの制御文字は使えません",
  reserved: "この名前は使えません",
};
export function nameProblemOf(name: string): NameProblem | undefined {
  if (name === "") return "empty";
  if (name !== name.trim()) return "spaces";
  if (hasControlChar(name)) return "control";
  if (name === "__proto__") return "reserved";
  return undefined;
}

/** 名前として使えないときに理由を返す */
export function nameProblem(name: string): string | undefined {
  const problem = nameProblemOf(name);
  return problem && NAME_PROBLEMS[problem];
}

/** base、base_2、base_3 … のうち、使われていない最初の名前 */
export function freeName(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

/** リレーションを一意に指す文字列。制約名は子テーブルの中で一意 */
export function relationKey(r: Pick<Relation, "name" | "child">): string {
  return JSON.stringify([r.child.table, r.name]);
}

/** 実行環境の言語設定に左右されない比較 */
export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 利用者が付けた名前で引く。constructor のような名前で、組み込みの項目を拾わないようにする */
export function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function emptyModel(name: string, database: Database = "postgresql"): Model {
  return {
    format: FORMAT,
    formatVersion: formatVersionOf(database, false),
    name,
    database,
    ...(database === "postgresql" ? { schema: "public" } : {}),
    domains: [],
    tables: [],
    views: [],
    relations: [],
    layout: {},
  };
}

/** 図に置き、名前が重ならないもの */
export type Item = Table | View;
export const isView = (item: Item): item is View => "sql" in item;
export const itemsOf = (model: Pick<Model, "tables" | "views">): Item[] => [...model.tables, ...model.views];

export type ViewKind = "view" | "materializedView";
/** ビューの種類。テーブルなら undefined */
export function viewKind(item: Item): ViewKind | undefined {
  if (!isView(item)) return undefined;
  return item.materialized ? "materializedView" : "view";
}
/** 画面に出す、ビューの種類 */
export const VIEW_LABELS: Record<ViewKind, string> = {
  view: "ビュー",
  materializedView: "マテリアライズドビュー",
};
export function viewLabel(item: Item): string | undefined {
  const kind = viewKind(item);
  return kind && VIEW_LABELS[kind];
}

/** 型ドメインを元の型に展開した、カラムの実際の型 */
export function resolveType(model: Pick<Model, "domains">, column: Column): string {
  if (column.domain !== undefined) {
    return model.domains.find((d) => d.name === column.domain)?.type ?? column.domain;
  }
  return column.type ?? "";
}

/** 親側が必須か。子の外部キー列がすべて必須なら 1、そうでなければ 0..1 */
export function parentCardinality(model: Model, relation: Relation): "1" | "0..1" {
  const child = model.tables.find((t) => t.name === relation.child.table);
  const required = relation.child.columns.every((name) => {
    const isKey = child?.primaryKey?.columns.includes(name) ?? false;
    return isKey || child?.columns.find((c) => c.name === name)?.notNull === true;
  });
  return required ? "1" : "0..1";
}
