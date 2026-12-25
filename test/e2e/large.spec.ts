import { serializeModel } from "../../src/core/file.ts";
import { autoLayout } from "../../src/core/layout.ts";
import { generateModel } from "../generate.ts";
import { expect, test } from "./fixture.ts";

test("100 テーブルでも、開く、探す、動かす、編集する、保存する、DDL を作る操作ができる", async ({
  workspace,
  page,
}) => {
  const model = generateModel(100);
  model.layout = autoLayout(model);
  await workspace.open(serializeModel(model));
  const list = page.getByRole("navigation", { name: "テーブル一覧" });
  await expect(list.getByRole("listitem")).toHaveCount(100);

  await page.getByLabel("テーブルを探す").fill("table_00042");
  await list.getByRole("button", { name: /table_00042/ }).click();
  await expect(workspace.table("table_00042")).toBeInViewport();
  await workspace.drag("table_00042", 40, 30);
  await page.getByLabel("テーブルの論理名").fill("変更後");
  await workspace.save();
  const saved = await workspace.read();
  const before = serializeModel(model).split("\n");
  const changed = saved.split("\n").filter((line, i) => line !== before[i]);
  expect(changed).toHaveLength(2);

  await page.getByRole("button", { name: "DDL を作る" }).click();
  await expect(page.getByLabel("DDL", { exact: true })).toHaveValue(/CREATE TABLE table_00099 /);
});
