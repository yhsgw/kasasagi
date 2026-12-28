// SELECT 文の読み取り。SQLite は、Node.js に同梱の本物が読んだテーブルと比べる。
import { constants, DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { type QuerySyntax, readQuery } from "../../src/core/sql/query.ts";
import { BIGQUERY_QUERY, MYSQL_QUERY, POSTGRESQL_QUERY, SQLITE_QUERY } from "../../src/core/sql/syntaxes.ts";
import { forSqlite } from "../sqlite-samples.ts";
import { say } from "../texts.ts";
import { BIGQUERY, COMMON, SQLITE, shopTables } from "../view-samples.ts";

const SYNTAXES: [string, QuerySyntax][] = [
  ["postgresql", POSTGRESQL_QUERY],
  ["mysql", MYSQL_QUERY],
  ["sqlite", SQLITE_QUERY],
  ["bigquery", BIGQUERY_QUERY],
];
const tablesOf = (sql: string, syntax: QuerySyntax) =>
  [...new Set(readQuery(sql, syntax).sources.map((s) => s.path.at(-1)?.text.toLowerCase() ?? ""))].sort();
const problem = (sql: string, syntax = POSTGRESQL_QUERY) => say(readQuery(sql, syntax).problem?.text);
const names = (sql: string, syntax = POSTGRESQL_QUERY) =>
  readQuery(sql, syntax).outputs?.map((o) => (o.star ? "*" : o.name));

test("SQLite の、元になるテーブルとカラムの名前が、本物と一致する", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`${generateDdl(forSqlite(shopTables()))} create index cx on customer (id);`);
  const known = new Set(shopTables().tables.map((t) => t.name));
  const wrong: unknown[] = [];
  for (const sql of [...COMMON, ...SQLITE]) {
    db.exec(`create view v as ${sql}\n`);
    const used = new Set<string>();
    db.setAuthorizer((action, table) => {
      if (action === constants.SQLITE_READ && table) used.add(table);
      return constants.SQLITE_OK;
    });
    const statement = db.prepare("select * from v");
    db.setAuthorizer(null);
    const found = tablesOf(sql, SQLITE_QUERY);
    // 本物は、base_view の元まで報告する
    if (found.includes("base_view")) found.push("customer");
    const expected = [...used].filter((t) => known.has(t)).sort();
    const actual = [...new Set(found)].filter((t) => t !== "base_view").sort();
    if (actual.join() !== expected.join()) wrong.push({ sql, actual, expected });
    const columns = statement.columns().map((c) => c.name);
    const read = names(sql, SQLITE_QUERY);
    const same =
      !read ||
      (read.length === columns.length &&
        read.every((n, i) => n?.toLowerCase() === (n && columns[i]?.toLowerCase())));
    if (!same) wrong.push({ sql, read, columns });
    db.exec("drop view v");
  }
  expect(wrong).toEqual([]);
});

test.each(BIGQUERY)("BigQuery: %s", (sql, tables, outputs) => {
  const query = readQuery(sql, BIGQUERY_QUERY);
  expect(query.problem).toBeUndefined();
  expect(tablesOf(sql, BIGQUERY_QUERY)).toEqual(tables);
  expect(query.outputs?.map((o) => o.name)).toEqual(outputs);
});

describe("出力するカラム", () => {
  test.each<[string, (string | undefined)[] | undefined]>([
    ['select a, t.b, c as d, sum(e) f, 1 + 2, "G h", X from t', ["a", "b", "d", "f", undefined, "G h", "x"]],
    ["select *, t.*, count(*) from t", ["*", "*", undefined]],
    ["with a as (select 1 as x) select x as y from a union select 2", ["y"]],
    ["(select distinct on (a) b, c from t)", ["b", "c"]],
    ["select a is distinct from b as c, d from t", ["c", "d"]],
    ["select array[a, b] as list, (select x from y) as z from t", ["list", "z"]],
    ["select case when a then b end, now() - interval '1' day from t", [undefined, undefined]],
    ["values (1, 2)", undefined],
  ])("%s", (sql, expected) => expect(names(sql)).toEqual(expected));
});

test("別名が指すテーブルを、副問い合わせの中と外で区別する", () => {
  const { references } = readQuery(
    "select a.x, (select a.y from two a where a.z = b.w) as s, c.v from one a, three b, (select 1 as v) c",
    POSTGRESQL_QUERY,
  );
  const found = references.map((r) => `${r.qualifier}.${r.column}=${r.sources.map((s) => s.path[0]?.text)}`);
  expect(found.sort()).toEqual(["a.x=one", "a.y=two", "a.z=two", "b.w=three"]);
});

describe("DDL に書けない SELECT 文", () => {
  test.each<[string, string, QuerySyntax, RegExp]>([
    ["空", "  \n", POSTGRESQL_QUERY, /SELECT 文がありません/],
    ["コメントだけ", "-- x", POSTGRESQL_QUERY, /SELECT 文がありません/],
    ["ほかの文", "delete from t", POSTGRESQL_QUERY, /SELECT か WITH/],
    ["FROM から始める", "from t", POSTGRESQL_QUERY, /SELECT か WITH/],
    ["文の終わり", "select 1; drop table t", POSTGRESQL_QUERY, /; は書けません/],
    ["最後の ;", "select 1;", MYSQL_QUERY, /; は書けません/],
    [
      "データを変える WITH",
      "with x as (delete from t returning *) select * from x",
      POSTGRESQL_QUERY,
      /データを変える/,
    ],
    ["閉じない引用符", "select 'a", POSTGRESQL_QUERY, /引用符が閉じて/],
    ["閉じない名前", 'select "a', POSTGRESQL_QUERY, /引用符が閉じて/],
    ["閉じない $$", "select $a$ x $b$", POSTGRESQL_QUERY, /引用符が閉じて/],
    ["閉じないコメント", "select 1 /* a /* b */", POSTGRESQL_QUERY, /コメントが閉じて/],
    ["\\ で閉じない引用符", "select 'a\\'", MYSQL_QUERY, /引用符が閉じて/],
    ["開いた括弧", "select (1", POSTGRESQL_QUERY, /括弧/],
    ["余る括弧", "select 1) as x (", POSTGRESQL_QUERY, /括弧/],
    ["psql のコマンド", "select 1 \\! ls", POSTGRESQL_QUERY, /\\ は書けません/],
    [
      "全角の空白に続く $$ は名前の一部",
      "select 1 as x\u3000$$ \\! ls\n$$",
      POSTGRESQL_QUERY,
      /\\ は書けません/,
    ],
    ["NBSP の前の -- はコメントではない", "select 1 as x --\u00a0\\! ls", MYSQL_QUERY, /\\ は書けません/],
    ["実行されるコメント", "select 1 /*! ; drop table t */", MYSQL_QUERY, /実行されるコメント/],
    ["MariaDB だけで実行されるコメント", "select 1 /*M! + 1 */", MYSQL_QUERY, /実行されるコメント/],
    ["制御文字", "select 1 \0", POSTGRESQL_QUERY, /制御文字/],
    ["/ だけの行", "select 1\n / \n.shell ls", SQLITE_QUERY, /だけの行/],
    ["go だけの行", "select 1 as x\nGO\n.shell ls", SQLITE_QUERY, /だけの行/],
  ])("%s", (_title, sql, syntax, expected) => expect(problem(sql, syntax)).toMatch(expected));

  test("引用符とコメントの中なら書ける", () => {
    expect(problem("select ';\\' as a, \";\" as b, $$;\\$$ as c -- ; \\\n/* ; \\ */")).toBeUndefined();
    expect(problem("select '\n/\n' as a, 4\n/ 2 as b", SQLITE_QUERY)).toBeUndefined();
    expect(problem("select ';\\'' as a, `;` as b # ; \\", MYSQL_QUERY)).toBeUndefined();
  });
});

// 長さの 2 乗の時間がかかるものは、20 万文字で 10 秒を超える
describe.each(SYNTAXES)("長い入力でも止まらない: %s", (_name, syntax) => {
  const fill = (piece: string, start = "select 1 as x", length = 200_000) =>
    start + piece.repeat(Math.floor((length - start.length) / piece.length));
  test.each<[string, string]>([
    ["閉じない '", fill("a ", "select '")],
    ['閉じない "', fill("a ", 'select "')],
    ["閉じない `", fill("a ", "select `")],
    ["閉じない [", fill("a ", "select [")],
    ["閉じないコメント", fill("/* ")],
    ["閉じない $a$", fill("$a$ $b$")],
    ["いろいろな $", fill(" $a", "select ")],
    ["\\ の並び", fill("\\", "select '")],
    ["引用符の並び", fill("'", "select ")],
    ["開く括弧", fill("(", "select ")],
    ["括弧の組", fill("(1)", "select ")],
    ["カラム", fill(", a.b as c", "select a.b")],
    ["名前の点", fill(".a", "select a")],
    ["テーブル", fill(", t a", "select a.x from t a")],
    [
      "違う別名と参照",
      `select ${Array.from({ length: 6_000 }, (_, i) => `a${i}.x`)} from ${Array.from({ length: 6_000 }, (_, i) => `t a${i}`)}`,
    ],
    ["同じ別名の参照", `select ${"a.x, ".repeat(20_000)}1 from t a${", t a".repeat(16_000)}`],
    ["WITH", `with a as (select 1)${", a as (select 1 from a)".repeat(8_000)} select 1 from a`],
    ["UNION", fill(" union all select 1 from t", "select 1 from t")],
    ["副問い合わせの入れ子", `select 1 from ${"(select 1 from ".repeat(190)}t${") x".repeat(190)}`],
    ["WITH の入れ子", `${"with a as (".repeat(190)}select 1 from t${") select 1 from a".repeat(190)}`],
    ["STRUCT", fill("struct<", "select ")],
    ["行に 1 つの記号", fill("\n/ 1", "select 1")],
    ["1 行の /", fill("/", "select 1\n")],
    ["空白", fill(" \t")],
    ["空の行", fill("\n")],
    ["-", fill("-", "select ")],
    ["100 万文字のカラム", fill(", a.b as c", "select a.b", 1_000_000)],
    ["数字", fill("1.", "select ")],
    ["絵文字", fill("😀", "select ")],
  ])("%s", (_title, sql) => {
    const started = performance.now();
    readQuery(sql, syntax);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
  test("100 万文字を超えるものと、深すぎる括弧は、読まずに断る", () => {
    expect(say(readQuery(fill(" ", "select", 1_000_100), syntax).problem?.text)).toMatch(/1,000,000 文字/);
    expect(say(readQuery(`select ${"(".repeat(300)}1${")".repeat(300)}`, syntax).problem?.text)).toMatch(
      /深すぎ/,
    );
  });
});
