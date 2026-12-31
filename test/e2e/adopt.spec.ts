// 比べて見つかった違いを、選んで取り入れる。DB から取り入れるところは adopt-db.spec.ts で確かめる。
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model, type Table } from "../../src/core/model.ts";
import { expect, test, type Workspace } from "./fixture.ts";

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const panel = (page: Page) => page.getByRole("complementary", { name: "比べた結果" });
const list = (page: Page) => page.getByRole("listbox", { name: "違いの一覧" });
const row = (page: Page, name: string | RegExp) => list(page).getByRole("option", { name });
const adoptButton = (page: Page, count: number) => button(page, `選んだ ${count} 件を取り入れる`);
const confirmation = (page: Page) => page.getByRole("dialog", { name: "取り入れる前の確認" });
const present = async (workspace: Workspace) => {
  await workspace.save();
  return parseModel(await workspace.read());
};

const table = (name: string, columns: string[], more: Partial<Table> = {}): Table => ({
  name,
  columns: columns.map((c) => ({ name: c, type: "integer" })),
  ...more,
});
const mine: Model = {
  ...emptyModel("shop"),
  tables: [
    table("client", ["id", "tel"], { logicalName: "顧客", primaryKey: { columns: ["id"] } }),
    table("coupons", ["id"]),
    table("orders", ["id", "client_id", "memo"], {
      indexes: [{ name: "orders_memo_idx", columns: [{ name: "memo" }] }],
    }),
  ].map((t) => ({ ...t, columns: t.columns.map((c) => (c.name === "id" ? { ...c, notNull: true } : c)) })),
  views: [{ name: "phones", sql: ["SELECT tel", "FROM client"], columns: [{ name: "tel" }] }],
  relations: [
    {
      name: "orders_fk",
      parent: { table: "client", columns: ["id"] },
      child: { table: "orders", columns: ["client_id"] },
      childCardinality: "1..n",
    },
  ],
  layout: {
    client: { x: 0, y: 0 },
    orders: { x: 420, y: 0 },
    coupons: { x: 0, y: 260 },
    phones: { x: 420, y: 260 },
  },
};
const later = (change: (m: Model) => void): Model => {
  const m = structuredClone(mine);
  change(m);
  const names = new Set([...m.tables, ...m.views].map((t) => t.name));
  m.layout = Object.fromEntries(Object.entries(m.layout).filter(([n]) => names.has(n)));
  return m;
};
const tableOf = (m: Model, name: string) => m.tables.find((t) => t.name === name) as Table;

async function compareWith(page: Page, workspace: Workspace, other: Model): Promise<string> {
  const path = join(dirname(workspace.path), "other.kasasagi.json");
  await writeFile(path, serializeModel(other));
  await button(page, "比べる").click();
  const dialog = page.getByRole("dialog", { name: "比べる" });
  await dialog.getByRole("radio", { name: /^ファイル/ }).check();
  await dialog.getByLabel("読むファイル").setInputFiles(path);
  await dialog.getByRole("button", { name: "比べる" }).click();
  await expect(panel(page)).toBeVisible();
  return path;
}

test("初めの選択をそのまま取り入れ、1 回で元に戻せる。保存するまで、ファイルは変わらない", async ({
  workspace,
  page,
}) => {
  const text = serializeModel(mine);
  await workspace.open(text);
  const other = later((m) => {
    m.tables = m.tables.filter((t) => t.name !== "coupons");
    tableOf(m, "orders").columns.push({ name: "cancelled_at", type: "timestamptz" });
    Object.assign(tableOf(m, "orders").columns[2] ?? {}, { type: "text" });
    m.tables.push(table("reviews", ["order_id"]));
  });
  await compareWith(page, workspace, other);
  // 手元だけにあるものは、初めは選んでいない
  await expect(row(page, /^違い: coupons テーブル/)).toHaveAttribute("aria-checked", "false");
  for (const name of [/^違い: orders\.cancelled_at/, /^違い: orders\.memo 型/, /^違い: reviews テーブル/])
    await expect(row(page, name)).toHaveAttribute("aria-checked", "true");

  await adoptButton(page, 3).click();
  await expect(page.getByText("ファイルから 3 件を取り入れました。まだ保存していません")).toBeVisible();
  await expect(workspace.table("reviews")).toBeVisible();
  await expect(list(page).getByRole("option")).toHaveCount(1);
  await expect(list(page)).toBeFocused();
  await expect(page.getByTestId("status")).not.toHaveText("保存済み");
  expect(await workspace.read()).toBe(text);

  await page.keyboard.press("Control+z");
  await expect(page.getByText("元に戻しました: ファイルから 3 件を取り入れ")).toBeVisible();
  await expect(workspace.table("reviews")).toHaveCount(0);
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  // 同じ相手と比べ直し、同じものが選ばれている
  await expect(adoptButton(page, 3)).toBeVisible();
  await page.keyboard.press("Control+Shift+z");
  await expect(page.getByText("やり直しました: ファイルから 3 件を取り入れ")).toBeVisible();

  const saved = await present(workspace);
  expect(saved.tables.map((t) => t.name).sort()).toEqual(["client", "coupons", "orders", "reviews"]);
  expect(saved.layout).toMatchObject(mine.layout);
  expect(saved.relations).toEqual(mine.relations);
});

test("キーボードだけで、選び、外し、確かめて、取り入れられる", async ({ workspace, page }) => {
  await workspace.open(serializeModel(mine));
  await compareWith(
    page,
    workspace,
    later((m) => {
      m.relations = [];
      m.tables = m.tables.filter((t) => t.name !== "coupons");
      const orders = tableOf(m, "orders");
      orders.columns = orders.columns.filter((c) => c.name === "id");
      orders.indexes = undefined;
    }),
  );
  await expect(list(page)).toBeFocused();
  await expect(list(page)).toHaveAccessibleDescription(/Space キーで、取り入れるものを選びます/);
  await expect(button(page, /件を取り入れる$/)).toHaveCount(0);
  const current = list(page).locator('[aria-selected="true"]');
  const moveTo = async (name: RegExp) => {
    await page.keyboard.press("Home");
    for (let i = 0; i < 10 && !name.test((await current.getAttribute("aria-label")) ?? ""); i++)
      await page.keyboard.press("ArrowDown");
    await expect(current).toHaveAccessibleName(name);
  };
  // カラムを選ぶと、それを使うリレーションも選ばれ、そのことを知らせる
  await moveTo(/^違い: orders\.client_id カラム/);
  await page.keyboard.press("Space");
  await expect(current).toHaveAttribute("aria-checked", "true");
  await expect(row(page, /orders_fk/)).toHaveAttribute("aria-checked", "true");
  await expect(panel(page).getByRole("status").filter({ hasText: "ほかに 1 件も" })).toContainText(
    /一緒に選びました: 「orders\.orders_fk リレーション」\(モデルから消えるもの 1 件を含む\)/,
  );
  // リレーションを外すと、カラムも外れる
  await moveTo(/orders_fk/);
  await page.keyboard.press("Space");
  await expect(row(page, /^違い: orders\.client_id カラム/)).toHaveAttribute("aria-checked", "false");
  await expect(panel(page)).toContainText("ほかに 1 件も、一緒に外しました");

  await moveTo(/^違い: orders\.memo カラム/);
  await page.keyboard.press("Space");
  const adopt = adoptButton(page, 2);
  for (let i = 0; i < 12 && !(await adopt.evaluate((e) => e === document.activeElement)); i++)
    await page.keyboard.press("Tab");
  await expect(adopt).toBeFocused();
  await page.keyboard.press("Enter");
  const gone = confirmation(page).getByRole("region", { name: "モデルから消えるもの" });
  await expect(gone.getByRole("listitem")).toHaveText([
    /^カラム orders\.memo/,
    /^インデックス orders\.orders_memo_idx/,
  ]);
  // やめると、何も変わらない
  await page.keyboard.press("Escape");
  await expect(confirmation(page)).toHaveCount(0);
  await expect(adopt).toBeFocused();
  await expect(page.getByTestId("status")).toHaveText("保存済み");

  await page.keyboard.press("Enter");
  const run = confirmation(page).getByRole("button", { name: "取り入れる", exact: true });
  for (let i = 0; i < 4 && !(await run.evaluate((e) => e === document.activeElement)); i++)
    await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeFocused();
  await expect(row(page, /memo/)).toHaveCount(0);
  const saved = await present(workspace);
  expect(tableOf(saved, "orders").columns.map((c) => c.name)).toEqual(["id", "client_id"]);
  expect(tableOf(saved, "orders").indexes).toBeUndefined();
  expect(saved.tables.map((t) => t.name)).toContain("coupons");
});

test("参照先のキーがなくなる違いは、リレーションの削除と一緒に選び、一緒に外す", async ({
  workspace,
  page,
}) => {
  await workspace.open(serializeModel(mine));
  const other = later((m) => {
    Object.assign(tableOf(m, "client"), { primaryKey: { columns: ["tel"] } });
    m.relations = [];
  });
  await compareWith(page, workspace, other);
  const [key, relation] = [row(page, /^違い: client 主キー/), row(page, /^違い: orders\.orders_fk/)];
  // リレーションの削除は初めは選ばないので、それがないと成り立たない主キーの違いも選ばない
  for (const item of [key, relation]) await expect(item).toHaveAttribute("aria-checked", "false");
  const mark = key.locator(".check");
  await mark.click();
  for (const item of [key, relation]) await expect(item).toHaveAttribute("aria-checked", "true");
  await expect(panel(page)).toContainText(
    /一緒に選びました: 「orders\.orders_fk リレーション」\(モデルから消えるもの 1 件を含む\)/,
  );
  await relation.locator(".check").click();
  for (const item of [key, relation]) await expect(item).toHaveAttribute("aria-checked", "false");
  await expect(panel(page)).toContainText(/一緒に外しました: 「client 主キー」/);
});

test("改名は、決めるまでその組だけを残す。決めると、位置とリレーションが付いてきて、影響するビューを知らせる", async ({
  workspace,
  page,
}) => {
  await workspace.open(serializeModel(mine));
  await compareWith(
    page,
    workspace,
    later((m) => {
      tableOf(m, "client").name = "customers";
      for (const r of m.relations) r.parent.table = "customers";
      m.layout = { ...m.layout, customers: { x: 5000, y: 5000 } };
      delete m.layout.client;
      tableOf(m, "orders").columns.push({ name: "note", type: "text" });
    }),
  );
  await expect(panel(page)).toContainText("改名かもしれない 1 組は、改名かどうかを決めるまで取り入れません");
  await expect(row(page, /^違い: customers テーブル.*\(取り入れられません\)$/)).not.toHaveAttribute(
    "aria-checked",
  );
  // リレーションの参照先は customers なので、これも決まるまで選べない
  await row(page, /orders_fk/).click();
  await expect(panel(page)).toContainText(
    "一緒に取り入れる 「customers テーブル」 が改名かどうかが決まっていないので、取り入れられません。",
  );
  await adoptButton(page, 1).click();
  await expect(list(page).getByRole("option")).toHaveCount(4);

  await row(page, /^改名かもしれない/).click();
  await button(page, "改名として扱う").click();
  await adoptButton(page, 1).click();
  await expect(confirmation(page)).toContainText("SELECT 文に、なくなる名前か古い名前が残るビュー");
  await expect(confirmation(page).getByRole("listitem")).toHaveText(["phones: client"]);
  await confirmation(page).getByRole("button", { name: "取り入れる", exact: true }).click();
  await expect(workspace.table("customers")).toBeVisible();
  await expect(panel(page)).toContainText("違いはありません。");
  const saved = await present(workspace);
  expect(saved.layout.customers).toEqual(mine.layout.client);
  expect(saved.relations[0]).toEqual({
    ...mine.relations[0],
    parent: { table: "customers", columns: ["id"] },
  });
  expect(tableOf(saved, "customers").logicalName).toBe("顧客");
  expect(saved.views).toEqual(mine.views);
});

test("テーブルの改名を先に取り入れても、残した組と、外した選択を引き継ぐ", async ({ workspace, page }) => {
  await workspace.open(serializeModel(mine));
  await compareWith(
    page,
    workspace,
    later((m) => {
      const client = tableOf(m, "client");
      client.name = "customers";
      Object.assign(client.columns[1] ?? {}, { name: "phone", type: "text" });
      client.columns.push({ name: "fax", type: "text" });
      m.views = [];
      m.relations = [];
    }),
  );
  await row(page, /^違い: client テーブル/).click();
  await page.getByLabel("名前が変わったものなら、相手での名前").selectOption("customers");
  await button(page, "改名として扱う").click();
  await row(page, /^違い: client\.tel カラム/).click();
  await page.getByLabel("名前が変わったものなら、相手での名前").selectOption("phone");
  await button(page, "改名として扱う").click();
  await button(page, "すべて外す").click();
  await row(page, /^改名: client テーブル/)
    .locator(".check")
    .click();
  await adoptButton(page, 1).click();
  await confirmation(page).getByRole("button", { name: "取り入れる", exact: true }).click();

  await expect(workspace.table("customers")).toBeVisible();
  // 決めた組は改名のまま残り、外したものは選ばれていない
  await expect(row(page, /^改名: customers\.tel カラム.*phone/)).toHaveAttribute("aria-checked", "false");
  await expect(row(page, /^違い: customers\.fax カラム/)).toHaveAttribute("aria-checked", "false");
  await expect(row(page, /customers\.phone/)).toHaveCount(0);
  await expect(button(page, /件を取り入れる$/)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(row(page, /^改名: client\.tel カラム.*phone/)).toHaveAttribute("aria-checked", "false");
  await expect(adoptButton(page, 1)).toBeVisible();
});

test("一覧に出していない違いと、確認済みのものは、取り入れない。件数も合わせる", async ({
  workspace,
  page,
}) => {
  await workspace.open(serializeModel(mine));
  await compareWith(
    page,
    workspace,
    later((m) => {
      Object.assign(tableOf(m, "client"), { logicalName: "お客様" });
      tableOf(m, "orders").columns.reverse();
      tableOf(m, "orders").columns.push({ name: "a", type: "text" }, { name: "b", type: "text" });
    }),
  );
  await expect(adoptButton(page, 3)).toBeVisible();
  await page.getByRole("checkbox", { name: /^説明/ }).uncheck();
  await expect(adoptButton(page, 2)).toBeVisible();
  await row(page, /orders\.b カラム/).click();
  await button(page, "確認済みにする").click();
  await expect(adoptButton(page, 1)).toBeVisible();
  await page.getByRole("checkbox", { name: /^確認済み/ }).check();
  await row(page, /^確認済み 違い: orders\.b/).click();
  await page.keyboard.press("Space");
  await expect(panel(page)).toContainText(
    "確認済みなので、取り入れられません。確認済みを取り消すと、選べます。",
  );
  await button(page, "すべて選ぶ").click();
  await adoptButton(page, 1).click();
  await expect(page.getByText("1 件を取り入れました")).toBeVisible();
  const saved = await present(workspace);
  expect(tableOf(saved, "client").logicalName).toBe("顧客");
  expect(tableOf(saved, "orders").columns.map((c) => c.name)).toEqual(["id", "a", "client_id", "memo"]);
});

test("選んだあとの編集で内容が変わったら、選び直してもらう。外したものは、外したままにする", async ({
  workspace,
  page,
}) => {
  await workspace.open(serializeModel(mine));
  await compareWith(
    page,
    workspace,
    later((m) => {
      Object.assign(tableOf(m, "orders").columns[2] ?? {}, { type: "text" });
      tableOf(m, "orders").columns.push({ name: "a", type: "text" });
    }),
  );
  const memo = row(page, /^違い: orders\.memo 型/);
  const added = row(page, /^違い: orders\.a カラム/);
  for (const r of [memo, added]) await r.locator(".check").click();
  await memo.locator(".check").click();
  await expect(adoptButton(page, 1)).toBeVisible();
  // 印を押したときも、行を押したときと同じように、図がそのテーブルを見せる
  await expect(async () => {
    const [node, side] = [await workspace.table("orders").boundingBox(), await panel(page).boundingBox()];
    expect((node?.x ?? 0) + (node?.width ?? 0)).toBeLessThan(side?.x ?? 0);
  }).toPass({ timeout: 3000 });

  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await page.getByLabel("memo の型", { exact: true }).fill("bigint");
  await page.getByLabel("memo の型", { exact: true }).press("Enter");
  await expect(memo).toHaveAccessibleName(/bigint/);
  await expect(panel(page)).toContainText("選んだあとで内容が変わった 1 件は、外しました");
  await expect(memo).toHaveAttribute("aria-checked", "false");
  await expect(added).toHaveAttribute("aria-checked", "false");
  await expect(button(page, /件を取り入れる$/)).toHaveCount(0);
  await button(page, "初めの選択に戻す").click();
  await expect(adoptButton(page, 2)).toBeVisible();
  await expect(panel(page)).not.toContainText("内容が変わった");
});

test("テーブルがあるときの取り込みでは、比べて取り入れるほうを先に勧める", async ({ workspace, page }) => {
  await workspace.open(serializeModel(mine));
  await button(page, "DB から取り込む").click();
  const dialog = page.getByRole("dialog", { name: "PostgreSQL から取り込む" });
  await expect(dialog).toContainText("今の図には 3 テーブル、1 ビューがあります");
  await expect(button(page, "置き換えて取り込む")).toBeVisible();
  await dialog.getByRole("button", { name: "今のモデルと比べて取り入れる" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "比べる" }).getByRole("radio", { name: /^DB/ }),
  ).toBeChecked();
});

test("テーブルがなければ、比べることは勧めない", async ({ workspace, page }) => {
  await workspace.open();
  await button(page, "DB から取り込む").click();
  await expect(button(page, "取り込む")).toBeVisible();
  await expect(button(page, "今のモデルと比べて取り入れる")).toHaveCount(0);
});
