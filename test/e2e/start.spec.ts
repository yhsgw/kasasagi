// 開くときの URL。一度だけ使える合言葉と、token の置き場所。
import type { Page } from "@playwright/test";
import { exampleText, expect, test } from "./fixture.ts";

const CODE = "c".repeat(48);
const originOf = (page: Page) => new URL(page.url()).origin;
const heading = (page: Page) => page.getByRole("heading", { name: "この URL からは開けません" });

test("合言葉で開くと、URL から消え、読み直しても使える。2 回目は次にすることを示す", async ({
  page,
  workspace,
  context,
}) => {
  await workspace.open(exampleText, { KASASAGI_CODE: CODE });
  const token = workspace.output.match(/#token=(\S+)/)?.[1] as string;
  const origin = originOf(page);
  const auto = await context.newPage();
  await auto.goto(`${origin}/#code=${CODE}`);
  const table = auto.locator('.react-flow__node[data-id="orders"]');
  await expect(table).toBeVisible();
  expect(auto.url()).toBe(`${origin}/`);
  await auto.reload();
  await expect(table).toBeVisible();
  // タブを閉じても残る場所には置かない
  expect(await auto.evaluate(() => JSON.stringify([{ ...localStorage }, document.cookie]))).not.toContain(
    token,
  );
  expect(await auto.evaluate(() => JSON.stringify({ ...sessionStorage }))).not.toContain(CODE);

  const again = await context.newPage();
  await again.goto(`${origin}/#code=${CODE}`);
  await expect(heading(again)).toBeVisible();
  await expect(again.getByRole("alert")).toContainText("起動した端末に出ている、#token= の付いた URL");
  // 押しても直らないボタンは出さない
  await expect(again.getByRole("button")).toHaveCount(0);
  expect(again.url()).toBe(`${origin}/`);
  // 案内のとおり、同じタブに端末の URL を貼ると開ける
  await again.goto(`${origin}/#token=${token}`);
  await expect(again.locator('.react-flow__node[data-id="orders"]')).toBeVisible();
  expect(again.url()).toBe(`${origin}/`);
  // 開けているタブに、使えない URL を貼っても、そのまま使える
  await again.goto(`${origin}/#code=${CODE}`);
  await again.reload();
  await expect(again.locator('.react-flow__node[data-id="orders"]')).toBeVisible();
});

test("token の付いた URL で開いても、URL から消える", async ({ page, workspace }) => {
  await workspace.open(exampleText);
  await expect(workspace.table("orders")).toBeVisible();
  expect(page.url()).toBe(`${originOf(page)}/`);
});

test("起動し直したあとに新しい URL を貼ると、残っていた編集を保存できる", async ({ page, workspace }) => {
  await workspace.open(exampleText);
  await workspace.drag("orders", 60, 40);
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");

  const url = await workspace.restart();
  await page.keyboard.press("Control+s");
  await expect(page.getByText("保存できませんでした")).toContainText("#token= の付いた URL を、このタブで");
  await page.goto(url);
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");
  await workspace.save();
  expect(await workspace.read()).not.toBe(exampleText);
});
