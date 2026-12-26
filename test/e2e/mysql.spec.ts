import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { fillLayout } from "../../src/core/layout.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { withDatabase } from "../db/mysql/server.ts";
import { MARIADB_TARGET, MYSQL_TARGET } from "../db/mysql/target.ts";
import { compositeReference, type ParentKeys } from "../mysql-samples.ts";
import { expect, test } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("新しいファイルでは DB を選んでから始める。Enter だけなら PostgreSQL になる", async ({
  workspace,
  page,
}) => {
  await workspace.open(undefined, {}, []);
  const dialog = page.getByRole("dialog", { name: "どの DB のモデルを作りますか" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.locator(".toolbar .database")).toHaveText("PostgreSQL");
  // テーブルを作る前なら、設定で変えられる
  await button(page, "モデルの設定").click();
  await page.getByLabel("DB の種類").selectOption("MySQL");
  await button(page, "閉じる").click();
  await expect(page.locator(".toolbar .database")).toHaveText("MySQL");
});

test("MySQL のモデルを作り、保存して、DDL にする", async ({ workspace, page }) => {
  await workspace.open(undefined, {}, []);
  await page.getByRole("radio", { name: "MySQL" }).check();
  await button(page, "始める").click();
  await button(page, "テーブルを追加").click();
  await expect(workspace.table("table_1")).toBeVisible();
  await workspace.save();
  expect(parseModel(await workspace.read())).toMatchObject({
    formatVersion: 2,
    database: "mysql",
    tables: [{ columns: [{ name: "id", type: "bigint", identity: "byDefault" }] }],
  });

  await button(page, "モデルの設定").click();
  await expect(page.getByLabel("DB の種類")).toBeDisabled();
  await button(page, "閉じる").click();
  await button(page, "DDL を作る").click();
  await expect(page.getByRole("dialog", { name: "DDL(MySQL)" })).toBeVisible();
  await expect(page.getByText("途中で失敗しても、それまでに作ったテーブルが残ります")).toBeVisible();
  await expect(page.getByLabel("DDL", { exact: true })).toHaveValue(/id bigint NOT NULL AUTO_INCREMENT/);
});

for (const { source, hosts } of [MYSQL_TARGET, MARIADB_TARGET]) {
  const { database, label } = source.product;
  const host = hosts[0] as string;
  /** t(x, y) が p(b, a) を参照する */
  const wrongOrder = (keys: ParentKeys): Model =>
    fillLayout({ ...emptyModel("x", database), ...compositeReference("ba", keys) });
  const run = (ddl: string) => withDatabase(host, (db) => db.query(ddl));

  test(`${label} で、キーと並びの違う参照先を、エラーの文のとおりに作り直すと、DDL が通る`, async ({
    workspace,
    page,
  }) => {
    const ddl = page.getByLabel("DDL", { exact: true });
    await workspace.open(serializeModel(wrongOrder({ primary: "ab" })));
    await button(page, "DDL を作る").click();
    await expect(run(await ddl.inputValue())).rejects.toThrow();
    await page
      .getByRole("button", { name: /p\(b, a\) は、カラムの並びがキーの \(a, b\) と違います/ })
      .click();
    await expect(page.getByLabel("制約の名前")).toHaveValue("f");
    await button(page, "リレーションを削除").click();

    await workspace.table("p").click({ position: { x: 40, y: 10 } });
    await button(page, "リレーションを追加").click();
    await page.getByLabel("子のテーブル").selectOption("t");
    await page.getByLabel("a に対応する子のカラム").selectOption("y");
    await page.getByLabel("b に対応する子のカラム").selectOption("x");
    await button(page, "作成").click();
    await button(page, "DDL を作る").click();
    await expect(page.getByText("エラー 0 件")).toBeVisible();
    await expect(ddl).toHaveValue(/FOREIGN KEY \(y, x\)\s+REFERENCES p \(a, b\)/);
    await run(await ddl.inputValue());
  });

  test(`${label} で、ユニークなインデックスのカラムを、エラーの文のとおりに並べ直すと、DDL が通る`, async ({
    workspace,
    page,
  }) => {
    const ddl = page.getByLabel("DDL", { exact: true });
    await workspace.open(serializeModel(wrongOrder({ primary: "c", uniqueIndexes: ["ab"] })));
    await button(page, "DDL を作る").click();
    await expect(run(await ddl.inputValue())).rejects.toThrow();
    await expect(
      page.getByText(/インデックス ui0 のカラムを外して足し直し、\(b, a\) の並びに/),
    ).toBeVisible();
    await button(page, "閉じる").click();

    await workspace.table("p").click({ position: { x: 40, y: 10 } });
    await page.getByRole("tab", { name: "ユニーク制約・インデックス" }).click();
    await button(page, "ui0 から a を外す").click();
    await page.getByLabel("ui0 にカラムを足す").selectOption("a");
    await expect(page.getByLabel("ui0 の 2 番目のカラム")).toHaveValue("a");
    await button(page, "DDL を作る").click();
    await expect(page.getByText("エラー 0 件")).toBeVisible();
    await run(await ddl.inputValue());
  });
}

for (const { source, hosts, tricky } of [MYSQL_TARGET, MARIADB_TARGET]) {
  const { database: kind, label } = source.product;
  const host = hosts[0] as string;
  const count = tricky().tables.length;
  test(`${label} から、接続とファイルの両方で同じ内容を取り込める`, async ({ workspace, page }) => {
    await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(tricky()));
      await workspace.open(undefined, { MYSQL_USER: "root" }, ["--database", kind]);
      await button(page, "DB から取り込む").click();
      await page.getByLabel("ホスト").fill(host);
      await page.getByLabel("データベース").fill(database);
      await button(page, "取り込む").click();
      await expect(page.getByText(`テーブル ${count} 件、リレーション 4 件を取り込みました。`)).toBeVisible();
      await expect(page.getByText("取り込めなかったものはありません。")).toBeVisible();
      await button(page, "閉じる").click();
      await workspace.save();
      const saved = await workspace.read();
      expect(saved).not.toContain(database);

      // 画面の SQL を自分で流した結果のファイルからも、同じモデルになる
      await button(page, "DB から取り込む").click();
      await page.getByRole("radio", { name: "ファイルから読む" }).check();
      await expect(page.getByLabel("定義を読む SQL")).toHaveValue(source.query);
      const [rows] = await db.query({
        sql: source.query,
        rowsAsArray: true,
        typeCast: (f) => f.string("utf8"),
      });
      const path = join(dirname(workspace.path), "schema.json");
      await writeFile(path, `${(rows as string[][])[0]?.[0]}\n`);
      await page.getByLabel("読むファイル").setInputFiles(path);
      await button(page, "置き換えて取り込む").click();
      await expect(page.getByText(`テーブル ${count} 件、リレーション 4 件を取り込みました。`)).toBeVisible();
      await button(page, "閉じる").click();
      await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");
      await workspace.save();
      expect(await workspace.read()).toBe(saved);

      // 違うファイルなら、理由を示して図は変えない
      await button(page, "DB から取り込む").click();
      await page.getByRole("radio", { name: "ファイルから読む" }).check();
      await page.getByLabel("読むファイル").setInputFiles(workspace.path);
      await button(page, "置き換えて取り込む").click();
      await expect(page.getByRole("alert")).toContainText("ファイルを読めません");
    });
  });
}

test("MySQL のモデルで MariaDB につなぐと、選ぶ種類を示して止まる", async ({ workspace, page }) => {
  await workspace.open(undefined, { MYSQL_USER: "root" }, ["--database", "mysql"]);
  await button(page, "DB から取り込む").click();
  await page.getByLabel("ホスト").fill(MARIADB_TARGET.hosts[0] as string);
  await page.getByLabel("データベース").fill("mysql");
  await button(page, "取り込む").click();
  await expect(page.getByRole("alert")).toContainText(
    "DB の種類に MariaDB を選んだモデルで取り込んでください",
  );
});
