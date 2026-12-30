// 知らない項目のエラーに出す、そこで使える項目の名前。本当に使えるものを、過不足なく出すこと。
import { expect, test } from "vitest";
import { ModelFileError, validateModel } from "../../src/core/file.ts";
import { type ReportedIssue, reportInvalid } from "../../src/core/issue-report.ts";
import { DATABASES, type Database, FORMAT_VERSION } from "../../src/core/model.ts";
import { LANGUAGES, type Language } from "../../src/i18n/languages.ts";

type Raw = Record<string, unknown>;
const UNKNOWN = "himitsu";

/** すべての種類の項目が 1 つずつあるモデル */
const whole = (database: Database) => ({
  format: "kasasagi",
  formatVersion: FORMAT_VERSION,
  name: "m",
  database,
  ...(database === "postgresql" ? { schema: "public" } : {}),
  domains: [{ name: "d", type: "INT64" }],
  tables: [
    {
      name: "secret_table",
      columns: [{ name: "secret_column", type: "INT64" }],
      primaryKey: { columns: ["secret_column"] },
      uniques: [{ name: "u", columns: ["secret_column"] }],
      indexes: [{ name: "i", columns: [{ name: "secret_column" }] }],
    },
  ],
  views: [
    { name: "v", sql: ["select 1 as a"], columns: [{ name: "a" }] },
    ...(database === "postgresql" || database === "bigquery"
      ? [{ name: "w", sql: ["select 1 as a"], columns: [], materialized: true }]
      : []),
  ],
  relations: [
    {
      name: "r",
      parent: { table: "secret_table", columns: ["secret_column"] },
      child: { table: "secret_table", columns: ["secret_column"] },
      childCardinality: "0..n",
    },
  ],
  layout: { secret_table: { x: 0, y: 0 } },
});

/** 項目を持つところの、すべての場所 */
function places(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(value)) return value.flatMap((v, i) => places(v, [...path, i]));
  if (typeof value !== "object" || value === null) return [];
  const inside = Object.entries(value).flatMap(([k, v]) => places(v, [...path, k]));
  // layout の下に並ぶのは、項目ではなくテーブルの名前
  return path.length === 1 && path[0] === "layout" ? inside : [path, ...inside];
}
function withKey(raw: Raw, path: (string | number)[], ...keys: string[]): Raw {
  const copy = structuredClone(raw);
  const at = path.reduce<unknown>((v, k) => (v as Record<string | number, unknown>)[k], copy) as Raw;
  for (const key of keys) at[key] ??= null;
  return copy;
}
function issuesOf(raw: Raw, language: Language = "ja"): ReportedIssue[] {
  try {
    validateModel(raw);
    return [];
  } catch (e) {
    if (e instanceof ModelFileError) return reportInvalid(e, "x", language).issues;
    throw e;
  }
}
const pointer = (path: (string | number)[]) => path.map((k) => `/${k}`).join("");
const allowedIn = (raw: Raw, path: (string | number)[]) =>
  issuesOf(withKey(raw, path, UNKNOWN)).find((i) => i.pointer === pointer([...path, UNKNOWN]))?.allowed;

/** どこかの DB の、どこかで使える項目 */
const EVERY = [
  ...new Set(DATABASES.flatMap((d) => places(whole(d)).flatMap((p) => allowedIn(whole(d), p) ?? []))),
];

test.each(DATABASES)("%s: 出した名前はどれも使え、出していない名前は、どれも断られる", (database) => {
  const raw = whole(database);
  const found = places(raw);
  expect(found.length).toBeGreaterThanOrEqual(14);
  for (const path of found) {
    const allowed = allowedIn(raw, path);
    expect(allowed, pointer(path)).toBeDefined();
    const others = EVERY.filter((name) => !allowed?.includes(name));
    // 値の誤りは出るが、知らない項目とは言わない
    const known = issuesOf(withKey(raw, path, ...(allowed ?? [])));
    expect(known.filter((i) => i.code === "unknownProperty")).toEqual([]);
    const view = path[0] === "views" && path.length === 2;
    for (const name of others) {
      const [issue] = issuesOf(withKey(raw, path, name)).filter(
        (i) => i.pointer === pointer([...path, name]),
      );
      // マテリアライズドビューだけの項目などは、値まで正しいときに、組み合わせの誤りになる
      if (view && issue?.code !== "unknownProperty") {
        const usable = (raw.views as Raw[]).some((_, i) => allowedIn(raw, ["views", i])?.includes(name));
        expect(usable, `${pointer(path)} ${name}`).toBe(true);
      } else expect(issue?.code, `${pointer(path)} ${name}`).toBe("unknownProperty");
    }
  }
});

test("DB の種類と、ビューの種類で変わる", () => {
  const of = (database: Database, ...path: (string | number)[]) => allowedIn(whole(database), path);
  expect(of("postgresql")).toContain("schema");
  expect(of("sqlite")).not.toContain("schema");
  expect(of("bigquery", "tables", 0)).toContain("partitionBy");
  expect(of("mysql", "tables", 0)).not.toContain("partitionBy");
  const base = ["name", "logicalName", "comment", "sql", "columns"];
  expect(of("sqlite", "views", 0)).toEqual(base);
  expect(of("mariadb", "views", 0)).toEqual([...base, "security", "checkOption"]);
  expect(of("postgresql", "views", 0)).toEqual([...base, "security", "checkOption", "materialized"]);
  expect(of("postgresql", "views", 1)).toEqual([...base, "materialized", "indexes", "noData"]);
  // 使えない materialized を書いてあっても、普通のビューとして出す
  const mysql = whole("mysql");
  const [issue] = issuesOf({ ...mysql, views: [{ ...mysql.views[0], materialized: true }] });
  expect(issue).toMatchObject({ pointer: "/views/0/materialized", allowed: of("mysql", "views", 0) });
});

test("文と JSON の両方に、どの言語でも出す。ファイルの中の名前は入れない", () => {
  const raw = withKey(whole("postgresql"), ["views", 0], "query", "definition");
  for (const language of LANGUAGES) {
    const [issue, ...more] = issuesOf(raw, language);
    expect(more).toEqual([]);
    // 知らない項目が 2 つ以上なら、含むところを指し、1 回だけ出す
    expect(issue).toMatchObject({ code: "unknownProperty", pointer: "/views/0", at: { view: "v" } });
    for (const name of issue?.allowed ?? []) expect(issue?.message).toContain(name);
  }
  expect(issuesOf(raw, "en")[0]?.message).toBe(
    'views[0](v): Unrecognized keys: "query", "definition". You can use these properties here: name, logicalName, comment, sql, columns, security, checkOption, and materialized',
  );
  expect(EVERY.filter((name) => name.startsWith("secret") || name === UNKNOWN)).toEqual([]);
});

test("ほかの誤りには付けず、DB の種類が分からなければ、当て推量で出さない", () => {
  const { database: _, ...none } = withKey(whole("postgresql"), ["tables", 0], UNKNOWN);
  const issues = issuesOf(none);
  expect(issues.map((i) => i.code)).toEqual(expect.arrayContaining(["missingProperty", "unknownProperty"]));
  for (const issue of issues) expect(issue).not.toHaveProperty("allowed");
  const wrong = issuesOf({ ...whole("mysql"), name: 1, tables: [{}] });
  expect(wrong.length).toBeGreaterThan(1);
  for (const issue of wrong) expect(issue).not.toHaveProperty("allowed");
});
