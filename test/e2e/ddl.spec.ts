import { readFile } from "node:fs/promises";
import { generateDdl } from "../../src/core/dialects/postgresql/ddl.ts";
import { parseModel } from "../../src/core/file.ts";
import { exampleText, expect, test } from "./fixture.ts";

test("DDL を表示し、コピーとファイルへの保存ができる", async ({ workspace, page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await workspace.open(exampleText);
  await page.getByRole("button", { name: "DDL を作る" }).click();
  const expected = generateDdl(parseModel(exampleText));
  await expect(page.getByLabel("DDL", { exact: true })).toHaveValue(expected);
  await expect(page.getByText("設計の誤りは見つかりませんでした。")).toBeVisible();

  await page.getByRole("button", { name: "コピー" }).click();
  await expect(page.getByText("コピーしました")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);

  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "ファイルに保存" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("shop.sql");
  expect(await readFile(await download.path(), "utf8")).toBe(expected);
});

test("設計の誤りを示し、選ぶとその場所を開く", async ({ workspace, page }) => {
  const model = JSON.parse(exampleText);
  model.tables[1].columns[1].type = "uuid";
  await workspace.open(JSON.stringify(model));
  await page.getByRole("button", { name: "DDL を作る" }).click();
  await expect(page.getByText("エラー 1 件、注意 0 件")).toBeVisible();
  await page.getByRole("button", { name: /型が合わず、参照できません/ }).click();
  await expect(page.getByLabel("制約の名前")).toHaveValue("orders_customer_id_fkey");
});
