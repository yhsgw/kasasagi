// ビューの編集: 追加、SELECT 文、カラムの読み取り、改名と削除の知らせ、種類ごとの指定。
import type { Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { autoLayout } from "../../src/core/layout.ts";
import { type Database, emptyModel, type Model } from "../../src/core/model.ts";
import { expect, test } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const notice = (page: Page) => page.locator(".notice");
const id = { name: "id", type: "bigint", notNull: true };

function sales(database: Database = "postgresql"): Model {
  const model: Model = {
    ...emptyModel("販売", database),
    tables: [
      {
        name: "customers",
        columns: [
          { ...id, logicalName: "顧客ID" },
          { name: "name", logicalName: "氏名", type: "varchar(50)" },
          { name: "status", type: "varchar(10)" },
        ],
        primaryKey: { columns: ["id"] },
      },
      {
        name: "orders",
        columns: [id, { name: "customer_id", type: "bigint" }],
        primaryKey: { columns: ["id"] },
      },
    ],
    views: [
      {
        name: "active_customers",
        sql: ["SELECT c.id, c.name", "FROM customers c", "WHERE c.status = 'active'"],
        columns: [{ name: "id" }, { name: "name", logicalName: "お名前" }],
      },
    ],
  };
  return { ...model, layout: autoLayout(model) };
}
const open = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("button", { name, exact: true }).click();

test("キーボードだけで、ビューを追加し、SELECT 文を書いて、カラムを読み取る", async ({ workspace, page }) => {
  await workspace.open(serializeModel({ ...sales(), views: [], layout: {} }));
  await expect(page.locator(".react-flow")).toBeFocused();
  await page.keyboard.press("v");
  await expect(field(page, "ビューの物理名")).toBeFocused();
  await page.keyboard.type("names");
  await page.keyboard.press("Enter");
  await expect(field(page, "SELECT 文")).toBeFocused();
  await page.keyboard.type("SELECT c.id, upper(c.name)");
  await page.keyboard.press("Enter");
  await page.keyboard.type("  FROM customers c;");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator('.view-link[data-source="customers"][data-view="names"]')).toHaveCount(1);

  await button(page, "SELECT 文から読み取る").focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "SELECT 文から読み取ったカラム" });
  await expect(dialog.getByRole("row")).toHaveCount(3);
  await expect(dialog.getByLabel("1 番目のカラムの物理名")).toHaveValue("id");
  const second = dialog.getByLabel("2 番目のカラムの物理名");
  await second.fill("upper_name");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(field(page, "id の論理名")).toHaveValue("顧客ID");
  await expect(field(page, "upper_name の物理名")).toHaveValue("upper_name");

  await page.keyboard.press("Control+s");
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  expect(parseModel(await workspace.read()).views).toEqual([
    {
      name: "names",
      sql: ["SELECT c.id, upper(c.name)", "  FROM customers c"],
      columns: [{ name: "id", logicalName: "顧客ID", type: "bigint" }, { name: "upper_name" }],
    },
  ]);
});

test("名前の分からないカラムは、入れる前に尋ねる", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales("mysql")));
  await open(page, "active_customers");
  await field(page, "SELECT 文").fill("SELECT id, 1 + 1, id FROM customers");
  await button(page, "SELECT 文から読み取る").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("2 番目のカラムの物理名")).toBeFocused();
  await expect(dialog).toContainText("なくなるカラム: name");
  await expect(dialog.getByRole("alert")).toContainText("名前の分からないカラムが 1 個あります");
  await page.keyboard.type("two");
  await expect(dialog.getByRole("alert")).toContainText("カラム「id」が重複しています");
  await expect(button(page, "この内容にする")).toBeDisabled();
  await dialog.getByLabel("3 番目のカラムの物理名").fill("again");
  await button(page, "この内容にする").click();
  await expect(field(page, "again の物理名")).toBeVisible();
  // やめたときは、何も変わらない
  await button(page, "SELECT 文から読み取る").click();
  await page.keyboard.press("Escape");
  await expect(field(page, "two の物理名")).toBeVisible();
});

test("誤りはそばに示し、直すと消える。打ちかけの文も保存できる", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales()));
  await open(page, "active_customers");
  const issues = page.getByRole("list", { name: "このビューの指摘" });
  await expect(issues).toHaveCount(0);
  await field(page, "SELECT 文").fill("SELECT c.nam FROM customers c");
  await field(page, "SELECT 文").press("Control+Enter");
  await expect(issues).toContainText("c.nam のカラムが、customers にありません");
  await field(page, "SELECT 文").fill("SELECT 'x");
  await page.keyboard.press("Control+s");
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  await expect(issues).toContainText("引用符が閉じていません");
  expect(parseModel(await workspace.read()).views[0]?.sql).toEqual(["SELECT 'x"]);
});

test("改名しても SELECT 文は変えずに知らせ、1 回で元に戻せる", async ({ workspace, page }) => {
  const text = serializeModel(sales());
  await workspace.open(text);
  await open(page, "customers");
  await field(page, "テーブルの物理名").fill("clients");
  await page.keyboard.press("Enter");
  await expect(notice(page)).toContainText("customers を clients に変えました");
  await expect(notice(page)).toContainText("1 件あります(書き換えていません): active_customers");
  await expect(page.locator(".view-link")).toHaveCount(0);
  await notice(page).getByRole("button", { name: "元に戻す" }).click();
  await expect(page.locator(".view-link")).toHaveCount(1);
  await expect(page.getByTestId("status")).toHaveText("保存済み");

  await field(page, "status の物理名").fill("state");
  await page.keyboard.press("Enter");
  await expect(notice(page)).toContainText("「status」と書いているビューが 1 件");
  await button(page, "元に戻す").first().click();

  await workspace.table("customers").click({ position: { x: 40, y: 10 } });
  await page.keyboard.press("Delete");
  await expect(notice(page)).toContainText("customers を削除しました");
  await expect(notice(page)).toContainText("「customers」と書いているビューが 1 件");
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("status")).toHaveText("保存済み");
});

test("ビューの改名では、位置と編集欄を保つ。Delete で消せる", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales()));
  await workspace.table("active_customers").click({ position: { x: 40, y: 10 } });
  const before = await workspace.table("active_customers").boundingBox();
  await field(page, "ビューの物理名").fill("current_customers");
  await page.keyboard.press("Enter");
  await expect(field(page, "SELECT 文")).toBeFocused();
  await expect(workspace.table("current_customers")).toBeVisible();
  expect((await workspace.table("current_customers").boundingBox())?.x).toBe(before?.x);
  await field(page, "ビューの物理名").fill("orders");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("テーブル「orders」は、すでにあります");
  await page.keyboard.press("Escape");
  await workspace.table("current_customers").click({ position: { x: 40, y: 10 } });
  await page.keyboard.press("Delete");
  await expect(workspace.table("current_customers")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(workspace.table("current_customers")).toBeVisible();
});

test("元になるものと、使っているビューへ移れる", async ({ workspace, page }) => {
  const model = sales();
  model.views.push({ name: "totals", sql: ["SELECT count(*) AS n FROM active_customers"], columns: [] });
  await workspace.open(serializeModel(model));
  await open(page, "customers");
  await page.getByRole("tab", { name: "使っているビュー" }).click();
  await expect(page.getByRole("tabpanel").getByRole("listitem")).toHaveText([
    "active_customers",
    "totals(ほかのビューを通して使っています)",
  ]);
  await button(page, "active_customers へ移る").click();
  await expect(field(page, "ビューの物理名")).toHaveValue("active_customers");
  await button(page, "totals へ移る").click();
  await expect(field(page, "ビューの物理名")).toHaveValue("totals");
  await button(page, "active_customers へ移る").click();
  await button(page, "customers へ移る").click();
  await expect(field(page, "テーブルの物理名")).toHaveValue("customers");
});

test("カラムの表でも、行を移りながら続けて入力できる", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales()));
  await open(page, "active_customers");
  await field(page, "新しいカラムの物理名").click();
  await page.keyboard.type("note");
  await page.keyboard.press("Enter");
  await expect(field(page, "新しいカラムの物理名")).toBeFocused();
  await page.keyboard.type("memo");
  await page.keyboard.press("Enter");
  await expect(field(page, "memo の物理名")).toBeVisible();
  await button(page, "memo の行を上へ").click();
  await button(page, "id の行を削除").click();
  const names = page.locator('.columns-side [data-cell="name"]');
  await expect(names).toHaveCount(4);
  expect(await names.evaluateAll((e) => e.map((x) => (x as HTMLInputElement).value))).toEqual([
    "name",
    "memo",
    "note",
    "",
  ]);
  await field(page, "name の型").fill("nosuch;");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
});

test("PostgreSQL では、マテリアライズドビューとインデックスを作れる", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales()));
  await open(page, "active_customers");
  await field(page, "ビューの権限").selectOption("invoker");
  await field(page, "更新の検査").selectOption("local");
  await field(page, "ビューの種類").selectOption("materialized");
  await expect(field(page, "ビューの権限")).toHaveCount(0);
  await expect(notice(page)).toContainText("使う人の権限で読む指定、更新の検査の指定も消えました");
  await expect(workspace.table("active_customers")).toContainText("マテリアライズドビュー");
  await page.getByLabel("中身を入れずに作る").check();
  await page.getByRole("tab", { name: "インデックス" }).click();
  await button(page, "インデックスを追加").click();
  await page.getByLabel("active_customers_id_idx をユニークにする").check();
  await button(page, "DDL を作る").click();
  const ddl = field(page, "DDL");
  await expect(ddl).toHaveValue(/CREATE MATERIALIZED VIEW active_customers/);
  await expect(ddl).toHaveValue(/WITH NO DATA/);
  await expect(ddl).toHaveValue(/CREATE UNIQUE INDEX active_customers_id_idx/);
  await expect(page.getByRole("dialog")).toContainText("SELECT 文の中身は、ほとんど確かめていません");
  await page.keyboard.press("Escape");

  await field(page, "ビューの種類").selectOption("plain");
  await expect(notice(page)).toContainText("インデックス 1 個も消えました");
  await notice(page).getByRole("button", { name: "元に戻す" }).click();
  await expect(field(page, "ビューの種類")).toHaveValue("materialized");
});

test("BigQuery では、データの更新の指定を書ける", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales("bigquery")));
  await open(page, "active_customers");
  await expect(field(page, "ビューの権限")).toHaveCount(0);
  await field(page, "ビューの種類").selectOption("materialized");
  await page.getByRole("tab", { name: "データの更新" }).click();
  await field(page, "更新の間隔(分)").fill("60");
  await page.keyboard.press("Enter");
  await field(page, "許す古さ(分)").fill("abc");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("1 以上の整数");
  await page.keyboard.press("Escape");
  await page.getByLabel("元のテーブルが変わったら").uncheck();
  await workspace.save();
  expect(parseModel(await workspace.read()).views[0]).toMatchObject({
    materialized: true,
    autoRefresh: false,
    refreshMinutes: 60,
  });
});

test("使えない指定の欄は出さない", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales("sqlite")));
  await open(page, "active_customers");
  for (const label of ["ビューの種類", "ビューの権限", "更新の検査"]) {
    await expect(field(page, label)).toHaveCount(0);
  }
});
