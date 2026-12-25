// 図の上のビュー: 見分け方、線、表示の切り替え、検索、画像。
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { serializeModel } from "../../src/core/file.ts";
import { autoLayout } from "../../src/core/layout.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { expect, test } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const id = { name: "id", type: "bigint", notNull: true };
const link = (page: Page, source: string, view: string) =>
  page.locator(`.view-link[data-source="${source}"][data-view="${view}"]`);

function sales(): Model {
  const model: Model = {
    ...emptyModel("販売"),
    tables: [
      { name: "customers", columns: [id, { name: "name", type: "text" }], primaryKey: { columns: ["id"] } },
      {
        name: "orders",
        columns: [id, { name: "customer_id", type: "bigint" }],
        primaryKey: { columns: ["id"] },
      },
    ],
    views: [
      {
        name: "active_customers",
        logicalName: "有効な顧客",
        sql: ["SELECT id, name FROM customers"],
        columns: [
          { name: "id", type: "bigint" },
          { name: "name", logicalName: "氏名" },
        ],
      },
      {
        name: "sales_totals",
        materialized: true,
        sql: ["SELECT c.id FROM active_customers c JOIN orders o ON o.customer_id = c.id"],
        columns: [{ name: "id" }],
      },
    ],
  };
  return { ...model, layout: autoLayout(model) };
}

test("ビューを文字と線で見分けられ、選ぶと、つながるものを強調する", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales()));
  const [view, materialized] = [workspace.table("active_customers"), workspace.table("sales_totals")];
  await expect(view.locator(".table-title small")).toHaveText("ビュー");
  await expect(view).toContainText("氏名");
  await expect(materialized.locator(".table-title small")).toHaveText("マテリアライズドビュー");
  await expect(page.locator(".view-link")).toHaveCount(3);
  await expect(workspace.table("customers").locator("small")).toHaveCount(0);

  await view.click({ position: { x: 40, y: 10 } });
  await expect(page.locator(".react-flow__edge.related .view-link")).toHaveCount(2);
  await expect(page.locator(".react-flow__node.related")).toHaveCount(2);
  await expect(workspace.table("orders")).not.toHaveClass(/related/);

  // 線は選べない。リレーションも引けない
  await expect(link(page, "customers", "active_customers")).toHaveCSS("pointer-events", "none");
  await expect(view.locator(".link-handle")).toHaveCount(0);
});

test("ビューも動かせて、位置を保存する", async ({ workspace, page }) => {
  const model = sales();
  await workspace.open(serializeModel(model));
  await workspace.drag("active_customers", 60, 80);
  await workspace.save();
  const saved = JSON.parse(await workspace.read()) as Model;
  expect(saved.layout.active_customers).not.toEqual(model.layout.active_customers);
  expect(saved.layout.customers).toEqual(model.layout.customers);
  expect(saved.views).toEqual(JSON.parse(serializeModel(model)).views);
  await page.keyboard.press("Control+z");
  await expect(page.getByRole("status").filter({ hasText: "元に戻しました" })).toContainText("有効な顧客");
});

test("ビューを隠せる。隠しているビューを探して選ぶと、また出る", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales()));
  await workspace.table("sales_totals").click({ position: { x: 40, y: 10 } });
  await page.getByLabel("ビューを出す").uncheck();
  await expect(workspace.table("active_customers")).toHaveCount(0);
  await expect(page.locator(".view-link")).toHaveCount(0);
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
  await expect(page.locator(".focused")).toHaveCount(0);
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  await page.reload();
  await expect(workspace.table("customers")).toBeVisible();
  await expect(workspace.table("active_customers")).toHaveCount(0);

  await page.keyboard.press("Control+k");
  await page.keyboard.type("氏名");
  const hit = page.getByRole("dialog").getByRole("option", { selected: true });
  await expect(hit).toContainText("active_customers.name");
  await expect(hit).toContainText("ビューのカラム");
  await page.keyboard.press("Enter");
  await expect(workspace.table("active_customers")).toBeFocused();
  await expect(workspace.table("active_customers").locator(".table-row.marked")).toHaveText(/氏名/);
  await expect(page.getByLabel("ビューを出す")).toBeChecked();
});

test("左の一覧では、種類ごとに分けて出す", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales()));
  await expect(page.getByRole("navigation").getByRole("listitem")).toHaveText([
    "customers",
    "orders",
    "ビュー",
    /有効な顧客/,
    "マテリアライズドビュー",
    "sales_totals",
  ]);
});

test("ビューのないモデルには、ビューの切り替えを出さない", async ({ workspace, page }) => {
  await workspace.open(serializeModel({ ...sales(), views: [], layout: {} }));
  await expect(workspace.table("customers")).toBeVisible();
  await expect(page.getByLabel("ビューを出す")).toHaveCount(0);
});

test("画像には、図に出しているビューだけを描く", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales()));
  const save = async () => {
    await button(page, "図を書き出す").click();
    const waiting = page.waitForEvent("download");
    await button(page, "ファイルに保存").click();
    const text = await readFile(await (await waiting).path(), "utf8");
    await page.keyboard.press("Escape");
    return text;
  };
  const all = await save();
  expect(all).toContain(">マテリアライズドビュー<");
  expect(all.match(/class="view-line"/g)).toHaveLength(3);
  await page.getByLabel("ビューを出す").uncheck();
  const tables = await save();
  expect(tables).toContain(">customers<");
  expect(tables).not.toContain("active_customers");
});

test("縮小したときも、名前と矢印を残す", async ({ workspace, page }) => {
  await workspace.open(serializeModel(sales()));
  await expect(workspace.table("sales_totals")).toBeVisible();
  await page.mouse.move(700, 600);
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 240);
  await expect(workspace.table("sales_totals").locator(".overview")).toHaveText("sales_totals");
  await expect(page.locator(".view-link .line").first()).not.toHaveAttribute("stroke-dasharray");
  await expect(page.locator(".view-link .end")).toHaveCount(3);
});
