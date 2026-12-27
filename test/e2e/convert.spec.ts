import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { trickyModel } from "../samples.ts";
import { expect, test } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("別の DB の下書きを、変えたものの一覧と一緒に作る。今のファイルは変えない", async ({
  workspace,
  page,
}) => {
  const before = serializeModel(trickyModel());
  await workspace.open(before);
  await button(page, "モデルの設定").click();
  await button(page, "別の DB の下書きを作る…").click();
  await expect(page.getByText("できるのは下書きです")).toBeVisible();
  await expect(page.getByLabel("変換先の DB").locator("option")).toHaveText([
    "MySQL",
    "MariaDB",
    "SQLite",
    "BigQuery(試験的)",
  ]);
  await expect(page.getByRole("region", { name: "直せないもの" })).toContainText("text[]");
  await expect(page.getByRole("region", { name: "確認が必要なもの" })).toContainText("order.at");
  await page.getByLabel("変換先の DB").selectOption("sqlite");
  await expect(page.getByRole("region", { name: "直せないもの" })).toContainText(
    "値を省いて行を追加すると失敗します",
  );
  await page.getByLabel("変換先の DB").selectOption("bigquery");
  await expect(page.getByRole("region", { name: "落としたもの" })).toContainText("order.order_uk");

  const waiting = page.waitForEvent("download");
  await button(page, "BigQuery の下書きをダウンロード").click();
  const file = await waiting;
  expect(file.suggestedFilename()).toMatch(/\.bigquery\.kasasagi\.json$/);
  const draft = parseModel(await readFile(await file.path(), "utf8"));
  expect(draft.database).toBe("bigquery");
  expect(draft.tables).toHaveLength(trickyModel().tables.length);
  await expect(page.getByRole("status").filter({ hasText: "ダウンロードしました" })).toBeVisible();

  await button(page, "閉じる").click();
  await expect(page.locator(".toolbar .database")).toHaveText("PostgreSQL");
  await expect(button(page, "保存")).toBeDisabled();
  expect(await workspace.read()).toBe(before);
});
