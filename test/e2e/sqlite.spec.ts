import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel } from "../../src/core/file.ts";
import { trickySqlite } from "../sqlite-samples.ts";
import { expect, test } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("SQLite のモデルを作る。スキーマの欄は出ない", async ({ workspace, page }) => {
  await workspace.open(undefined, {}, ["--database", "sqlite"]);
  await expect(page.locator(".toolbar .database")).toHaveText("SQLite");
  await button(page, "テーブルを追加").click();
  await expect(workspace.table("table_1")).toBeVisible();
  await workspace.save();
  const model = parseModel(await workspace.read());
  expect(model).toMatchObject({ formatVersion: 2, database: "sqlite" });
  expect(model.tables[0]?.columns).toEqual([{ name: "id", type: "integer", notNull: true }]);
  await button(page, "モデルの設定").click();
  await expect(page.getByLabel("モデルの名前")).toBeVisible();
  await expect(page.getByLabel(/スキーマ|データベース/)).toHaveCount(0);
  await button(page, "閉じる").click();
  await button(page, "DDL を作る").click();
  await expect(page.getByText("PRAGMA foreign_keys = ON")).toBeVisible();
});

test("SQLite の DB のファイルを選ぶだけで取り込める", async ({ workspace, page }) => {
  await workspace.open(undefined, {}, ["--database", "sqlite"]);
  const path = join(dirname(workspace.path), "app.db");
  const db = new DatabaseSync(path);
  // 1 文ごとに、ディスクへの書き込みを待たない
  db.exec("PRAGMA synchronous = OFF");
  db.exec(generateDdl(trickySqlite()));
  db.close();
  await button(page, "DB から取り込む").click();
  await expect(page.getByLabel("ホスト")).toHaveCount(0);
  await page.getByLabel("読むファイル").setInputFiles(path);
  await button(page, "取り込む").click();
  await expect(page.getByText("テーブル 4 件、リレーション 4 件を取り込みました。")).toBeVisible();
  await expect(page.getByText("取り込めなかったものはありません。")).toBeVisible();
  await button(page, "閉じる").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);

  // 違うファイルなら、理由を示して図は変えない
  const text = join(dirname(workspace.path), "memo.txt");
  await writeFile(text, "メモ");
  await button(page, "DB から取り込む").click();
  await page.getByLabel("読むファイル").setInputFiles(text);
  await button(page, "置き換えて取り込む").click();
  await expect(page.getByRole("alert")).toContainText("CREATE TABLE の文がありません");
});
