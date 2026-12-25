import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { parseModel } from "../../src/core/file.ts";
import { expect, test } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("BigQuery のモデルを作り、パーティションとクラスタリングを決めて、DDL にする", async ({
  workspace,
  page,
}) => {
  await workspace.open(undefined, {}, []);
  await page.getByLabel("BigQuery(試験的)").check();
  await button(page, "始める").click();
  await button(page, "テーブルを追加").click();
  // BigQuery にないものは出さない
  await expect(page.getByRole("tab")).toHaveText([
    "カラム",
    "パーティション・クラスタリング",
    "リレーション",
  ]);
  await page.getByRole("tab", { name: "パーティション・クラスタリング" }).click();
  const partition = page.getByLabel("PARTITION BY の式");
  await partition.fill("NOW()");
  await partition.press("Enter");
  await expect(page.getByRole("alert")).toContainText("使えない形です");
  await partition.fill("RANGE_BUCKET(id, GENERATE_ARRAY(0, 100, 10))");
  await partition.press("Enter");
  await page.getByLabel("クラスタリング にカラムを足す").selectOption("id");
  await workspace.save();
  expect(parseModel(await workspace.read())).toMatchObject({
    database: "bigquery",
    tables: [{ partitionBy: "RANGE_BUCKET(id, GENERATE_ARRAY(0, 100, 10))", clusterBy: ["id"] }],
  });

  await button(page, "DDL を作る").click();
  await expect(page.getByText("BigQuery では守られません")).toBeVisible();
  await expect(page.getByText("本物の BigQuery では確かめていません")).toBeVisible();
  await expect(page.getByLabel("DDL", { exact: true })).toHaveValue(
    /PRIMARY KEY \(id\) NOT ENFORCED\n\)\nPARTITION BY RANGE_BUCKET.*\nCLUSTER BY id;/,
  );
});

test("bq show の JSON を、複数のファイルから取り込む", async ({ workspace, page }) => {
  await workspace.open(undefined, {}, ["--database", "bigquery"]);
  const table = (tableId: string, column: string, constraints: object) => ({
    type: "TABLE",
    tableReference: { projectId: "p", datasetId: "mart", tableId },
    schema: { fields: [{ name: column, type: "STRING", mode: "REQUIRED" }] },
    tableConstraints: constraints,
  });
  const files = {
    "a.json": table("customers", "id", { primaryKey: { columns: ["id"] } }),
    "b.json": table("orders", "customer_id", {
      foreignKeys: [
        {
          name: "orders_customer",
          referencedTable: { projectId: "p", datasetId: "mart", tableId: "customers" },
          columnReferences: [{ referencingColumn: "customer_id", referencedColumn: "id" }],
        },
      ],
    }),
  };
  const paths = Object.entries(files).map(
    ([name, content]) => [join(dirname(workspace.path), name), content] as const,
  );
  for (const [path, content] of paths) await writeFile(path, JSON.stringify(content, null, 2));
  await button(page, "DB から取り込む").click();
  await page.getByLabel("読むファイル").setInputFiles(paths.map(([path]) => path));
  await button(page, "取り込む").click();
  await expect(page.getByText("テーブル 2 件、リレーション 1 件を取り込みました。")).toBeVisible();
  await button(page, "閉じる").click();
  await expect(workspace.table("orders")).toBeVisible();

  // 親を変えたときの動作は、BigQuery にないので選ばせない
  await workspace.table("orders").click();
  await page.getByRole("tab", { name: "リレーション" }).click();
  await button(page, "この行を編集").click();
  await expect(page.getByLabel("子の件数")).toBeVisible();
  await expect(page.getByLabel("親を削除したとき")).toHaveCount(0);
});
