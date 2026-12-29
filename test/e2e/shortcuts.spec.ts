// Ctrl と組み合わせるキー。macOS では Cmd で動くことを、macOS の CI で確かめる。
// ControlOrMeta は、macOS では Cmd、ほかでは Ctrl になる。
import type { Page } from "@playwright/test";
import { exampleText, expect, test } from "./fixture.ts";

const MAC = process.platform === "darwin";
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const press = (page: Page, key: string) => page.keyboard.press(`ControlOrMeta+${key}`);

test("保存、元に戻す、やり直し、続けて差し込むキーが使える", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  const name = field(page, "テーブルの論理名");
  await name.fill("受注");
  await page.keyboard.press("Enter");
  await press(page, "s");
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  expect(await workspace.read()).toContain('"受注"');

  await press(page, "z");
  await expect(name).toHaveValue("注文");
  await press(page, "Shift+z");
  await expect(name).toHaveValue("受注");
  await press(page, "z");
  await expect(name).toHaveValue("注文");
  await press(page, "y");
  await expect(name).toHaveValue("受注");

  await field(page, "customer_id の型").focus();
  await press(page, "Enter");
  await page.keyboard.type("shop_id");
  await page.keyboard.press("Enter");
  await expect(page.locator("tr[data-column]").nth(2)).toHaveAttribute("data-column", "shop_id");
});

test("押しながらクリックすると、選ぶテーブルを足す", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await workspace.table("customers").click({ position: { x: 40, y: 10 }, modifiers: ["ControlOrMeta"] });
  await expect(page.locator(".table-node.selected")).toHaveCount(2);
});

test("開くキーと探すキーが使え、画面に出ているキーの名前も合っている", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await expect(page.locator(".react-flow")).toBeFocused();
  await page.locator(".file-name").click();
  await expect(page.getByRole("menuitem", { name: /^開く/ })).toContainText(MAC ? "Cmd+O" : "Ctrl+O");
  await page.keyboard.press("Escape");
  await press(page, "o");
  await expect(page.getByRole("dialog", { name: "モデルを開く" })).toBeVisible();
  await page.keyboard.press("Escape");

  // macOS の Ctrl+K は、文字の欄で行末までを消すキーなので、探すキーにしない
  const search = page.getByRole("combobox", { name: "テーブルとカラムを探す" });
  await page.keyboard.press(MAC ? "Control+k" : "Meta+k");
  await expect(search).toHaveCount(0);
  await press(page, "k");
  await expect(search).toBeFocused();
});
