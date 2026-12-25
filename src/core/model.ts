// モデルの基本。メモリ上の形は、ファイルの形(schema.ts)と同じにしている。
import type { Column, Model, Relation } from "./schema.ts";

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
} from "./schema.ts";

export const FORMAT = "kasasagi";
export const FORMAT_VERSION = 1;

export const REFERENTIAL_ACTIONS = ["noAction", "restrict", "cascade", "setNull", "setDefault"] as const;
export type ReferentialAction = (typeof REFERENTIAL_ACTIONS)[number];

export const CARDINALITIES = ["0..1", "1", "0..n", "1..n"] as const;
export type Cardinality = (typeof CARDINALITIES)[number];

/** 制御文字(改行、タブ、NUL など)を含む文字列か */
export function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** 名前として使えないときに理由を返す */
export function nameProblem(name: string): string | undefined {
  if (name === "") return "名前を入力してください";
  if (name !== name.trim()) return "名前の前後に空白は使えません";
  if (hasControlChar(name)) return "名前に改行などの制御文字は使えません";
  if (name === "__proto__") return "この名前は使えません";
  return undefined;
}

/**
 * 型の書き方として受け付けられないときに理由を返す。
 * 型は DDL にそのまま出るので、文の区切りやコメントになる文字は認めない。
 */
export function typeProblem(type: string): string | undefined {
  if (type.trim() === "") return "型を入力してください";
  if (type !== type.trim()) return "型の前後に空白は使えません";
  if (!/^[\p{L}\p{N}_$ ."(),[\]-]+$/u.test(type) || type.includes("--")) {
    return "型に使えない文字が含まれています";
  }
  return undefined;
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

export function emptyModel(name: string): Model {
  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    name,
    database: "postgresql",
    schema: "public",
    domains: [],
    tables: [],
    relations: [],
    layout: {},
  };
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
