// PostgreSQL の設計で選べるものが変わらないことを確かめる。
import { exampleText, expect, test } from "./fixture.ts";

test("型の候補、自動採番、参照の動作の選択肢", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /orders/ })
    .click();
  const types = await page
    .locator("#types option")
    .evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
  expect(types.join("|")).toBe(
    "bigint|integer|smallint|numeric(12,2)|real|double precision|text|varchar(255)|char(1)|boolean|date|time|" +
      "timestamp|timestamptz|interval|uuid|json|jsonb|bytea|inet|text[]",
  );
  await expect(page.getByLabel("id の自動採番", { exact: true }).locator("option")).toHaveText([
    "しない",
    "常に採番",
    "値がなければ採番",
  ]);
  await page.getByRole("tab", { name: "リレーション" }).click();
  await page.getByRole("button", { name: "この行を編集" }).click();
  for (const label of ["親を削除したとき", "親のキーを変えたとき"]) {
    await expect(page.getByLabel(label).locator("option")).toHaveText([
      "NO ACTION(既定。子があれば失敗)",
      "RESTRICT(子があれば、すぐに失敗)",
      "CASCADE(子にも及ぼす)",
      "SET NULL(子の値を NULL にする)",
      "SET DEFAULT(子の値をデフォルトにする)",
    ]);
  }
});
