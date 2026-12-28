// ビューの保存形式、元になるものとの関係、検査、DDL。
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { ModelFileError, parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model, View } from "../../src/core/model.ts";
import { orderViews, usersOf, viewSources } from "../../src/core/views.ts";
import { forBigQuery } from "../bigquery-samples.ts";
import { forMariadb } from "../mariadb-samples.ts";
import { forMysql } from "../mysql-samples.ts";
import { forSqlite } from "../sqlite-samples.ts";
import { checkDesign, say } from "../texts.ts";
import {
  bigqueryViews,
  mysqlViews,
  postgresqlViews,
  REJECTED_VIEWS,
  shopTables,
  sqliteViews,
} from "../view-samples.ts";

const MODELS: [string, () => Model][] = [
  ["postgresql", () => postgresqlViews()],
  ["postgresql", () => postgresqlViews("Sales 部")],
  ["mysql", () => mysqlViews(forMysql)],
  ["mysql", () => mysqlViews(forMysql, "Sales 部")],
  ["mariadb", () => mysqlViews(forMariadb)],
  ["sqlite", sqliteViews],
  ["bigquery", bigqueryViews],
];
const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");
const messages = (model: Model) => checkDesign(model).map((i) => i.message);
const issuesOf = (change: (m: ReturnType<typeof JSON.parse>) => void, model = postgresqlViews()): string => {
  const raw = JSON.parse(serializeModel(model));
  change(raw);
  try {
    parseModel(JSON.stringify(raw));
  } catch (e) {
    if (e instanceof ModelFileError) return [e.message, ...e.issues.map((i) => say(i.message))].join("\n");
    throw e;
  }
  return "";
};
const view = (sql: string, more: Partial<View> = {}): View => ({
  name: "v",
  sql: [sql],
  columns: [],
  ...more,
});
const pg = (...views: View[]): Model => ({ ...shopTables(), views });

test.each(MODELS)("DDL と保存するファイル: %s", async (database, make) => {
  const model = make();
  const name = `${database}/views${model.schema === "Sales 部" ? "-schema" : ""}`;
  expect(errors(model)).toEqual([]);
  await expect(generateDdl(model)).toMatchFileSnapshot(`../frozen/${name}.sql`);
  const text = serializeModel(model);
  await expect(text).toMatchFileSnapshot(`../frozen/${name}.kasasagi.json`);
  expect(serializeModel(parseModel(text))).toBe(text);
  expect(JSON.parse(text).formatVersion).toBe(3);
});

describe("保存形式", () => {
  test("SELECT 文を 1 行変えると、変わる行は 1 行だけ", () => {
    const model = postgresqlViews();
    const before = serializeModel(model).split("\n");
    const target = model.views.find((v) => v.name === "z_middle") as View;
    target.sql = target.sql.map((line, i) => (i === 1 ? "from customer as c" : line));
    const after = serializeModel(model).split("\n");
    expect(after).toHaveLength(before.length);
    expect(after.filter((line, i) => line !== before[i])).toHaveLength(1);
  });
  test("ビューがなくなると、版は元に戻る", () => {
    const text = serializeModel({ ...postgresqlViews(), views: [] });
    expect(JSON.parse(text)).toMatchObject({ formatVersion: 1 });
    expect(text).not.toContain('"views": ');
    expect(serializeModel({ ...mysqlViews(forMysql), views: [] })).toContain('"formatVersion": 2');
  });
  test("ビューも配置できる", () => {
    const layout = { z_middle: { x: 10, y: 20 } };
    expect(parseModel(serializeModel({ ...postgresqlViews(), layout })).layout).toEqual(layout);
  });
  type Change = Parameters<typeof issuesOf>[0];
  const find = (m: { views: View[] }, name: string) => m.views.find((v) => v.name === name) as View;
  test.each<[string, Change, RegExp]>([
    ["版が古い", (m) => (m.formatVersion = 1), /ビューのあるファイルでは、formatVersion に 3/],
    ["ビューがないのに版 3", (m) => (m.views = []), /formatVersion に 1/],
    ["テーブルと同じ名前", (m) => (m.views[0].name = "orders"), /「orders」と同じ名前/],
    ["行の中の改行", (m) => (m.views[0].sql = ["select 1\nfrom x"]), /1 行ずつ/],
    ["カラムの重複", (m) => find(m, "z_middle").columns.push({ name: "id" }), /「id」が重複/],
    ["実体化ビューの権限", (m) => (find(m, "sales_summary").security = "invoker"), /普通のビューだけ/],
    ["普通のビューのインデックス", (m) => (find(m, "z_middle").indexes = []), /マテリアライズドビューだけ/],
    [
      "インデックスのカラムがない",
      (m) => find(m, "sales_summary").indexes?.[0]?.columns.push({ name: "x" }),
      /カラム「x」がありません/,
    ],
    ["知らない項目", (m) => (m.views[0].query = "select 1"), /query/],
  ])("%s", (_title, change, expected) => expect(issuesOf(change)).toMatch(expected));

  test("DB にない指定は書けない", () => {
    const add = (field: object) => (m: { views: object[] }) => Object.assign(m.views[0] as object, field);
    expect(issuesOf(add({ security: "invoker" }), sqliteViews())).toMatch(/security/);
    expect(issuesOf(add({ checkOption: "local" }), bigqueryViews())).toMatch(/checkOption/);
    expect(issuesOf(add({ materialized: true }), mysqlViews(forMysql))).toMatch(/materialized/);
    expect(issuesOf(add({ materialized: true, noData: true }), bigqueryViews())).toMatch(/noData/);
    expect(issuesOf(add({ materialized: true, clusterBy: ["id"] }))).toMatch(/clusterBy/);
  });
});

describe("元になるテーブルとビュー", () => {
  test("直接読むものと、間接に使うビューが分かる", () => {
    const model = postgresqlViews();
    expect(viewSources(model).get("a_top")).toEqual(["z_middle"]);
    expect(usersOf(model, "customer")).toEqual([
      { name: "base_view", direct: true },
      { name: "z_middle", direct: true },
      { name: "a_top", direct: false },
      { name: "empty_summary", direct: false },
      { name: "reads_empty", direct: false },
    ]);
  });
  test("元になるものが先に来る順に並べる", () => {
    const model = postgresqlViews();
    const names = orderViews(model).ordered.map((v) => v.name);
    for (const [name, sources] of viewSources(model)) {
      for (const s of sources)
        if (names.includes(s)) expect(names.indexOf(s)).toBeLessThan(names.indexOf(name));
    }
    expect(names).toHaveLength(model.views.length);
  });
  test("循環しているビューだけを示す", () => {
    const [, views] = REJECTED_VIEWS.at(-1) as [string, View[]];
    const { cyclic, ordered } = orderViews(pg(...views));
    expect([...cyclic].sort()).toEqual(["v", "w"]);
    expect(ordered).toHaveLength(3);
  });
  test("大文字と小文字、スキーマの扱いは、DB に合わせる", () => {
    const found = (model: Model, sql: string) => viewSources({ ...model, views: [view(sql)] }).get("v");
    const sql = 'select 1 from CUSTOMER, "ORDERS", public.items, other.product, pg_class';
    expect(found(shopTables(), sql)).toEqual(["customer", "items"]);
    // データベース名を決めていなければ、どれのことか分からないので、名前だけで探す
    const mysql = forMysql(shopTables());
    expect(found(mysql, "select 1 from CUSTOMER, a.product")).toEqual(["customer", "product"]);
    expect(found({ ...mysql, schema: "shop" }, "select 1 from shop.customer, a.product")).toEqual([
      "customer",
    ]);
    expect(found(forSqlite(shopTables()), 'select 1 from "ORDERS", main.items, temp.product')).toEqual([
      "orders",
      "items",
    ]);
    const big = { ...forBigQuery(shopTables()), schema: "shop" };
    expect(found(big, "select 1 from shop.customer, `p.shop.orders`, shop.ITEMS, x.product")).toEqual([
      "customer",
      "orders",
    ]);
  });
});

describe("検査", () => {
  test.each<[string, View[], RegExp]>([
    ["SELECT 文がない", [view("")], /^v: SELECT 文がありません/],
    ["モデルにないテーブル", [view("select 1 as a from nothing")], /nothing が、モデルにありません/],
    [
      "元のテーブルにないカラム",
      [view("select o.old_name from orders o")],
      /o\.old_name のカラムが、orders に/,
    ],
    ["*", [view("select * from orders")], /SELECT \* を使って/],
    [
      "カラムが少ない",
      [view("select id, amount from orders", { columns: [{ name: "a" }] })],
      /カラムは 1 個ですが/,
    ],
    ["循環", [view("select 1 from w"), { ...view("select 1 from v"), name: "w" }], /循環しています\(v → w\)/],
  ])("%s", (_title, views, expected) => expect(messages(pg(...views)).join("\n")).toMatch(expected));

  test("問題のないビューには、何も出さない", () => {
    for (const [, make] of MODELS) {
      const own = checkDesign(make()).filter((i) => make().views.some((v) => v.name === i.table));
      expect(own).toEqual([]);
    }
    const sql =
      "select o.id, o.ctid, x.n, now() as at from orders o join (select 1 as n) x on true, information_schema.tables t";
    expect(messages(pg(view(sql))).filter((m) => m.startsWith("v:"))).toEqual([]);
  });

  test("書けない SELECT 文は、DDL に出さない", () => {
    const ddl = generateDdl(pg(view("select 1; drop table orders")));
    expect(ddl).toContain("-- The statement for view v is not included");
    expect(ddl).not.toContain("drop table");
    expect(ddl).toContain(
      "Fix the SELECT statement (Semicolons (;) aren't allowed. Only one SELECT statement is allowed)",
    );
  });

  test("SQLite の DDL が通り、カラムとコメントが残る。エラーにした設計は断られる", () => {
    const model = sqliteViews();
    const db = new DatabaseSync(":memory:");
    db.exec(generateDdl(model));
    for (const v of model.views) {
      const columns = db
        .prepare(`select * from "${v.name}"`)
        .columns()
        .map((c) => c.name);
      if (v.columns.length > 0) expect(columns).toEqual(v.columns.map((c) => c.name));
    }
    const { sql } = db.prepare("select sql from sqlite_schema where name = 'z_middle'").get() as {
      sql: string;
    };
    expect(sql).toContain("-- 2 行目 */ ; -- 続き");
    expect(sql).toContain("    -- 論理名なし\n    -- 2 行目\n");

    const passed = REJECTED_VIEWS.filter(([title, views]) => {
      const broken = forSqlite(pg(...views));
      // 同じ名前のカラムは、SQLite では番号が付く
      if (title === "同じ名前のカラム") return errors(broken).length > 0;
      expect(errors(broken).length, title).toBeGreaterThan(0);
      const db = new DatabaseSync(":memory:");
      try {
        db.exec(generateDdl(broken));
        // SQLite は、読むときに初めて誤りに気づく
        for (const v of views) db.prepare(`select * from ${v.name}`).get();
        return true;
      } catch {
        return false;
      }
    });
    expect(passed.map(([title]) => title)).toEqual([]);
  });
});

describe("BigQuery の決まり", () => {
  const check = (sql: string, more: Partial<View> = { materialized: true }) => {
    const base = bigqueryViews();
    return checkDesign({ ...base, views: [...base.views, view(sql, more)] })
      .filter((i) => i.table === "v")
      .map((i) => `${i.severity} ${i.message}`)
      .join("\n");
  };
  test.each<[string, string, Partial<View> | undefined, RegExp]>([
    ["データセットがない", "select id from orders", {}, /error .*orders に、データセットを/],
    [
      "ほかのマテリアライズドビュー",
      "select total from shop.daily_sales",
      undefined,
      /error .*daily_sales を読めません/,
    ],
    ["普通のビュー", "select id from shop.top_customers", undefined, /warning .*プレビュー/],
    [
      "INFORMATION_SCHEMA",
      "select 1 as a from shop.INFORMATION_SCHEMA.TABLES",
      undefined,
      /error .*INFORMATION_SCHEMA/,
    ],
    ["ワイルドカード", "select id from `shop.log_*`", undefined, /error .*ワイルドカード/],
    ["変数", "select @@project_id as p from shop.orders", undefined, /error .*@@/],
    [
      "HAVING",
      "select status from shop.orders group by status having count(*) > 1",
      undefined,
      /error .*HAVING/,
    ],
    ["ORDER BY と LIMIT", "select id from shop.orders order by id limit 1", undefined, /ORDER BY.*\n.*LIMIT/],
    ["ウィンドウ関数", "select rank() over (order by id) as r from shop.orders", undefined, /ウィンドウ関数/],
    [
      "FULL JOIN",
      "select o.id from shop.orders o full outer join shop.items i on i.id = o.id",
      undefined,
      /FULL JOIN/,
    ],
    [
      "LEFT JOIN",
      "select o.id from shop.orders o left join shop.items i on i.id = o.id",
      undefined,
      /warning .*LEFT/,
    ],
    [
      "自分との JOIN",
      "select o.id from shop.orders o join shop.orders p on p.id = o.id",
      undefined,
      /同じテーブル/,
    ],
    [
      "CURRENT_DATE",
      "select id from shop.orders where date(ordered_at) < current_date",
      undefined,
      /CURRENT_DATE/,
    ],
    [
      "許す古さがない",
      "select id from shop.orders",
      { materialized: true, nonIncremental: true },
      /許す古さも/,
    ],
    [
      "許す古さの範囲",
      "select id from shop.orders",
      { materialized: true, stalenessMinutes: 10 },
      /30 分から 3 日/,
    ],
    [
      "元が分かれていない",
      "select id from shop.items",
      { materialized: true, partitionBy: "DATE(id)", columns: [{ name: "id" }] },
      /元のテーブルがパーティション/,
    ],
  ])("%s", (_title, sql, more, expected) => expect(check(sql, more)).toMatch(expected));

  test("差分で更新できない SELECT 文を許せば、書ける", () => {
    const sql = "select id, rank() over (order by id) as r from shop.orders order by id limit 1";
    expect(check(sql, { materialized: true, nonIncremental: true, stalenessMinutes: 60 })).toBe("");
    expect(check("select array_agg(id order by id limit 3) as ids from shop.orders")).toBe("");
  });
});
