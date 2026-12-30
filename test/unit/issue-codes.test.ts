// 公開する符号。名前は一度出すと変えられないので、一覧と、符号ごとの例を固定する。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { findIssues } from "../../src/core/dialects/index.ts";
import { ModelFileError, readModelFile } from "../../src/core/file.ts";
import { ISSUE_CODES, type IssueCode } from "../../src/core/issue-codes.ts";
import { type ReportedIssue, reportDesign, reportInvalid } from "../../src/core/issue-report.ts";
import { type Database, emptyModel, FORMAT_VERSION } from "../../src/core/model.ts";
import { LANGUAGES, type Language } from "../../src/i18n/languages.ts";
import { REJECTED as BIGQUERY } from "../bigquery-samples.ts";
import { brokenModel } from "../broken.ts";
import { JAPANESE } from "../japanese.ts";
import { REJECTED as MARIADB } from "../mariadb-samples.ts";
import { REJECTED as MYSQL } from "../mysql-samples.ts";
import { REJECTED as SQLITE } from "../sqlite-samples.ts";
import { REJECTED_MATERIALIZED, REJECTED_VIEWS, shopTables } from "../view-samples.ts";

/** コマンドの JSON に入る誤り。読めないファイルと、設計の検査のどちらでも */
function report(raw: unknown, language: Language = "ja"): ReportedIssue[] {
  const text = typeof raw === "string" ? raw : JSON.stringify(raw);
  try {
    const { model, raw } = readModelFile(new TextEncoder().encode(text));
    return reportDesign(model, raw, findIssues(model), language);
  } catch (e) {
    if (e instanceof ModelFileError) return reportInvalid(e, "x", language).issues;
    throw e;
  }
}

const NOT_FOUND = Symbol("ない");
/** JSON Pointer を、RFC 6901 のとおりにたどる */
const follow = (raw: unknown, pointer: string): unknown =>
  pointer
    .split("/")
    .slice(1)
    .map((k) => k.replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce<unknown>(
      (value, key) =>
        typeof value === "object" && value !== null && Object.hasOwn(value, key)
          ? (value as Record<string, unknown>)[key]
          : NOT_FOUND,
      raw,
    );

const model = (database: Database, more: object) => ({
  ...emptyModel("m", database),
  ...(database === "postgresql" ? { schema: "public" } : {}),
  ...more,
});
const col = (name: string, type = "integer", more = {}) => ({ name, type, ...more });
const table = (name: string, columns: object[], more = {}) => ({ name, columns, ...more });
const id = (type?: string) => col("id", type, { notNull: true });
const keyed = (name: string, columns: object[] = [id()], more = {}) =>
  table(name, columns, { primaryKey: { columns: ["id"] }, ...more });
const relation = (more = {}) => ({
  name: "fk",
  parent: { table: "p", columns: ["id"] },
  child: { table: "c", columns: ["p_id"] },
  childCardinality: "0..n",
  ...more,
});
/** p と、p を参照する c */
const pair = (more = {}, column: object = col("p_id"), parent: object = keyed("p")) => ({
  tables: [parent, keyed("c", [id(), column])],
  relations: [relation(more)],
});
const view = (sql: string, more = {}) => ({ name: "v", sql: [sql], columns: [], ...more });
const many = (count: number, type = "integer") => Array.from({ length: count }, (_, i) => col(`c${i}`, type));
/** ビューがあると、版が変わる */
const views = (database: Database, list: object[], tables: object[] = [keyed("t")]) =>
  model(database, { formatVersion: FORMAT_VERSION, tables, views: list });

type Example = [
  code: IssueCode,
  title: string,
  raw: unknown,
  pointer: string | undefined,
  value: unknown,
  at?: object,
];
const PG = "postgresql";
// biome-ignore format: 1 行に 1 つの例を書く
const EXAMPLES: Example[] = [
  ["notJson", "壊れた JSON", '{ "format": ', undefined, undefined],
  ["notModel", "別の JSON", { password: "x" }, undefined, undefined],
  ["newerFormatVersion", "新しい版", model(PG, { formatVersion: 99 }), "/formatVersion", 99],
  ["invalidFormatVersion", "整数でない", model(PG, { formatVersion: "1" }), "/formatVersion", "1"],
  ["invalidFormatVersion", "DB と合わない", model("mysql", { formatVersion: 1 }), "/formatVersion", 1],
  ["unknownDatabase", "知らない DB", model(PG, { database: "db9" }), "/database", "db9"],
  ["missingProperty", "項目がない", model(PG, { tables: [{ name: "t" }] }), "/tables/0", { name: "t" }, { table: "t" }],
  ["missingProperty", "一番上の項目がない", { format: "kasasagi", formatVersion: 1, database: PG, tables: [] }, "", { format: "kasasagi", formatVersion: 1, database: PG, tables: [] }],
  ["unknownProperty", "1 つ", model(PG, { tables: [table("t", [col("a", "text", { "a/b~c": 1 })])] }), "/tables/0/columns/0/a~1b~0c", 1, { table: "t", column: "a" }],
  ["unknownProperty", "2 つなら、含むところ", model(PG, { tables: [table("t", [], { x: 1, y: 2 })] }), "/tables/0", { name: "t", columns: [], x: 1, y: 2 }, { table: "t" }],
  ["invalidValue", "型が違う", model(PG, { tables: [table("t", [col("a", "text", { notNull: "yes" })])] }), "/tables/0/columns/0/notNull", "yes", { table: "t", column: "a" }],
  ["invalidValue", "位置が整数でない", model(PG, { tables: [table("a/b", [col("a")])], layout: { "a/b": { x: 0.5, y: 0 } } }), "/layout/a~1b/x", 0.5, { table: "a/b" }],
  ["unknownTable", "リレーション", model(PG, pair({ parent: { table: "gone", columns: ["id"] } })), "/relations/0/parent/table", "gone", { relation: "fk", table: "gone" }],
  ["unknownTable", "layout", model(PG, { layout: { "~/x": { x: 0, y: 0 } } }), "/layout/~0~1x", { x: 0, y: 0 }, { table: "~/x" }],
  ["unknownColumn", "リレーション", model(PG, pair({ child: { table: "c", columns: ["cust_id"] } })), "/relations/0/child/columns/0", "cust_id", { relation: "fk", table: "c", column: "cust_id" }],
  ["unknownColumn", "主キー", model(PG, { tables: [table("t", [col("a")], { primaryKey: { columns: ["a", "b"] } })] }), "/tables/0/primaryKey/columns/1", "b", { table: "t", column: "b" }],
  ["unknownColumn", "インデックス", model(PG, { tables: [keyed("t", [id()], { indexes: [{ name: "i", columns: [{ name: "id" }, { name: "b" }] }] })] }), "/tables/0/indexes/0/columns/1/name", "b", { table: "t", index: "i", column: "b" }],
  ["unknownColumn", "ビューのクラスタリング", views("bigquery", [view("select 1 as a", { materialized: true, clusterBy: ["b"] })], []), "/views/0/clusterBy/0", "b", { view: "v", column: "b" }],
  ["unknownDomain", "型ドメイン", model(PG, { tables: [table("t", [{ name: "a", domain: "gone" }])] }), "/tables/0/columns/0/domain", "gone", { table: "t", column: "a" }],
  ["repeatedColumn", "ユニーク制約", model(PG, { tables: [keyed("t", [id()], { uniques: [{ name: "u", columns: ["id", "id"] }] })] }), "/tables/0/uniques/0/columns/1", "id", { table: "t", unique: "u", column: "id" }],
  ["typeOrDomainRequired", "どちらもない", model(PG, { tables: [table("t", [{ name: "a" }])] }), "/tables/0/columns/0", { name: "a" }, { table: "t", column: "a" }],
  ["foreignKeyColumnCountMismatch", "数が違う", model(PG, pair({ child: { table: "c", columns: ["id", "p_id"] } })), "/relations/0", relation({ child: { table: "c", columns: ["id", "p_id"] } }), { relation: "fk", table: "c" }],
  ["invalidViewOption", "普通のビューの noData", views(PG, [view("select id from t", { noData: true })]), "/views/0/noData", true, { view: "v" }],

  ["invalidName", "空白で始まる", model(PG, { tables: [table(" t", [col("a")])] }), "/tables/0/name", " t", { table: " t" }],
  ["invalidName", "型ドメイン", model(PG, { domains: [{ name: "", type: "text" }] }), "/domains/0/name", "", { domain: "" }],
  ["invalidName", "DB で使えない文字", model("bigquery", { tables: [table("t", [col("a.b", "INT64")])] }), "/tables/0/columns/0/name", "a.b", { table: "t", column: "a.b" }],
  ["reservedName", "スキーマ", model(PG, { schema: "pg_x" }), "/schema", "pg_x"],
  ["nameTooLong", "カラム", model(PG, { tables: [keyed("t", [id(), col("a".repeat(64))])] }), "/tables/0/columns/1/name", "a".repeat(64), { table: "t", column: "a".repeat(64) }],
  ["duplicateName", "テーブル。2 つ目を指す", model(PG, { tables: [table("t", [col("a")]), table("u", [col("a")]), table("t", [col("b")])] }), "/tables/2/name", "t", { table: "t" }],
  ["duplicateName", "カラム。2 つ目を指す", model(PG, { tables: [table("t", [col("a"), col("b"), col("a")])] }), "/tables/0/columns/2/name", "a", { table: "t", column: "a" }],
  ["duplicateName", "リレーション", model(PG, { ...pair(), relations: [relation(), relation()] }), "/relations/1/name", "fk", { relation: "fk", table: "c" }],
  ["duplicateName", "インデックスと主キー", model(PG, { tables: [keyed("t", [id()], { indexes: [{ name: "t_pkey", columns: [{ name: "id" }] }] })] }), "/tables/0/indexes/0/name", "t_pkey", { table: "t", index: "t_pkey" }],
  ["duplicateName", "名前を省いた主キー", model(PG, { tables: [keyed("t"), table("t_pkey", [col("a")])] }), "/tables/0/primaryKey", { columns: ["id"] }, { table: "t" }],
  ["duplicateName", "MySQL のインデックス", model("mysql", { tables: [keyed("t", [id("int")], { indexes: [{ name: "i", columns: [{ name: "id" }] }, { name: "i", columns: [{ name: "id" }] }] })] }), "/tables/0/indexes/1/name", "i", { table: "t", index: "i" }],
  ["nameDiffersOnlyInCase", "テーブル", model("mysql", { tables: [keyed("t", [id("int")]), keyed("T", [id("int")])] }), "/tables/0/name", "t", { table: "t" }],

  ["noColumns", "空", model(PG, { tables: [table("t", [])] }), "/tables/0/columns", [], { table: "t" }],
  ["noPrimaryKey", "主キーがない", model(PG, { tables: [table("t", [col("a")])] }), "/tables/0", table("t", [col("a")]), { table: "t" }],
  ["invalidType", "ファイルの検査", model(PG, { tables: [table("t", [col("a", "a;")])] }), "/tables/0/columns/0/type", "a;", { table: "t", column: "a" }],
  ["invalidType", "設計の検査", model(PG, { tables: [keyed("t", [id(), col("a", "varchar(0)")])] }), "/tables/0/columns/1/type", "varchar(0)", { table: "t", column: "a" }],
  ["invalidType", "型ドメインなら、カラム", model(PG, { domains: [{ name: "d", type: "varchar(0)" }], tables: [keyed("t", [id(), { name: "a", domain: "d" }])] }), "/tables/0/columns/1", { name: "a", domain: "d" }, { table: "t", column: "a" }],
  ["notBuiltInType", "拡張の型", model(PG, { tables: [keyed("t", [id(), col("a", "citext")])] }), "/tables/0/columns/1/type", "citext", { table: "t", column: "a" }],
  ["typeRequiresNewerVersion", "vector", model("mysql", { tables: [keyed("t", [id("int"), col("a", "vector(3)")])] }), "/tables/0/columns/1/type", "vector(3)", { table: "t", column: "a" }],
  ["textConvertedToNumber", "SQLite の知らない型", model("sqlite", { tables: [keyed("t", [id(), col("a", "string")])] }), "/tables/0/columns/1/type", "string", { table: "t", column: "a" }],
  ["notNullNotAllowed", "ARRAY", model("bigquery", { tables: [table("t", [col("a", "ARRAY<INT64>", { notNull: true })])] }), "/tables/0/columns/0/notNull", true, { table: "t", column: "a" }],

  ["invalidDefault", "別の文になる式", model(PG, { tables: [keyed("t", [id(), col("a", "integer", { default: "1; drop table x" })])] }), "/tables/0/columns/1/default", "1; drop table x", { table: "t", column: "a" }],
  ["identityWithDefault", "両方", model(PG, { tables: [keyed("t", [col("id", "integer", { identity: "always", default: "1" })])] }), "/tables/0/columns/0/default", "1", { table: "t", column: "id" }],
  ["invalidIdentityType", "text", model(PG, { tables: [keyed("t", [col("id", "text", { identity: "always" })])] }), "/tables/0/columns/0/identity", "always", { table: "t", column: "id" }],
  ["identityNotKey", "キーでない", model("mysql", { tables: [table("t", [col("a", "int", { identity: "byDefault" })])] }), "/tables/0/columns/0/identity", "byDefault", { table: "t", column: "a" }],
  ["multipleIdentities", "2 つ目を指す", model("mysql", { tables: [table("t", [col("a", "serial"), col("b", "int"), col("c", "serial")])] }), "/tables/0/columns/2", col("c", "serial"), { table: "t", column: "c" }],
  ["invalidOnUpdateTimestamp", "int", model("mysql", { tables: [keyed("t", [id("int"), col("a", "int", { default: "1 ON UPDATE CURRENT_TIMESTAMP" })])] }), "/tables/0/columns/1/default", "1 ON UPDATE CURRENT_TIMESTAMP", { table: "t", column: "a" }],

  ["tooManyColumns", "SQLite", model("sqlite", { tables: [table("t", many(2001))] }), "/tables/0/columns", many(2001), { table: "t" }],
  ["tooManyKeyColumns", "MySQL", model("mysql", { tables: [table("t", many(17, "int"), { primaryKey: { columns: many(17).map((c) => c.name) } })] }), "/tables/0/primaryKey/columns", many(17).map((c) => c.name), { table: "t" }],
  ["tooManyKeyColumns", "BigQuery", model("bigquery", { tables: [table("t", many(17, "INT64"), { primaryKey: { columns: many(17).map((c) => c.name) } })] }), "/tables/0/primaryKey/columns", many(17).map((c) => c.name), { table: "t" }],
  ["tooManyForeignKeys", "65", model("bigquery", { tables: [table("p", [col("id", "INT64")], { primaryKey: { columns: ["id"] } }), table("c", [col("p_id", "INT64")])], relations: Array.from({ length: 65 }, (_, i) => relation({ name: `f${i}` })) }), "/tables/1", table("c", [col("p_id", "INT64")]), { table: "c" }],
  ["commentTooLong", "カラム", model("mysql", { tables: [keyed("t", [id("int"), col("a", "int", { comment: "x".repeat(1025) })])] }), "/tables/0/columns/1", col("a", "int", { comment: "x".repeat(1025) }), { table: "t", column: "a" }],
  ["rowTooLarge", "varchar", model("mysql", { tables: [table("t", [col("a", "varchar(16384)")])] }), "/tables/0/columns", [col("a", "varchar(16384)")], { table: "t" }],
  ["keyTooLong", "ユニーク制約", model("mysql", { tables: [table("t", [col("a", "varchar(1000)")], { uniques: [{ name: "u", columns: ["a"] }] })] }), "/tables/0/uniques/0/columns", ["a"], { table: "t", unique: "u" }],
  ["queryTooLong", "BigQuery", views("bigquery", [view(`select '${"x".repeat(270_000)}' as a`)], []), "/views/0/sql", [`select '${"x".repeat(270_000)}' as a`], { view: "v" }],

  ["invalidKeyColumnType", "主キー", model("mysql", { tables: [table("t", [col("a", "int"), col("b", "text")], { primaryKey: { columns: ["a", "b"] } })] }), "/tables/0/primaryKey/columns/1", "b", { table: "t", column: "b" }],
  ["indexCoversPrefixOnly", "MariaDB", model("mariadb", { tables: [keyed("t", [id("int"), col("a", "text")], { indexes: [{ name: "i", columns: [{ name: "a" }] }] })] }), "/tables/0/indexes/0/columns/0", { name: "a" }, { table: "t", index: "i", column: "a" }],
  ["referenceNotKey", "ユニークでない", model(PG, pair({}, col("p_id"), table("p", [id()]))), "/relations/0/parent", { table: "p", columns: ["id"] }, { relation: "fk", table: "p" }],
  ["incompatibleTypes", "uuid", model(PG, pair({}, col("p_id", "uuid"))), "/relations/0/child/columns/0", "p_id", { relation: "fk", table: "c", column: "p_id" }],
  ["incompatibleTypes", "BigQuery では、型が違えばエラー", model("bigquery", { tables: [table("p", [col("id", "INT64")], { primaryKey: { columns: ["id"] } }), table("c", [col("p_id", "STRING")])], relations: [relation()] }), "/relations/0/child/columns/0", "p_id", { relation: "fk", table: "c", column: "p_id" }],
  ["differentTypes", "smallint", model(PG, pair({}, col("p_id", "smallint"))), "/relations/0/child/columns/0", "p_id", { relation: "fk", table: "c", column: "p_id" }],
  ["setNullOnNotNull", "On update の側", model(PG, pair({ onDelete: "cascade", onUpdate: "setNull" }, col("p_id", "integer", { notNull: true }))), "/relations/0/onUpdate", "setNull", { relation: "fk", table: "c" }],
  ["setDefaultWithoutDefault", "デフォルトがない", model(PG, pair({ onDelete: "setDefault" }, col("p_id", "integer", { notNull: true }))), "/relations/0/onDelete", "setDefault", { relation: "fk", table: "c" }],
  ["setDefaultUnsupported", "MySQL", model("mysql", pair({ onUpdate: "setDefault" }, col("p_id", "int"), keyed("p", [id("int")]))), "/relations/0/onUpdate", "setDefault", { relation: "fk", table: "c" }],
  ["notInDdl", "主キーの名前", model("bigquery", { tables: [table("t", [col("a", "INT64")], { primaryKey: { name: "k", columns: ["a"] } })] }), "/tables/0/primaryKey/name", "k", { table: "t" }],
  ["notInDdl", "On delete", model("bigquery", { tables: [table("p", [col("id", "INT64")], { primaryKey: { columns: ["id"] } }), table("c", [col("p_id", "INT64")])], relations: [relation({ onDelete: "cascade" })] }), "/relations/0/onDelete", "cascade", { relation: "fk", table: "c" }],

  ["invalidPartition", "ないカラム", model("bigquery", { tables: [table("t", [col("a", "INT64")], { partitionBy: "gone" })] }), "/tables/0/partitionBy", "gone", { table: "t" }],
  ["invalidClusteringColumnType", "JSON", model("bigquery", { tables: [table("t", [col("a", "INT64"), col("b", "JSON")], { clusterBy: ["a", "b"] })] }), "/tables/0/clusterBy/1", "b", { table: "t", column: "b" }],

  ["invalidQuery", "2 つの文", views(PG, [view("select 1 as a; select 2")]), "/views/0/sql", ["select 1 as a; select 2"], { view: "v" }],
  ["invalidQuery", "sql を書いていない", views(PG, [{ name: "v" }]), "/views/0", { name: "v" }, { view: "v" }],
  ["viewCycle", "自分を読む", views(PG, [view("select a from v")]), "/views/0/sql", ["select a from v"], { view: "v" }],
  ["unknownSource", "ないテーブル", views(PG, [view("select a from gone")]), "/views/0/sql", ["select a from gone"], { view: "v" }],
  ["unknownSourceColumn", "ないカラム", views(PG, [view("select t.gone from t")]), "/views/0/sql", ["select t.gone from t"], { view: "v" }],
  ["selectStar", "*", views(PG, [view("select * from t")]), "/views/0/sql", ["select * from t"], { view: "v" }],
  ["viewColumnCountMismatch", "多すぎる", views(PG, [view("select id from t", { columns: [{ name: "a" }, { name: "b" }] })]), "/views/0/columns", [{ name: "a" }, { name: "b" }], { view: "v" }],
  ["viewColumnNameMismatch", "名前が違う", views("bigquery", [view("select 1 as a, 2 as b", { materialized: true, nonIncremental: true, stalenessMinutes: 60, columns: [{ name: "a" }, { name: "c" }] })], []), "/views/0/columns/1/name", "c", { view: "v", column: "c" }],
  ["duplicateOutputColumn", "重複", views(PG, [view("select id, id from t")]), "/views/0/sql", ["select id, id from t"], { view: "v" }],
  ["checkOptionNotAllowed", "distinct", views(PG, [view("select distinct id from t", { checkOption: "local" })]), "/views/0/checkOption", "local", { view: "v" }],
  ["readsEmptyView", "中身のないビュー", views(PG, [view("select id from t", { name: "m", materialized: true, noData: true }), view("select id from m", { materialized: true })]), "/views/1/sql", ["select id from m"], { view: "v" }],
  ["unqualifiedSource", "データセットがない", views("bigquery", [view("select id from other")], []), "/views/0/sql", ["select id from other"], { view: "v" }],
  ["notAllowedInMaterializedView", "システム変数", views("bigquery", [view("select @@time_zone as a", { materialized: true })], []), "/views/0/sql", ["select @@time_zone as a"], { view: "v" }],
  ["notIncrementallyRefreshable", "ORDER BY", views("bigquery", [view("select 1 as a order by a", { materialized: true })], []), "/views/0/sql", ["select 1 as a order by a"], { view: "v" }],
  ["invalidStaleness", "短すぎる", views("bigquery", [view("select 1 as a", { materialized: true, stalenessMinutes: 1 })], []), "/views/0/stalenessMinutes", 1, { view: "v" }],
  ["previewFeature", "UNION ALL", views("bigquery", [view("select 1 as a union all select 2", { materialized: true })], []), "/views/0/sql", ["select 1 as a union all select 2"], { view: "v" }],
  ["tooManyClusteringColumns", "5 つ", model("bigquery", { tables: [table("t", many(5, "INT64"), { clusterBy: ["c0", "c1", "c2", "c3", "c4"] })] }), "/tables/0/clusterBy", ["c0", "c1", "c2", "c3", "c4"], { table: "t" }],
  ["referenceOrderMismatch", "並びが違う", model("mysql", { tables: [table("p", [col("a", "int"), col("b", "int")], { primaryKey: { columns: ["a", "b"] } }), table("c", [col("x", "int"), col("y", "int")])], relations: [relation({ parent: { table: "p", columns: ["b", "a"] }, child: { table: "c", columns: ["x", "y"] } })] }), "/relations/0/parent", { table: "p", columns: ["b", "a"] }, { relation: "fk", table: "p" }],
  ["unsupportedSelfReference", "BigQuery", model("bigquery", { tables: [table("c", [col("id", "INT64"), col("p_id", "INT64")], { primaryKey: { columns: ["id"] } })], relations: [relation({ parent: { table: "c", columns: ["id"] } })] }), "/relations/0/child", { table: "c", columns: ["p_id"] }, { relation: "fk", table: "c" }],
];

test.each(EXAMPLES.map((e) => [e[0], e[1], e] as const))(
  "%s: %s",
  (code, _, [, , raw, pointer, value, at]) => {
    const found = report(raw);
    const one = found.find((i) => i.code === code && i.pointer === pointer);
    expect(one, JSON.stringify(found.map((i) => [i.code, i.pointer, i.message]))).toBeDefined();
    expect(one?.at).toEqual(at);
    if (pointer !== undefined) expect(follow(raw, pointer)).toEqual(value);
  },
);
/** 値にすると消えるので、ファイルの中身で示す例。詳しくは test/server/format.test.ts と strict-read.test.ts にある */
const LOST_IF_READ: [IssueCode, content: Uint8Array][] = [
  ["notUtf8", new Uint8Array([0x22, 0xff, 0x22])],
  ["duplicateProperty", new TextEncoder().encode('{ "format": "kasasagi", "a": 1, "a": 1 }')],
];
test.each(LOST_IF_READ)("読むと消える内容: %s", (code, content) => {
  for (const language of LANGUAGES) {
    try {
      readModelFile(content);
    } catch (e) {
      const { issues } = reportInvalid(e as ModelFileError, "x", language);
      expect(issues).toMatchObject([{ code, line: 1, column: expect.any(Number) }]);
      expect(JAPANESE.test(issues[0]?.message ?? "")).toBe(language === "ja");
      continue;
    }
    throw new Error("読めてしまった");
  }
});
test("すべての符号に、例がある", () => {
  expect([...new Set([...EXAMPLES, ...LOST_IF_READ].map(([code]) => code))].sort()).toEqual(
    [...ISSUE_CODES].sort(),
  );
});

const ALL: unknown[] = [
  ...EXAMPLES.map(([, , raw]) => raw),
  brokenModel(),
  ...[...REJECTED_VIEWS, ...REJECTED_MATERIALIZED].map(([, views]) => ({ ...shopTables(), views })),
  ...(
    [
      ["mysql", MYSQL],
      ["mariadb", MARIADB],
      ["sqlite", SQLITE],
      ["bigquery", BIGQUERY],
    ] as const
  ).flatMap(([database, list]) => list.map(([, part]) => ({ ...emptyModel("x", database), ...part }))),
];
test("どの誤りも、場所をたどれて、場所の名前がファイルにある", () => {
  let count = 0;
  for (const raw of ALL) {
    for (const issue of report(raw)) {
      count++;
      if (issue.code === "notJson" || issue.code === "notModel") {
        expect(issue).not.toHaveProperty("pointer");
        expect(issue).not.toHaveProperty("at");
        continue;
      }
      expect(follow(raw, issue.pointer as string), issue.message).not.toBe(NOT_FOUND);
      const text = JSON.stringify(raw);
      for (const name of Object.values(issue.at ?? {})) expect(text).toContain(JSON.stringify(name));
      if (issue.table !== undefined) expect(Object.values(issue.at ?? {})).toContain(issue.table);
    }
  }
  expect(count).toBeGreaterThan(250);
});

// すべての例を 2 つの言語で調べるので、混んだ PC では 5 秒を超えることがある
test("言語で変わるのは、message だけ", { timeout: 30_000 }, () => {
  const shape = (raw: unknown, language: Language) =>
    report(raw, language).map(({ message: _, ...rest }) => rest);
  for (const raw of ALL) expect(shape(raw, "en")).toEqual(shape(raw, "ja"));
  expect(report('{ "a": ', "en")[0]?.message).toBe("Can't be read as JSON (line 1, column 8)");
  expect(report('{ "a": ', "ja")[0]?.message).toBe("JSON として読めません(1 行目の 8 文字目)");
});

test("名前は、決まった形で、1 文字違いのものがない", () => {
  for (const code of ISSUE_CODES) expect(code).toMatch(/^[a-z]+([A-Z][a-z]*\d*)*$/);
  const near = (a: string, b: string) => a !== b && (`${a}s` === b || a.toLowerCase() === b.toLowerCase());
  expect(ISSUE_CODES.flatMap((a) => ISSUE_CODES.filter((b) => near(a, b)).map((b) => [a, b]))).toEqual([]);
});

describe("固定した一覧", () => {
  test("消したり、名前を変えたりしない。足したときは、ここにも足す", () => {
    const text = readFileSync(new URL("../frozen/issue-codes.txt", import.meta.url), "utf8");
    expect([...ISSUE_CODES]).toEqual(text.trimEnd().split("\n"));
  });
  test.each(LANGUAGES)("文書の表に、すべてが 1 回ずつある: %s", (language) => {
    const file = language === "ja" ? "../../docs/issue-codes.md" : "../../docs/en/issue-codes.md";
    const rows =
      readFileSync(new URL(file, import.meta.url), "utf8").match(/^\| `(?!code`)\w+` \|.*$/gm) ?? [];
    expect(rows.map((r) => r.match(/`(\w+)`/)?.[1])).toEqual([...ISSUE_CODES]);
    // 意味が空のものがない。日本語の文書は日本語で、英語の文書は英語で書く
    for (const row of rows) expect(JAPANESE.test(row.split("|")[2] ?? "")).toBe(language === "ja");
  });
});
