import { readdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Page } from "@playwright/test";
import { generateDdl } from "../../src/core/dialects/postgresql/ddl.ts";
import { parseModel } from "../../src/core/file.ts";
import { HOSTS, withDatabase } from "../db/server.ts";
import { trickyModel } from "../samples.ts";
import { exampleText, expect, test } from "./fixture.ts";

const host = HOSTS[0] as string;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("DB から取り込み、配置して保存できる。パスワードはどこにも残らない", async ({ workspace, page }) => {
  await withDatabase(host, async (db, database) => {
    await db.query(generateDdl(trickyModel()));
    await db.query("create view v as select 1 as x");
    const secret = `secret-${Math.random().toString(36).slice(2)}`;
    await workspace.open();
    await button(page, "DB から取り込む").click();
    await page.getByLabel("ホスト").fill(host);
    await page.getByLabel("データベース").fill(database);
    await page.getByLabel("ユーザー").fill("postgres");
    await page.getByLabel("パスワード").fill(secret);
    await button(page, "取り込む").click();

    await expect(
      page.getByText("テーブル 4 件、リレーション 4 件、ビュー 1 件を取り込みました。"),
    ).toBeVisible();
    await expect(page.getByText("取り込めなかったものはありません。")).toBeVisible();
    await button(page, "閉じる").click();
    // ビューも図に出る
    await expect(page.locator(".react-flow__node")).toHaveCount(5);
    await expect(workspace.table("v")).toBeInViewport({ ratio: 1 });
    for (const t of trickyModel().tables) await expect(workspace.table(t.name)).toBeInViewport({ ratio: 1 });
    await workspace.save();

    const saved = await workspace.read();
    const model = parseModel(saved);
    const tables = generateDdl({ ...model, views: [] }).split("\n");
    expect(tables.slice(3)).toEqual(generateDdl(trickyModel()).split("\n").slice(3));
    expect(model.views).toEqual([
      { name: "v", sql: ["SELECT 1 AS x"], columns: [{ name: "x", type: "integer" }] },
    ]);
    expect(Object.keys(model.layout)).toHaveLength(5);

    // 保存したファイル、サーバーの出力、ブラウザの保存領域のどこにも、接続情報がない
    const stored = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]),
    );
    const databases = await page.evaluate(() => indexedDB.databases());
    for (const place of [saved, workspace.output, stored, page.url()]) {
      expect(place).not.toContain(secret);
      expect(place).not.toContain(database);
    }
    expect(databases).toEqual([]);
    expect(await readdir(dirname(workspace.path))).toEqual(["shop.kasasagi.json"]);

    // 開き直しても、入力欄に残っていない
    await button(page, "DB から取り込む").click();
    await expect(page.getByLabel("パスワード")).toHaveValue("");
    await expect(page.getByLabel("ホスト")).toHaveValue("");
  });
});

test("空欄の項目には環境変数を使う。今の図の置き換えは、元に戻せる", async ({ workspace, page }) => {
  await withDatabase(host, async (db, database) => {
    await db.query("create table only_one (id int primary key)");
    await workspace.open(exampleText, { PGHOST: host, PGDATABASE: database, PGUSER: "postgres" });
    await button(page, "DB から取り込む").click();
    await expect(page.getByText("今の図(2 テーブル)を置き換えます。")).toBeVisible();
    await button(page, "置き換えて取り込む").click();
    await expect(page.getByText("取り込めなかったものはありません。")).toBeVisible();
    await button(page, "閉じる").click();
    await expect(workspace.table("only_one")).toBeVisible();
    await button(page, "元に戻す").click();
    await expect(workspace.table("orders")).toBeVisible();
    expect(await workspace.read()).toBe(exampleText);
  });
});

test("つながらないときは理由を示し、今の図はそのまま残る", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await button(page, "DB から取り込む").click();
  await page.getByLabel("ホスト").fill(host);
  await page.getByLabel("ポート").fill("5999");
  await button(page, "置き換えて取り込む").click();
  await expect(page.getByRole("alert")).toContainText("接続を断られました");
  await button(page, "閉じる").click();
  await expect(workspace.table("orders")).toBeVisible();
  await expect(page.getByTestId("status")).toHaveText("保存済み");
});
