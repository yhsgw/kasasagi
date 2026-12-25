// 名前で探して移る。見ていたテーブルを行き来する。
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { serializeModel } from "../../src/core/file.ts";
import { autoLayout } from "../../src/core/layout.ts";
import { generateModel } from "../generate.ts";
import { expect, test } from "./fixture.ts";

const library = await readFile("examples/library.kasasagi.json", "utf8");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const box = (page: Page) => page.getByRole("combobox", { name: "テーブルとカラムを探す" });
const current = (page: Page) => page.getByRole("dialog").getByRole("option", { selected: true });

test("77 テーブルから、キーだけで探して編集欄まで開く", async ({ workspace, page }) => {
  const model = generateModel(77);
  model.layout = autoLayout(model);
  await workspace.open(serializeModel(model));
  await expect(page.locator(".react-flow")).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(box(page)).toBeFocused();
  await page.keyboard.type("table_00066");
  await expect(current(page)).toContainText("table_00066");
  await page.keyboard.press("Enter");
  const node = workspace.table("table_00066");
  await expect(node).toBeFocused();
  await expect(node).toBeInViewport({ ratio: 0.5 });
  const zoom = await page
    .locator(".react-flow__viewport")
    .evaluate((e) => new DOMMatrixReadOnly(getComputedStyle(e).transform).a);
  expect(zoom).toBeGreaterThanOrEqual(0.6);
  await expect(page.locator("section.editor")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(field(page, "テーブルの物理名")).toHaveValue("table_00066");
  await expect(field(page, "テーブルの物理名")).toBeFocused();
});

test("カラムを選ぶと、その行を強調し、Enter でその行の入力に移る", async ({ workspace, page }) => {
  await workspace.open(library);
  await expect(page.locator(".react-flow")).toBeFocused();
  await button(page, "探す").click();
  await page.keyboard.type("isbn");
  await expect(current(page)).toContainText("isbn");
  await page.keyboard.press("Enter");
  const row = workspace.table("books").locator(".table-row.marked");
  await expect(row).toHaveText(/ISBN/);
  await page.keyboard.press("Enter");
  await expect(field(page, "isbn の物理名")).toBeFocused();
});

test("候補を ↑↓ で選び、Esc で閉じる。見つからなければ、その名前で追加できる", async ({
  workspace,
  page,
}) => {
  await workspace.open(library);
  await expect(page.locator(".react-flow")).toBeFocused();
  await page.keyboard.press("Control+k");
  await page.keyboard.type("book");
  await expect(current(page)).toContainText("books");
  await page.keyboard.press("ArrowDown");
  await expect(current(page)).toContainText("book_authors");
  await page.keyboard.press("ArrowUp");
  await expect(current(page)).toContainText("books");
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  await expect(page.locator(".react-flow")).toBeFocused();

  await page.keyboard.press("Control+k");
  await page.keyboard.type("branches");
  await expect(page.getByText("見つかりません")).toBeVisible();
  await expect(current(page)).toHaveText("「branches」という名前でテーブルを追加");
  await page.keyboard.press("Enter");
  await expect(field(page, "テーブルの物理名")).toHaveValue("branches");
  await expect(field(page, "テーブルの物理名")).toBeFocused();
  await button(page, "元に戻す").click();
  await expect(workspace.table("branches")).toHaveCount(0);
  await expect(page.getByTestId("status")).toHaveText("保存済み");
});

test("リレーションの相手へ 1 クリックで移り、戻る / 進むで行き来する", async ({ workspace, page }) => {
  await workspace.open(library);
  await workspace.table("books").click({ position: { x: 40, y: 10 } });
  await page.getByRole("tab", { name: "リレーション" }).click();
  await button(page, "copies へ移る").click();
  await expect(workspace.table("copies")).toBeFocused();
  await expect(field(page, "テーブルの物理名")).toHaveValue("copies");
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(field(page, "テーブルの物理名")).toHaveValue("books");
  await expect(workspace.table("books")).toBeFocused();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(field(page, "テーブルの物理名")).toHaveValue("copies");

  // 文字の欄では、移らない。ブラウザの「戻る」も起こさない
  await field(page, "テーブルの論理名").focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await page.waitForTimeout(200);
  await expect(field(page, "テーブルの物理名")).toHaveValue("copies");
  await button(page, "前に見たテーブルへ戻る").click();
  await expect(field(page, "テーブルの物理名")).toHaveValue("books");
  await expect(button(page, "前に見たテーブルへ戻る")).toBeDisabled();

  await page.getByRole("tab", { name: "リレーション" }).click();
  await page
    .getByRole("listitem")
    .filter({ hasText: "copies" })
    .getByRole("button", { name: "この行を編集" })
    .click();
  await expect(page.getByRole("region", { name: "リレーションの編集" })).toBeVisible();
});

test("左の一覧の絞り込みでも、↑↓ と Enter を使える", async ({ workspace, page }) => {
  await workspace.open(library);
  const query = field(page, "テーブルを探す");
  await query.fill("book");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(query).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field(page, "テーブルの物理名")).toHaveValue("books");
});

test("? で、キーの一覧を出す", async ({ workspace, page }) => {
  await workspace.open(library);
  await expect(page.locator(".react-flow")).toBeFocused();
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "キーの一覧" });
  await expect(dialog).toContainText("Ctrl+K");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await button(page, "キーの一覧").click();
  await expect(dialog).toBeVisible();
});
