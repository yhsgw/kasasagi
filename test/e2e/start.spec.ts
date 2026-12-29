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
  browser,
}) => {
  await workspace.open(exampleText, { KASASAGI_CODE: CODE });
  const own = /\/\?model=[\w-]{22}$/;
  const token = workspace.output.match(/#token=(\S+)/)?.[1] as string;
  const origin = originOf(page);
  const auto = await context.newPage();
  await auto.goto(`${origin}/#code=${CODE}`);
  const table = auto.locator('.react-flow__node[data-id="orders"]');
  await expect(table).toBeVisible();
  expect(auto.url()).toMatch(own);
  await auto.reload();
  await expect(table).toBeVisible();
  // タブを閉じても残る場所には置かない
  expect(await auto.evaluate(() => JSON.stringify([{ ...localStorage }, document.cookie]))).not.toContain(
    token,
  );
  expect(await auto.evaluate(() => JSON.stringify({ ...sessionStorage }))).not.toContain(CODE);

  // ほかのブラウザ。同じブラウザなら、開いているタブから token をもらえる
  const again = await (await browser.newContext()).newPage();
  await again.goto(`${origin}/#code=${CODE}`);
  await expect(heading(again)).toBeVisible();
  await expect(again.getByRole("alert")).toContainText("起動した端末に出ている、#token= の付いた URL");
  // 押しても直らないボタンは出さない
  await expect(again.getByRole("button")).toHaveCount(0);
  expect(again.url()).toBe(`${origin}/`);
  // 案内のとおり、同じタブに端末の URL を貼ると開ける
  await again.goto(`${origin}/#token=${token}`);
  await expect(again.locator('.react-flow__node[data-id="orders"]')).toBeVisible();
  expect(again.url()).toMatch(own);
  // 開けているタブに、使えない URL を貼っても、そのまま使える
  await again.goto(`${again.url()}#code=${CODE}`);
  await again.reload();
  await expect(again.locator('.react-flow__node[data-id="orders"]')).toBeVisible();
});

test("token の付いた URL で開いても、URL から消える", async ({ page, workspace }) => {
  await workspace.open(exampleText);
  await expect(workspace.table("orders")).toBeVisible();
  expect(page.url()).toMatch(/\/\?model=[\w-]{22}$/);
});

test("止まっているときの保存は、起動し直す案内を出し、そのとおりにすると保存できる", async ({
  page,
  workspace,
  context,
}) => {
  await workspace.open(exampleText);
  await workspace.drag("orders", 60, 40);
  workspace.close();
  await expect
    .poll(() =>
      fetch(page.url()).then(
        () => true,
        () => false,
      ),
    )
    .toBe(false);
  await page.keyboard.press("ControlOrMeta+s");
  const problem = page.getByText("保存できませんでした");
  await expect(problem).toContainText("kasasagi につながりません");
  await expect(problem).toContainText(`--port ${new URL(page.url()).port}`);
  // 別名で保存も、同じ理由で失敗するので、勧めない
  await expect(problem).not.toContainText("別名で保存");
  // 文が長くても、ボタンの文字は折り返さない
  await page.setViewportSize({ width: 1280, height: 900 });
  const close = page.getByRole("button", { name: "閉じる", exact: true });
  const lines = await close.evaluate((button) => {
    const text = document.createRange();
    text.selectNodeContents(button);
    return new Set([...text.getClientRects()].map((r) => r.top)).size;
  });
  expect(lines).toBe(1);
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");

  const other = await context.newPage();
  workspace.output = "";
  await other.goto(await workspace.start({}, []));
  await expect(other.locator('.react-flow__node[data-id="orders"]')).toBeVisible();
  await workspace.save();
  expect(await workspace.read()).not.toBe(exampleText);
});

test("起動し直したあとに新しい URL を別のタブで開くと、残っていた編集を保存できる", async ({
  page,
  workspace,
  context,
}) => {
  await workspace.open(exampleText);
  await workspace.drag("orders", 60, 40);
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");

  const url = await workspace.restart();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("保存できませんでした")).toContainText("#token= の付いた URL を別のタブで");
  const other = await context.newPage();
  await other.goto(url);
  await expect(other.locator('.react-flow__node[data-id="orders"]')).toBeVisible();
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");
  await workspace.save();
  expect(await workspace.read()).not.toBe(exampleText);
});
