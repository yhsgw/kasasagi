import { writeFile } from "node:fs/promises";
import { exampleText, expect, test } from "./fixture.ts";

test("例を開いて動かし、保存すると layout だけが変わる", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await expect(workspace.table("customers")).toContainText("顧客ID");
  await expect(workspace.table("orders")).toContainText("金額");
  await expect(page.locator('[data-relation="orders_customer_id_fkey"]')).toHaveCount(1);
  await expect(page.getByTestId("status")).toHaveText("保存済み");

  await workspace.drag("orders", 90, 60);
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");
  await workspace.save();

  const before = exampleText.split("\n");
  const after = (await workspace.read()).split("\n");
  expect(after).toHaveLength(before.length);
  const changed = after.filter((line, i) => line !== before[i]);
  expect(changed).toHaveLength(1);
  expect(changed[0]).toMatch(/^ {4}"orders": \{ "x": \d+, "y": \d+ \}$/);
});

test("動かす前に戻すと、未保存ではなくなる", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await workspace.drag("orders", 50, 50);
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  await page.getByRole("button", { name: "やり直す" }).click();
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");
});

test("論理名、物理名、両方の表示を切り替える", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  const table = workspace.table("customers");
  await expect(table).toContainText("メールアドレス");
  await page.getByLabel("名前の表示").selectOption("physical");
  await expect(table).toContainText("email");
  await expect(table).not.toContainText("メールアドレス");
  await page.getByLabel("名前の表示").selectOption("both");
  await expect(table).toContainText("メールアドレス / email");
});

test("他で変更されたファイルは、確認なしに上書きしない", async ({ workspace, page }) => {
  // 図の配置だけの編集は、ほかの変更と一緒に残るので、内容を変える
  const edit = async (name: string) => {
    await page.getByLabel("テーブルの論理名", { exact: true }).fill(name);
    await page.keyboard.press("Enter");
  };
  await workspace.open(exampleText);
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await edit("受注");
  await writeFile(workspace.path, exampleText.replace("注文日時", "受注日時"));
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("dialog")).toContainText("他で変更されています");
  expect(await workspace.read()).toContain("受注日時");
  await page.getByRole("button", { name: "読み込み直す" }).click();
  await expect(workspace.table("orders")).toContainText("受注日時");
  await expect(page.getByTestId("status")).toHaveText("保存済み");

  await edit("発注");
  await writeFile(workspace.path, exampleText.replace("注文日時", "発注日時"));
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "上書きする" }).click();
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  expect(await workspace.read()).toContain("受注日時");
});

test("壊れたファイルは、場所を示し、直せば開ける", async ({ workspace, page }) => {
  await workspace.open(exampleText.replace('"table": "customers"', '"table": "customer"'));
  await expect(page.getByRole("alert")).toContainText("テーブル「customer」がありません");
  await writeFile(workspace.path, exampleText);
  await page.getByRole("button", { name: "もう一度開く" }).click();
  await expect(workspace.table("customers")).toBeVisible();
});

test("配置のないファイルも、重ならずに表示する", async ({ workspace }) => {
  const { layout: _, ...model } = JSON.parse(exampleText);
  await workspace.open(JSON.stringify(model));
  const [a, b] = [
    await workspace.table("customers").boundingBox(),
    await workspace.table("orders").boundingBox(),
  ];
  if (!a || !b) throw new Error("表示されていない");
  expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y).toBe(true);
});
