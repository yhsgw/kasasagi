import type { Page } from "@playwright/test";
import { serializeModel } from "../../src/core/file.ts";
import { builtinNamesModel } from "../samples.ts";
import { exampleText, expect, test } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });

async function fill(page: Page, name: string, value: string) {
  await field(page, name).fill(value);
  await field(page, name).press("Enter");
}

interface ColumnInput {
  name: string;
  logical: string;
  type?: string;
  domain?: string;
  default?: string;
}

async function addColumn(page: Page, c: ColumnInput) {
  await button(page, "カラムを追加").click();
  // 追加した行の物理名に、そのまま入力できる
  await expect(field(page, "column_1 の物理名")).toBeFocused();
  await page.keyboard.type(c.name);
  await page.keyboard.press("Tab");
  await page.keyboard.type(c.logical);
  await page.keyboard.press("Tab");
  if (c.domain) await field(page, `${c.name} の型ドメイン`).selectOption(c.domain);
  if (c.type) await fill(page, `${c.name} の型`, c.type);
  if (c.default) await fill(page, `${c.name} のデフォルト`, c.default);
  await field(page, `${c.name} の必須`).check();
}

test("空の状態から、例と同じモデルを画面だけで作る", async ({ workspace, page }) => {
  await workspace.open();
  await expect(page.getByText("左上の「テーブルを追加」から始めてください。")).toBeVisible();

  await button(page, "モデルの設定").click();
  await field(page, "新しい型ドメインの名前").fill("金額");
  await field(page, "新しい型ドメインの型").fill("numeric(12,0)");
  await button(page, "型ドメインを追加").click();
  await expect(field(page, "型ドメイン 金額 の型")).toHaveValue("numeric(12,0)");
  await button(page, "閉じる").click();

  await button(page, "テーブルを追加").click();
  await fill(page, "テーブルの物理名", "customers");
  await fill(page, "テーブルの論理名", "顧客");
  await fill(page, "id の論理名", "顧客ID");
  await addColumn(page, { name: "email", logical: "メールアドレス", type: "text" });
  await page.getByRole("tab", { name: "ユニーク制約・インデックス" }).click();
  await button(page, "ユニーク制約を追加").click();
  await field(page, "customers_id_key の 1 番目のカラム").selectOption("email");
  await fill(page, "ユニーク制約 customers_id_key の名前", "customers_email_key");

  await button(page, "テーブルを追加").click();
  await fill(page, "テーブルの物理名", "orders");
  await fill(page, "テーブルの論理名", "注文");
  await page.getByRole("tab", { name: "カラム", exact: true }).click();
  await fill(page, "id の論理名", "注文ID");
  await workspace.drag("orders", 360, 0);

  // 親の丸を、子のテーブルへドラッグする
  const from = await workspace.table("customers").locator(".link-handle").boundingBox();
  const to = await workspace.table("orders").boundingBox();
  if (!from || !to) throw new Error("テーブルが見えない");
  await page.mouse.move(from.x + 5, from.y + 5);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + 20, { steps: 8 });
  await page.mouse.up();
  await expect(field(page, "id に対応する新しいカラムの名前")).toHaveValue("customer_id");
  await button(page, "作成").click();
  await field(page, "親を削除したとき").selectOption("restrict");

  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await addColumn(page, { name: "total", logical: "合計金額", domain: "金額", default: "0" });
  await addColumn(page, { name: "ordered_at", logical: "注文日時", type: "timestamptz", default: "now()" });
  await page.getByRole("tab", { name: "ユニーク制約・インデックス" }).click();
  await button(page, "インデックスを追加").click();
  await field(page, "orders_id_idx の 1 番目のカラム").selectOption("customer_id");
  await field(page, "orders_id_idx にカラムを足す").selectOption("ordered_at");
  await field(page, "orders_id_idx の 2 番目の順序").selectOption("desc");
  await fill(page, "インデックス orders_id_idx の名前", "orders_customer_id_idx");

  await workspace.save();
  // 配置は置いた場所によるので、それ以外が 1 文字も違わないことを確かめる
  const beforeLayout = (text: string) => text.slice(0, text.indexOf('  "layout"'));
  expect(beforeLayout(await workspace.read())).toBe(beforeLayout(exampleText));
});

test("改名は図とリレーションに及び、元に戻せる", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await page.getByLabel("名前の表示").selectOption("physical");
  await workspace.table("customers").click({ position: { x: 40, y: 10 } });
  await fill(page, "テーブルの物理名", "clients");
  await fill(page, "id の物理名", "client_no");
  await expect(workspace.table("clients")).toContainText("client_no");
  await workspace.save();
  expect(await workspace.read()).toContain('"parent": { "table": "clients", "columns": ["client_no"] }');

  await button(page, "元に戻す").click();
  await button(page, "元に戻す").click();
  await expect(workspace.table("customers")).toBeVisible();
  await workspace.save();
  expect(await workspace.read()).toBe(exampleText);
});

test("使えない値は理由を示して断り、元の値に戻す", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await workspace.table("customers").click({ position: { x: 40, y: 10 } });
  await fill(page, "テーブルの物理名", "orders");
  await expect(page.getByRole("alert")).toContainText("テーブル「orders」は、すでにあります");
  await expect(field(page, "テーブルの物理名")).toHaveValue("customers");
  await fill(page, "email の型", "text; drop table x");
  await expect(page.getByRole("alert")).toContainText("型に使えない文字");
  await expect(field(page, "email の型")).toHaveValue("text");
  await expect(page.getByTestId("status")).toHaveText("保存済み");
});

test("入力の途中で保存しても、入力した内容が入る", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await workspace.table("customers").click({ position: { x: 40, y: 10 } });
  await field(page, "テーブルのコメント").fill("1行目\n2行目");
  await page.keyboard.press("Control+s");
  await expect(page.getByText("保存しました")).toBeVisible();
  expect(await workspace.read()).toContain('"comment": "1行目\\n2行目"');
});

test("Esc で入力を取り消す", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await workspace.table("customers").click({ position: { x: 40, y: 10 } });
  await field(page, "テーブルの論理名").fill("別の名前");
  await page.keyboard.press("Escape");
  await expect(field(page, "テーブルの論理名")).toHaveValue("顧客");
  await expect(page.getByTestId("status")).toHaveText("保存済み");
});

test("Delete キーで選んだものを消す。入力欄の中では消さない", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await field(page, "テーブルの論理名").focus();
  await page.keyboard.press("Delete");
  await expect(workspace.table("orders")).toHaveCount(1);

  await page.getByRole("tab", { name: "リレーション" }).click();
  await page.getByRole("button", { name: "customers(id) → orders(customer_id)" }).click();
  await expect(field(page, "制約の名前")).toHaveValue("orders_customer_id_fkey");
  await field(page, "子の件数").selectOption("1..n");
  await page
    .locator(".react-flow__pane")
    .focus()
    .catch(() => undefined);
  await button(page, "リレーションを削除").click();
  await expect(page.locator("[data-relation]")).toHaveCount(0);

  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await page.keyboard.press("Delete");
  await expect(workspace.table("orders")).toHaveCount(0);
  await workspace.save();
  const saved = JSON.parse(await workspace.read());
  expect(saved.relations).toBeUndefined();
  expect(Object.keys(saved.layout)).toEqual(["customers"]);
});

test("一覧から探して選ぶと、画面の外のテーブルが見える位置に来る", async ({ workspace, page }) => {
  const model = JSON.parse(exampleText);
  model.layout.orders = { x: 9000, y: 9000 };
  await workspace.open(JSON.stringify(model));
  await field(page, "テーブルを探す").fill("ord");
  const list = page.getByRole("navigation", { name: "テーブル一覧" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await list.getByRole("button", { name: "注文 orders" }).click();
  await expect(workspace.table("orders")).toBeInViewport();
  await expect(field(page, "テーブルの物理名")).toHaveValue("orders");
});

test("自己参照のリレーションを作る", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await workspace.table("customers").click({ position: { x: 40, y: 10 } });
  await button(page, "リレーションを追加").click();
  await field(page, "id に対応する新しいカラムの名前").fill("introducer_id");
  await button(page, "作成").click();
  await expect(page.locator('[data-relation="customers_introducer_id_fkey"]')).toHaveCount(1);
  await workspace.save();
  expect(await workspace.read()).toContain('"child": { "table": "customers", "columns": ["introducer_id"] }');
});

test("JavaScript の組み込みと同じ名前でも、表示、移動、リレーションの追加ができる", async ({
  workspace,
  page,
}) => {
  await workspace.open(serializeModel(builtinNamesModel()));
  await expect(workspace.table("toString")).toContainText("valueOf");
  await workspace.table("constructor").click({ position: { x: 40, y: 10 } });
  await workspace.drag("constructor", 30, 20);
  await button(page, "リレーションを追加").click();
  await expect(field(page, "valueOf に対応する新しいカラムの名前")).toHaveValue("valueOf_2");
  await button(page, "作成").click();
  await expect(page.locator("[data-relation]")).toHaveCount(2);
  await workspace.save();
  expect(await workspace.read()).toContain('"name": "constructor_valueOf_2_fkey"');
});
