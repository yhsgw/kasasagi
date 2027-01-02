// 取り込みの一覧に出す種類と説明の、識別子。人が読む文は note-text.ts で作る。
import { compare, type NameProblem } from "../model.ts";
import type { Skipped } from "./dialect.ts";

/**
 * 図にできないものの種類。並びは、一覧に出す順番。
 * コマンドの出力を読むプログラムと、確認済みの記録が使うので、一度決めたら変えない。
 */
export const NOTE_CODES = [
  "check",
  "databaseVersion",
  "domain",
  "wal",
  "other",
  "event",
  "index",
  "indexOption",
  "columnOption",
  "viewColumns",
  "sequence",
  "snapshot",
  "table",
  "notTable",
  "tableOption",
  "default",
  "viewDatabaseName",
  "trigger",
  "partition",
  "partitioning",
  "view",
  "definer",
  "viewOption",
  "viewError",
  "materializedView",
  "materializedViewOption",
  "rule",
  "temporaryView",
  "primaryKey",
  "primaryKeyOption",
  "virtualTable",
  "nestedDefault",
  "nestedDescription",
  "otherDataset",
  "constraint",
  "constraintOption",
  "constraintTrigger",
  "legacyView",
  "foreignKey",
  "foreignKeyAction",
  "externalTable",
  "viewDefinition",
  "statement",
  "statistics",
  "exclusion",
  "identityOption",
  "period",
  "collation",
  "type",
  "generated",
  "inheritance",
  "policy",
  "routine",
  // ここから下は、知らせるだけのもの
  "indexCollation",
  "notNullOption",
  "rowSecurityOption",
  "triggerOption",
  "replicaIdentity",
  "tableCollation",
  "databaseCollation",
  "srid",
  "privileges",
  "defaultPrivileges",
  "extension",
  "collationDefinition",
  "textSearch",
  "operator",
  "cast",
  "eventTrigger",
  "publication",
  "notChecked",
] as const;
export type NoteCode = (typeof NOTE_CODES)[number];

/**
 * 取り込めないことを、知らせるだけにする定義。compare と import の結果と終了コードは変えず、確認済みの記録にも入れない。
 * 前からある種類に説明を足すと、確認済みのものがまた出るので、種類を分ける
 */
export const TOLD_ONLY: readonly NoteCode[] = [
  "indexCollation",
  "notNullOption",
  "rowSecurityOption",
  "triggerOption",
  "replicaIdentity",
  "tableCollation",
  "databaseCollation",
  "srid",
  "privileges",
  "defaultPrivileges",
  "extension",
  "collationDefinition",
  "textSearch",
  "operator",
  "cast",
  "eventTrigger",
  "publication",
];

/** 説明の種類と、文に入れる値 */
interface Details {
  // 名前と型
  badName: { problem?: NameProblem | undefined };
  badType: { column: string };
  // 外部キー
  parentMissing: { parent: string };
  parentColumnMissing: { parent: string };
  hiddenColumn: unknown;
  unreadableActions: unknown;
  // インデックス。definition は、作る文が分かるときだけ
  expressionIndex: { definition?: string };
  partialIndex: { definition?: string };
  operatorClass: { definition?: string };
  indexMethod: { method: string; definition?: string };
  badIndexName: { definition: string };
  prefixIndex: unknown;
  // テーブル、カラム、制約の指定
  plainTable: unknown;
  onlyParentTable: unknown;
  inheritedColumns: unknown;
  rowSecurity: unknown;
  storageOption: unknown;
  collationDropped: unknown;
  identitySettings: unknown;
  domainExpanded: { lost: readonly string[] };
  periodOption: unknown;
  deleteColumns: unknown;
  constraintComment: unknown;
  invalidIndex: unknown;
  indexComment: unknown;
  usesSequence: { expression: string };
  unreadableBytes: { expression: string };
  nullablePrimaryKey: unknown;
  untypedColumn: unknown;
  // ビュー
  columnsUnknown: unknown;
  columnsOnly: unknown;
  columnsOnlyGrant: { view: string };
  columnsOnlyLegacy: unknown;
  databaseAlias: { database: string };
  definerDropped: { views: number };
  exportAgain: unknown;
  viewFunctions: unknown;
  tablespace: unknown;
  accessMethod: { method: string };
  columnStorage: unknown;
  // BigQuery の指定
  friendlyName: { value: string };
  labels: { value: string };
  expiration: { value: string };
  partitionExpiration: { value: string };
  partitionFilter: { value: string };
  collationSetting: { value: string };
  roundingMode: { value: string };
  encryptionKey: { value: string };
  accessControl: unknown;
  onlyDataset: { dataset: string };
  // 読み方
  untestedVersion: { product: string; version: string; withoutPeriods?: true };
  notDefinition: unknown;
  unappliedChanges: unknown;
  grantedTables: { tables: number };
  // 調べていない理由
  noPrivilege: unknown;
  oldExport: unknown;
  queryFailed: unknown;
}
export type DetailCode = keyof Details;
type DetailOf = { [C in DetailCode]: { code: C } & Details[C] }[DetailCode];

/** 図にできないものの説明。文字列は、DB の定義などから来た、そのまま出すもの */
export type Detail = string | DetailOf;

/** 説明の文を作る表。どの種類も欠かせない */
export type DetailTexts<T = string> = { [C in DetailCode]: (values: Details[C]) => T };
export const detailWriter =
  <T>(texts: DetailTexts<T>) =>
  (detail: Detail): T | string =>
    typeof detail === "string" ? detail : (texts[detail.code] as (values: Detail) => T)(detail);

/** 知らせを足す。table は、付いているテーブルかビュー */
export type Skip = (code: NoteCode, target: string, detail?: Detail, table?: string) => void;
export const skipInto =
  (skipped: Skipped[]): Skip =>
  (code, name, detail = "", table) =>
    skipped.push({ code, name, detail, ...(table === undefined ? {} : { table }) });

const RANKS: ReadonlyMap<NoteCode, number> = new Map(NOTE_CODES.map((code, i) => [code, i]));
export const compareNotes = (a: Skipped, b: Skipped): number =>
  (RANKS.get(a.code) ?? 0) - (RANKS.get(b.code) ?? 0) || compare(a.name, b.name);
