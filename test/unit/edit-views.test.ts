// ビューの編集: 追加、改名、削除、SELECT 文からのカラムの読み取り、影響の知らせ。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import * as changes from "../../src/core/changes.ts";

import * as edit from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { type Database, emptyModel, type Model, type View } from "../../src/core/model.ts";
import { planColumns } from "../../src/core/view-columns.ts";
import { checkDesign, say } from "../texts.ts";

const describeImpact = (before: Model, after: Model) => say(changes.describeImpact(before, after));
const describeChange = (from: Model, to: Model) => {
  const change = changes.describeChange(from, to);
  return { ...change, text: say(change.text) };
};

const id = { name: "id", type: "bigint", notNull: true };

function sales(database: Database = "postgresql"): Model {
  return {
    ...emptyModel("販売", database),
    tables: [
      {
        name: "customers",
        columns: [
          { ...id, logicalName: "顧客ID" },
          { name: "name", logicalName: "氏名", type: "text", comment: "戸籍の名前" },
          { name: "status", type: "text" },
        ],
        primaryKey: { columns: ["id"] },
      },
      {
        name: "orders",
        columns: [id, { name: "customer_id", type: "bigint" }, { name: "amount", type: "numeric" }],
        primaryKey: { columns: ["id"] },
      },
    ],
    views: [
      {
        name: "active_customers",
        sql: ["SELECT c.id, c.name", "FROM customers c", "WHERE c.status = 'active'"],
        columns: [{ name: "id" }, { name: "name" }],
      },
      {
        name: "customer_sales",
        sql: [
          "SELECT a.id, sum(o.amount) AS total",
          "FROM active_customers a JOIN orders o ON o.customer_id = a.id",
          "GROUP BY a.id",
        ],
        columns: [{ name: "id" }, { name: "total" }],
      },
    ],
    layout: { customers: { x: 0, y: 0 }, active_customers: { x: 400, y: 0 } },
  };
}
const view = (m: Model, name: string) => m.views.find((v) => v.name === name) as View;
/** 図に出す順に、名前と型と論理名 */
const plan = (m: Model, name: string, sql?: string) => {
  const next = sql === undefined ? m : edit.updateView(m, name, { sql: sql.split("\n") });
  const found = planColumns(next, view(next, name));
  if ("problem" in found) return say(found.problem);
  return found.columns.map(({ column: c }) => [c.name, c.type, c.logicalName]);
};

// ---- 追加、改名、削除 ----

test("ビューを足して消すと、元のファイルに戻る", () => {
  const before: Model = { ...sales(), views: [], layout: {} };
  const { model, name } = edit.addView(before, { x: 10.4, y: 20 });
  expect(name).toBe("view_1");
  expect(model.layout[name]).toEqual({ x: 10, y: 20 });
  expect(parseModel(serializeModel(model)).views).toHaveLength(1);
  expect(edit.addView(model, { x: 0, y: 0 }).name).toBe("view_1_2");
  expect(serializeModel(edit.deleteView(model, name))).toBe(serializeModel(before));
});

test("テーブルとビューは、同じ名前にできない", () => {
  const m = sales();
  expect(() => edit.renameTable(m, "orders", "active_customers")).toThrow("すでにあります");
  expect(() => edit.renameView(m, "active_customers", "orders")).toThrow("すでにあります");
  expect(() => edit.renameView(m, "active_customers", "customer_sales")).toThrow("すでにあります");
  expect(() => edit.renameView(m, "active_customers", "")).toThrow("名前を入力してください");
  const taken = { ...m, views: [{ name: "table_1", sql: [], columns: [] }] };
  expect(edit.addTable(taken, { x: 0, y: 0 }).name).toBe("table_1_2");
});

test("改名しても SELECT 文は変えず、位置だけを付け替える", () => {
  const m = sales();
  const renamed = edit.renameView(m, "active_customers", "current_customers");
  expect(renamed.layout).toEqual({ customers: { x: 0, y: 0 }, current_customers: { x: 400, y: 0 } });
  expect(view(renamed, "customer_sales")).toBe(view(m, "customer_sales"));
  expect(view(renamed, "current_customers").sql).toBe(view(m, "active_customers").sql);
  const table = edit.renameTable(m, "customers", "clients");
  expect(table.views).toBe(m.views);
  expect(edit.deleteTable(m, "customers").views).toBe(m.views);
  expect(edit.renameColumn(m, "customers", "name", "full_name").views).toBe(m.views);
});

// ---- 影響の知らせ ----

test("改名と削除で、SELECT 文に古い名前が残るビューを知らせる", () => {
  const m = sales();
  expect(describeImpact(m, edit.renameTable(m, "customers", "clients"))).toBe(
    "customers を clients に変えました。SELECT 文に「customers」と書いているビューが 1 件あります(書き換えていません): active_customers",
  );
  expect(describeImpact(m, edit.renameView(m, "active_customers", "x"))).toContain(
    "「active_customers」と書いているビューが 1 件あります(書き換えていません): customer_sales",
  );
  expect(describeImpact(m, edit.deleteTable(m, "orders"))).toBe(
    "SELECT 文に「orders」と書いているビューが 1 件あります(書き換えていません): customer_sales",
  );
  expect(describeImpact(m, edit.renameColumn(m, "customers", "status", "state"))).toBe(
    "customers.status を state に変えました。SELECT 文に「status」と書いているビューが 1 件あります(書き換えていません): active_customers",
  );
  expect(describeImpact(m, edit.deleteColumn(m, "orders", "amount"))).toContain("「amount」");
});

test("関係のない編集や、別のテーブルのカラムだと分かるときは、知らせない", () => {
  const m = sales();
  // customer_sales の id は、a.id だけ。orders の id ではない
  expect(describeImpact(m, edit.renameColumn(m, "orders", "id", "order_id"))).toBeUndefined();
  expect(describeImpact(m, edit.updateTable(m, "customers", { comment: "x" }))).toBeUndefined();
  expect(describeImpact(m, edit.addColumn(m, "customers"))).toBeUndefined();
  expect(describeImpact(m, edit.moveColumn(m, "customers", "status", -1))).toBeUndefined();
  expect(describeImpact(m, edit.deleteView(m, "customer_sales"))).toBeUndefined();
  // 使っているビューも一緒に消したとき
  const both = edit.deleteView(edit.deleteView(m, "customer_sales"), "active_customers");
  expect(describeImpact(m, both)).toBeUndefined();
  // 取り込みで、全部が入れ替わったとき
  expect(describeImpact(m, { ...sales(), tables: [] })).toBeUndefined();
});

test("別名を付けずに書いたカラムと、多いときの省略", () => {
  const m = sales();
  const views = Array.from({ length: 8 }, (_, i) => ({
    name: `v${i}`,
    sql: ["SELECT name FROM customers"],
    columns: [],
  }));
  const text = describeImpact({ ...m, views }, edit.renameColumn({ ...m, views }, "customers", "name", "n"));
  expect(text).toContain("8 件あります(書き換えていません): v0、v1、v2、v3、v4、ほか 3 件");
});

test("元に戻したときの言葉に、ビューも入る", () => {
  const m = sales();
  const text = (next: Model) => describeChange(next, m).text;
  expect(text(edit.renameView(m, "active_customers", "x"))).toBe("active_customers");
  expect(text(edit.addView(m, { x: 0, y: 0 }).model)).toBe("view_1 の追加");
  expect(text(edit.deleteView(m, "active_customers"))).toBe("active_customers の削除");
  expect(describeChange(edit.updateView(m, "active_customers", { sql: ["SELECT 1"] }), m)).toEqual({
    tables: ["active_customers"],
    relations: [],
    text: "active_customers",
  });
});

// ---- SELECT 文 ----

test("貼り付けた文の、最後の ; と、行の終わりの違いをそろえる", () => {
  const m = edit.setViewSql(sales(), "active_customers", "SELECT 1 AS x\r\n  FROM customers;\r\n\r\n");
  expect(view(m, "active_customers").sql).toEqual(["SELECT 1 AS x", "  FROM customers"]);
  const kept = edit.setViewSql(m, "active_customers", "SELECT ';' AS x -- 最後の印;");
  expect(view(kept, "active_customers").sql).toEqual(["SELECT ';' AS x -- 最後の印;"]);
  const two = edit.setViewSql(m, "active_customers", "SELECT 1; SELECT 2;");
  expect(checkDesign(two).some((i) => i.message.includes("; は書けません"))).toBe(true);
  expect(view(edit.setViewSql(m, "active_customers", "  \n"), "active_customers").sql).toEqual([]);
  // 同じ文なら、変えたことにしない
  expect(edit.setViewSql(m, "active_customers", "SELECT 1 AS x\n  FROM customers\n")).toBe(m);
});

// ---- カラムの読み取り ----

test("元のテーブルのカラムをそのまま出すものは、型と論理名を入れる", () => {
  expect(plan(sales(), "active_customers")).toEqual([
    ["id", "bigint", "顧客ID"],
    ["name", "text", "氏名"],
  ]);
  expect(
    plan(sales(), "active_customers", "SELECT c.name AS title, count(*) n, 1 + 1 FROM customers c"),
  ).toEqual([
    ["title", "text", "氏名"],
    ["n", undefined, undefined],
    // 名前が確かでなければ、入力を求める
    ["", undefined, undefined],
  ]);
  // ビューを通しても、そのビューに書いてある内容を使う
  const m = edit.updateViewColumn(sales(), "active_customers", "id", { type: "bigint", logicalName: "番号" });
  expect(plan(m, "customer_sales")).toEqual([
    ["id", "bigint", "番号"],
    ["total", undefined, undefined],
  ]);
});

test("例のファイルのビューは、正しい設計で、SELECT 文から読み取れるカラムと一致する", () => {
  const text = readFileSync(new URL("../../examples/library-views.kasasagi.json", import.meta.url), "utf8");
  const m = parseModel(text);
  expect(checkDesign(m)).toEqual([]);
  for (const v of m.views) {
    const found = planColumns(m, v);
    if ("problem" in found) throw new Error(say(found.problem));
    expect(found.removed).toEqual([]);
    expect(found.columns.map((c) => c.column)).toEqual(v.columns);
  }
});

test("型ドメインを使うカラムは、元の型にする", () => {
  const m = sales();
  const customers = m.tables.map((t) =>
    t.name === "customers"
      ? {
          ...t,
          columns: t.columns.map(({ type, ...c }) =>
            c.name === "name" ? { ...c, domain: "名称" } : { ...c, type },
          ),
        }
      : t,
  );
  const model: Model = { ...m, domains: [{ name: "名称", type: "varchar(80)" }], tables: customers };
  expect(plan(model, "active_customers", "SELECT name FROM customers")).toEqual([
    ["name", "varchar(80)", "氏名"],
  ]);
});

test("利用者が書いた論理名とコメントを残す", () => {
  let m = edit.updateViewColumn(sales(), "active_customers", "name", {
    logicalName: "お名前",
    comment: "画面用",
  });
  m = edit.updateView(m, "active_customers", { sql: ["SELECT name, status, id FROM customers"] });
  const found = planColumns(m, view(m, "active_customers"));
  if ("problem" in found) throw new Error(say(found.problem));
  expect(found.columns.map((c) => c.column)).toEqual([
    { name: "name", logicalName: "お名前", type: "text", comment: "画面用" },
    { name: "status", type: "text" },
    { name: "id", logicalName: "顧客ID", type: "bigint" },
  ]);
  expect(found.columns.map((c) => c.known)).toEqual([true, false, true]);
  expect(found.removed).toEqual([]);
  const fewer = edit.updateView(m, "active_customers", { sql: ["SELECT id FROM customers"] });
  expect(planColumns(fewer, view(fewer, "active_customers"))).toMatchObject({ removed: ["name"] });
});

test("* は、元が分かるときだけ広げる", () => {
  const m = sales();
  expect(plan(m, "active_customers", "SELECT * FROM customers")).toHaveLength(3);
  expect(plan(m, "active_customers", "SELECT o.*, c.name FROM customers c JOIN orders o ON true")).toEqual([
    ["id", "bigint", undefined],
    ["customer_id", "bigint", undefined],
    ["amount", "numeric", undefined],
    ["name", "text", "氏名"],
  ]);
  const unknown = "SELECT * の中身が分からないので、読み取れません。カラムを直接書いてください";
  expect(plan(m, "active_customers", "SELECT * FROM elsewhere")).toBe(unknown);
  expect(plan(m, "active_customers", "SELECT * FROM (SELECT 1) x")).toBe(unknown);
  // USING と NATURAL JOIN は、同じ名前のカラムを 1 つにまとめる
  expect(plan(m, "active_customers", "SELECT * FROM customers JOIN orders USING (id)")).toBe(unknown);
  expect(plan(m, "active_customers", "SELECT * FROM customers NATURAL JOIN orders")).toBe(unknown);
});

test("名前の分からないカラムは空にし、読めない文では理由を返す", () => {
  const m = sales("mysql");
  expect(plan(m, "active_customers", "SELECT id, amount * 2 FROM orders")).toEqual([
    ["id", "bigint", undefined],
    ["", undefined, undefined],
  ]);
  expect(plan(m, "active_customers", "")).toBe("SELECT 文がありません");
  expect(plan(m, "active_customers", "SELECT 'x FROM orders")).toBe("引用符が閉じていません");
  expect(plan(m, "active_customers", "TABLE orders")).toBe(
    "カラムの並びを読み取れません。カラムを直接書いてください",
  );
});

test("カラム名の大文字と小文字は、元のテーブルにそろえる", () => {
  const m = sales("mysql");
  expect(plan(m, "active_customers", "SELECT ID, Name AS Name2 FROM customers")).toEqual([
    ["id", "bigint", "顧客ID"],
    ["Name2", "text", "氏名"],
  ]);
});

test("どのテーブルのものか分からないカラムには、型を入れない", () => {
  const m = sales();
  // id は両方にあるので、別名がなければ決められない。amount は orders だけにある
  expect(plan(m, "active_customers", "SELECT id, amount FROM customers, orders")).toEqual([
    ["id", undefined, undefined],
    ["amount", "numeric", undefined],
  ]);
});

test("読み取った内容を入れる。空の名前と重複は断る", () => {
  const m = sales();
  const next = edit.setViewColumns(m, "active_customers", [{ name: "id", type: "bigint" }]);
  expect(view(next, "active_customers").columns).toEqual([{ name: "id", type: "bigint" }]);
  expect(() => edit.setViewColumns(m, "active_customers", [{ name: "" }])).toThrow("名前を入力してください");
  expect(() => edit.setViewColumns(m, "active_customers", [{ name: "a" }, { name: "a" }])).toThrow(
    "すでにあります",
  );
});

// ---- カラムと、マテリアライズドビューの指定 ----

test("カラムを直接編集できる", () => {
  let m = edit.addViewColumn(sales(), "active_customers");
  expect(view(m, "active_customers").columns.at(-1)).toEqual({ name: "column_1" });
  m = edit.renameViewColumn(m, "active_customers", "column_1", "note");
  m = edit.moveViewColumn(m, "active_customers", "note", -2);
  expect(view(m, "active_customers").columns.map((c) => c.name)).toEqual(["note", "id", "name"]);
  m = edit.deleteViewColumn(m, "active_customers", "id");
  expect(view(m, "active_customers").columns.map((c) => c.name)).toEqual(["note", "name"]);
  expect(() => edit.renameViewColumn(m, "active_customers", "note", "name")).toThrow("すでにあります");
  expect(() => edit.updateViewColumn(m, "active_customers", "note", { type: "x;" })).toThrow();
});

test("カラムの改名と削除で、マテリアライズドビューのインデックスも直す", () => {
  let m = edit.setMaterialized(sales(), "active_customers", true);
  m = edit.putIndex(m, "active_customers", 0, { name: "a_key", unique: true, columns: [{ name: "id" }] });
  expect(() => edit.putIndex(m, "customers", 0, { name: "a_key", columns: [{ name: "id" }] })).toThrow(
    "すでにあります",
  );
  expect(() => edit.putIndex(m, "active_customers", 1, { name: "b", columns: [{ name: "status" }] })).toThrow(
    "カラム「status」がありません",
  );
  const renamed = edit.renameViewColumn(m, "active_customers", "id", "customer_id");
  expect(view(renamed, "active_customers").indexes?.[0]?.columns).toEqual([{ name: "customer_id" }]);
  expect(
    view(edit.deleteViewColumn(m, "active_customers", "id"), "active_customers").indexes,
  ).toBeUndefined();
  // 読み取りで消えたカラムを使うインデックスも、同じ扱いにする
  const read = edit.setViewColumns(m, "active_customers", [{ name: "name" }]);
  expect(view(read, "active_customers").indexes).toBeUndefined();
  expect(parseModel(serializeModel(renamed)).views).toEqual(parseModel(serializeModel(renamed)).views);
});

test("BigQuery のマテリアライズドビューでは、パーティションとクラスタリングも直す", () => {
  let m = edit.setMaterialized(sales("bigquery"), "active_customers", true);
  m = edit.updateStorage(m, "active_customers", { partitionBy: "DATE(id)", clusterBy: ["name", "id"] });
  m = edit.updateView(m, "active_customers", { refreshMinutes: 60 });
  const renamed = view(edit.renameViewColumn(m, "active_customers", "id", "day"), "active_customers");
  expect([renamed.partitionBy, renamed.clusterBy]).toEqual(["DATE(day)", ["name", "day"]]);
  const removed = view(edit.deleteViewColumn(m, "active_customers", "id"), "active_customers");
  expect([removed.partitionBy, removed.clusterBy]).toEqual([undefined, ["name"]]);
});

test("種類を変えると、使えない指定を外す", () => {
  let m = edit.updateView(sales(), "active_customers", { security: "invoker", checkOption: "local" });
  m = edit.setMaterialized(m, "active_customers", true);
  expect(parseModel(serializeModel(m)).views[0]).toEqual({
    ...view(sales(), "active_customers"),
    materialized: true,
  });
  m = edit.updateView(m, "active_customers", { noData: true });
  m = edit.putIndex(m, "active_customers", 0, { name: "a_key", columns: [{ name: "id" }] });
  const plain = edit.setMaterialized(m, "active_customers", false);
  expect(parseModel(serializeModel(plain)).views[0]).toEqual(view(sales(), "active_customers"));
  expect(edit.setMaterialized(plain, "active_customers", false)).toBe(plain);
  expect(() => edit.setMaterialized(sales("mysql"), "active_customers", true)).toThrow("使えません");
});

test("ビューだけがあるときも、DB の種類は変えられない", () => {
  const { model } = edit.addView(emptyModel("x"), { x: 0, y: 0 });
  expect(() => edit.chooseDatabase(model, "sqlite")).toThrow("ときだけ変えられます");
});
