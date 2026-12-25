// ビューの 3 つの使い方を、本物の DB で通して確かめる。
// 今あるビューを読む。新しく設計する。取り込んで直し、別の DB に作り直す。
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { withDatabase as withMysql } from "../db/mysql/server.ts";
import { MARIADB_TARGET, MYSQL_TARGET } from "../db/mysql/target.ts";
import { HOSTS, withDatabase as withPostgresql } from "../db/server.ts";
import { expect, test, type Workspace } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });

/** どの DB でも動く、注文を集計する DB。ビューが別のビューを読む */
const SETUP = [
  "CREATE TABLE customers (id integer PRIMARY KEY, name varchar(50) NOT NULL, status varchar(10))",
  "CREATE TABLE orders (id integer PRIMARY KEY, customer_id integer REFERENCES customers (id), amount integer)",
  "CREATE VIEW active_customers AS SELECT c.id, c.name FROM customers c WHERE c.status = 'active'",
  `CREATE VIEW customer_sales AS
   SELECT a.id AS customer_id, sum(o.amount) AS total
   FROM active_customers a JOIN orders o ON o.customer_id = a.id GROUP BY a.id`,
];
const ROWS = [
  "INSERT INTO customers VALUES (1, 'A', 'active'), (2, 'B', 'left'), (3, 'C', 'trial')",
  "INSERT INTO orders VALUES (1, 1, 100), (2, 1, 50), (3, 2, 70), (4, 3, 30)",
];
const TOTALS = "SELECT customer_id, total FROM customer_sales ORDER BY customer_id";
const numbers = (rows: { customer_id: unknown; total: unknown }[]) =>
  rows.map((r) => [Number(r.customer_id), Number(r.total)]);

/** 取り込んだ図で、有効な顧客に試用中の人も含めるように直し、DDL を返す */
async function reviseImported(workspace: Workspace, page: Page): Promise<string> {
  await expect(page.getByText(/テーブル 2 件、.*ビュー 2 件を取り込みました。/)).toBeVisible();
  await button(page, "閉じる").click();
  const link = (source: string, view: string) =>
    page.locator(`.view-link[data-source="${source}"][data-view="${view}"]`);
  await expect(link("customers", "active_customers")).toHaveCount(1);
  await expect(link("active_customers", "customer_sales")).toHaveCount(1);
  await expect(link("orders", "customer_sales")).toHaveCount(1);
  await expect(page.locator(".view-link")).toHaveCount(3);

  await workspace.table("active_customers").click({ position: { x: 40, y: 10 } });
  const sql = field(page, "SELECT 文");
  await expect(sql).toHaveValue(/^select/i);
  const text = await sql.inputValue();
  await sql.fill(text.replace(/where[\s\S]*$/i, "WHERE status IN ('active', 'trial')"));
  await sql.press("Control+Enter");
  await expect(page.getByRole("list", { name: "このビューの指摘" })).toHaveCount(0);
  await workspace.save();
  await button(page, "DDL を作る").click();
  await expect(page.getByText("設計の誤りは見つかりませんでした。")).toBeVisible();
  return field(page, "DDL").inputValue();
}

async function connect(page: Page, host: string, database: string, user: string): Promise<void> {
  await button(page, "DB から取り込む").click();
  await page.getByLabel("ホスト").fill(host);
  await page.getByLabel("データベース").fill(database);
  await page.getByLabel("ユーザー").fill(user);
  await button(page, "取り込む").click();
}

test("PostgreSQL から取り込んだビューを直し、空の DB に作り直す", async ({ workspace, page }) => {
  const host = HOSTS[0] as string;
  await withPostgresql(host, async (db, database) => {
    for (const sql of SETUP) await db.query(sql);
    await workspace.open();
    await connect(page, host, database, "postgres");
    const ddl = await reviseImported(workspace, page);
    await withPostgresql(host, async (other) => {
      await other.query(ddl);
      for (const sql of ROWS) await other.query(sql);
      expect(numbers((await other.query(TOTALS)).rows)).toEqual([
        [1, 150],
        [3, 30],
      ]);
    });
  });
});

for (const { source, hosts } of [MYSQL_TARGET, MARIADB_TARGET]) {
  test(`${source.product.label} から取り込んだビューを直し、空の DB に作り直す`, async ({
    workspace,
    page,
  }) => {
    const host = hosts[0] as string;
    await withMysql(host, async (db, database) => {
      for (const sql of SETUP) await db.query(sql);
      await workspace.open(undefined, {}, ["--database", source.product.database]);
      await connect(page, host, database, "root");
      const ddl = await reviseImported(workspace, page);
      expect(ddl).not.toContain(database);
      await withMysql(host, async (other) => {
        await other.query(ddl);
        for (const sql of ROWS) await other.query(sql);
        const [rows] = await other.query(TOTALS);
        expect(numbers(rows as Parameters<typeof numbers>[0])).toEqual([
          [1, 150],
          [3, 30],
        ]);
      });
    });
  });
}

test("SQLite のファイルから取り込んだビューを直し、空の DB に作り直す", async ({ workspace, page }) => {
  await workspace.open(undefined, {}, ["--database", "sqlite"]);
  const path = join(dirname(workspace.path), "app.db");
  const db = new DatabaseSync(path);
  db.exec(SETUP.join(";\n"));
  db.close();
  await button(page, "DB から取り込む").click();
  await page.getByLabel("読むファイル").setInputFiles(path);
  await button(page, "取り込む").click();
  const ddl = await reviseImported(workspace, page);
  rmSync(path);
  const other = new DatabaseSync(":memory:");
  other.exec(ddl);
  other.exec(ROWS.join(";\n"));
  expect(numbers(other.prepare(TOTALS).all() as Parameters<typeof numbers>[0])).toEqual([
    [1, 150],
    [3, 30],
  ]);
  other.close();
});

test("取り込んだビューをたどって、影響するところを調べる", async ({ workspace, page }) => {
  const host = HOSTS[0] as string;
  await withPostgresql(host, async (db, database) => {
    for (const sql of SETUP) await db.query(sql);
    await db.query("CREATE MATERIALIZED VIEW totals AS SELECT sum(total) AS total FROM customer_sales");
    await db.query("CREATE UNIQUE INDEX totals_key ON totals (total)");
    await workspace.open();
    await connect(page, host, database, "postgres");
    await expect(page.getByText(/ビュー 3 件を取り込みました。/)).toBeVisible();
    await expect(page.getByRole("dialog")).toContainText("DB が書き直したものです");
    await button(page, "閉じる").click();
    await expect(workspace.table("totals")).toContainText("マテリアライズドビュー");

    await workspace.table("customers").click({ position: { x: 40, y: 10 } });
    await page.getByRole("tab", { name: "使っているビュー" }).click();
    await expect(page.getByRole("tabpanel").getByRole("listitem")).toHaveText([
      "active_customers",
      "customer_sales(ほかのビューを通して使っています)",
      "totals(ほかのビューを通して使っています)",
    ]);
    await button(page, "totals へ移る").click();
    await page.getByRole("tab", { name: "インデックス" }).click();
    await expect(field(page, "インデックス totals_key の名前")).toHaveValue("totals_key");
  });
});

test("新しく設計したビューの DDL は、作る順番に並び、そのまま流せる", async ({ workspace, page }) => {
  await workspace.open();
  await button(page, "テーブルを追加").click();
  await field(page, "テーブルの物理名").fill("orders");
  await page.keyboard.press("Enter");
  await expect(field(page, "新しいカラムの物理名")).toBeFocused();
  await page.keyboard.type("amount");
  await page.keyboard.press("Tab");
  await page.keyboard.type("金額");
  await page.keyboard.press("Tab");
  await page.keyboard.type("integer");
  await page.keyboard.press("Enter");

  // 名前の順では、読むほうが先に来る
  for (const [name, sql] of [
    ["a_report", "SELECT total * 2 AS doubled FROM z_totals"],
    ["z_totals", "SELECT id, amount, amount * 3 AS total FROM orders"],
  ] as const) {
    await button(page, "ビューを追加").click();
    await expect(field(page, "ビューの物理名")).toBeFocused();
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await expect(field(page, "SELECT 文")).toBeFocused();
    await page.keyboard.type(sql);
    await page.keyboard.press("Control+Enter");
    await button(page, "SELECT 文から読み取る").click();
    await button(page, "この内容にする").click();
  }
  await expect(field(page, "amount の論理名")).toHaveValue("金額");
  await field(page, "total の論理名").fill("合計");
  await page.keyboard.press("Enter");
  await expect(page.locator(".view-link")).toHaveCount(2);
  await workspace.save();
  await button(page, "DDL を作る").click();
  const ddl = await field(page, "DDL").inputValue();
  await withPostgresql(HOSTS[0] as string, async (db) => {
    await db.query(ddl);
    await db.query("INSERT INTO orders (amount) VALUES (5)");
    expect((await db.query("SELECT doubled FROM a_report")).rows).toEqual([{ doubled: 30 }]);
    const { rows } = await db.query("SELECT col_description('z_totals'::regclass, 3) AS text");
    expect(rows).toEqual([{ text: "合計" }]);
  });
});
