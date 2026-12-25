// マウスを使わずに、テーブルとカラムを続けて入力する。
import type { Page } from "@playwright/test";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const names = (page: Page) =>
  page.locator("tr[data-column]").evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.column));

async function openOrders(workspace: Workspace, page: Page): Promise<void> {
  await workspace.open(exampleText);
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await expect(field(page, "テーブルの物理名")).toHaveValue("orders");
}
const ORDERS = ["id", "customer_id", "total", "ordered_at"];

test("N から始めて、テーブルとカラムをマウスなしで作る", async ({ workspace, page }) => {
  await workspace.open();
  let keys = 0;
  const press = async (key: string) => {
    keys++;
    await page.keyboard.press(key);
  };
  await expect(page.locator(".react-flow")).toBeFocused();
  await press("n");
  await expect(field(page, "テーブルの物理名")).toBeFocused();
  await page.keyboard.type("venues");
  await press("Tab");
  await page.keyboard.insertText("会場");
  await press("Enter");

  const columns = [
    ["name", "会場名", "varchar(100)", true],
    ["address", "住所", "text", false],
    ["opened_on", "開設日", "date", true],
  ] as const;
  for (const [name, logical, type, required] of columns) {
    const before = keys;
    await expect(field(page, "新しいカラムの物理名")).toBeFocused();
    await page.keyboard.type(name);
    await press("Tab");
    await page.keyboard.insertText(logical);
    await press("Tab");
    await page.keyboard.type(type);
    await press("Tab");
    if (required) await press("Space");
    await press("Enter");
    expect(keys - before).toBeLessThanOrEqual(5);
  }
  // 空の行で Enter を押すと、何も作らずに図へ戻る
  await press("Enter");
  await expect(workspace.table("venues")).toBeFocused();
  await press("n");
  await expect(field(page, "テーブルの物理名")).toHaveValue("table_1");
  await expect(field(page, "テーブルの物理名")).toBeFocused();

  await workspace.save();
  const { tables } = JSON.parse(await workspace.read());
  expect(tables).toHaveLength(2);
  expect(tables[1]).toMatchObject({
    name: "venues",
    logicalName: "会場",
    columns: [
      { name: "id" },
      { name: "name", logicalName: "会場名", type: "varchar(100)", notNull: true },
      { name: "address", logicalName: "住所", type: "text" },
      { name: "opened_on", logicalName: "開設日", type: "date", notNull: true },
    ],
  });
  expect(tables[1].columns).toHaveLength(4);
  expect(tables[1].columns[2].notNull).toBeUndefined();
});

test("日本語の変換を確定する Enter では、次の行へ移らない", async ({ workspace, page }) => {
  await openOrders(workspace, page);
  const logical = field(page, "id の論理名");
  await logical.focus();
  await logical.fill("");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "ばんごう", selectionStart: 4, selectionEnd: 4 });
  await page.keyboard.press("Enter");
  await expect(logical).toBeFocused();
  await cdp.send("Input.insertText", { text: "番号" });
  await expect(logical).toHaveValue("番号");
  await page.keyboard.press("Enter");
  await expect(field(page, "customer_id の論理名")).toBeFocused();
});

test("Enter と矢印キーで、同じ列の上下の行へ移る", async ({ workspace, page }) => {
  await openOrders(workspace, page);
  await field(page, "id の論理名").focus();
  await page.keyboard.press("Enter");
  await expect(field(page, "customer_id の論理名")).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await expect(field(page, "id の論理名")).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("ArrowUp");
  await expect(field(page, "id の論理名")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(field(page, "total の論理名")).toBeFocused();
  // チェック欄からも移れる
  await field(page, "customer_id の必須").focus();
  await page.keyboard.press("Enter");
  await expect(field(page, "total の必須")).toBeFocused();
  // 最後のカラムからは、空の行の先頭へ移る
  await field(page, "ordered_at のデフォルト").focus();
  await page.keyboard.press("Enter");
  await expect(field(page, "新しいカラムの物理名")).toBeFocused();
  // コメントは複数行なので、改行になる
  await field(page, "id のコメント").focus();
  await page.keyboard.type("1");
  await page.keyboard.press("Enter");
  await page.keyboard.type("2");
  await expect(field(page, "id のコメント")).toHaveValue("1\n2");
});

test("使えない値で Enter を押しても、欄を離れない", async ({ workspace, page }) => {
  await openOrders(workspace, page);
  await button(page, "カラムを追加").click();
  await expect(field(page, "新しいカラムの物理名")).toBeFocused();
  await page.keyboard.type("total");
  await page.keyboard.press("Enter");
  const name = field(page, "新しいカラムの物理名");
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription("カラム「total」は、すでにあります");
  await page.keyboard.press("Escape");
  await expect(name).toHaveValue("");
  await expect(name).toBeFocused();
  expect(await names(page)).toEqual(ORDERS);
  await expect(page.getByTestId("status")).toHaveText("保存済み");
});

test("Ctrl+Enter で、今の行の下に続けて差し込む", async ({ workspace, page }) => {
  await openOrders(workspace, page);
  await field(page, "customer_id の型").focus();
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("shop_id");
  await page.keyboard.press("Enter");
  await page.keyboard.type("staff_id");
  await page.keyboard.press("Enter");
  // 空のまま Enter を押すと、差し込みを終えて上の行へ戻る
  await page.keyboard.press("Enter");
  await expect(field(page, "staff_id の物理名")).toBeFocused();
  await expect(field(page, "新しいカラムの物理名")).toHaveCount(1);
  expect(await names(page)).toEqual(["id", "customer_id", "shop_id", "staff_id", "total", "ordered_at"]);
  await page.keyboard.press("Control+z");
  expect(await names(page)).toEqual(["id", "customer_id", "shop_id", "total", "ordered_at"]);
});

test("空の行で名前を打って Ctrl+Enter を押すと、カラムにしてから、次の空の行へ移る", async ({
  workspace,
  page,
}) => {
  await openOrders(workspace, page);
  await field(page, "customer_id の物理名").focus();
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("shop_id");
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("staff_id");
  await page.keyboard.press("Tab");
  expect(await names(page)).toEqual(["id", "customer_id", "shop_id", "staff_id", "total", "ordered_at"]);
  await button(page, "カラムを追加").click();
  await page.keyboard.type("memo");
  await page.keyboard.press("Control+Enter");
  await expect(field(page, "新しいカラムの物理名").last()).toBeFocused();
  expect((await names(page)).at(-1)).toBe("memo");
});

test("Alt+↑↓ とドラッグで行を動かし、続けて動かした分を 1 回で戻す", async ({ workspace, page }) => {
  await openOrders(workspace, page);
  await field(page, "ordered_at の論理名").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["id", "ordered_at", "customer_id", "total"]);
  await expect(field(page, "ordered_at の論理名")).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect.poll(() => names(page)).toEqual(ORDERS);

  // 打ちかけの文字があるときと、複数行の欄では、文字の中の移動を妨げない
  await field(page, "total の論理名").focus();
  await page.keyboard.type("x");
  await page.keyboard.press("Alt+ArrowUp");
  expect(await names(page)).toEqual(ORDERS);
  await page.keyboard.press("Escape");
  await field(page, "total のコメント").focus();
  await page.keyboard.press("Alt+ArrowUp");
  expect(await names(page)).toEqual(ORDERS);

  const grip = await page.locator('tr[data-column="id"] .grip').boundingBox();
  const target = await page.locator('tr[data-column="total"]').boundingBox();
  if (!grip || !target) throw new Error("行が見えない");
  await page.mouse.move(grip.x + 5, grip.y + 8);
  await page.mouse.down();
  await page.mouse.move(grip.x + 5, target.y + target.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["customer_id", "total", "id", "ordered_at"]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => names(page)).toEqual(ORDERS);

  await button(page, "total の行を上へ").click();
  await expect.poll(() => names(page)).toEqual(["id", "total", "customer_id", "ordered_at"]);
});

test("Esc で、打ちかけの文字、編集欄、選択の順に戻る", async ({ workspace, page }) => {
  await openOrders(workspace, page);
  await field(page, "total の論理名").fill("別の名前");
  await page.keyboard.press("Escape");
  await expect(field(page, "total の論理名")).toHaveValue("合計金額");
  await expect(field(page, "total の論理名")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(workspace.table("orders")).toBeFocused();
  await expect(page.locator(".table-node.selected")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(field(page, "テーブルの物理名")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".table-node.selected")).toHaveCount(0);
  await expect(page.locator("section.editor")).toHaveCount(0);
  await expect(page.getByTestId("status")).toHaveText("保存済み");
});

test("N は、文字の欄では文字になり、一覧やボタンでは何も起こさない", async ({ workspace, page }) => {
  await openOrders(workspace, page);
  await field(page, "テーブルを探す").focus();
  await page.keyboard.press("n");
  await expect(field(page, "テーブルを探す")).toHaveValue("n");
  await button(page, "DDL を作る").focus();
  await page.keyboard.press("n");
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
});
