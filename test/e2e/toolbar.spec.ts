import { exampleText, expect, test } from "./fixture.ts";

test.use({ viewport: { width: 1280, height: 700 } });

test("幅 1280 の画面で、上のボタンが 1 段に収まる", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  const rows = () =>
    page.locator(".toolbar button").evaluateAll((buttons) => {
      // 高さの違うボタンがあるので、まん中の位置で比べる
      const middles = buttons.map((b) => b.getBoundingClientRect()).map((r) => (r.top + r.bottom) / 2);
      return new Set(middles.map((m) => Math.round(m / 4))).size;
    });
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  expect(await rows()).toBe(1);
  await page.getByRole("button", { name: "テーブルを追加" }).click();
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");
  expect(await rows()).toBe(1);
});
