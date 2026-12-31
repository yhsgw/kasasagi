// 右の欄(比べる、確認していない変更)と保存の衝突に、いろいろな内容を出す。どの言語でも同じ手順で開く。
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model, type Table } from "../../src/core/model.ts";
import type { Language } from "../../src/i18n/languages.ts";
import { translator } from "../../src/i18n/message.ts";
import { expect, type Workspace } from "./fixture.ts";

const table = (name: string, columns: string[], more: Partial<Table> = {}): Table => ({
  name,
  columns: columns.map((c) => ({ name: c, type: "integer", ...(c === "id" ? { notNull: true } : {}) })),
  ...more,
});
const key = { primaryKey: { columns: ["id"] } };
const LONG = Array.from({ length: 24 }, (_, i) => `line ${i + 1}: a long comment that explains the table`);

const before: Model = {
  ...emptyModel("shop"),
  tables: [
    table("client", ["id", "tel"], key),
    table("coupons", ["id", "rate"], key),
    table("notes", ["id"], { comment: LONG.join("\n") }),
    table("orders", ["id", "client_id", "coupon_id", "memo"], key),
  ],
  views: [{ name: "phones", sql: ["SELECT tel", "FROM client"], columns: [{ name: "tel" }] }],
  relations: [
    ["orders_client_fk", "client", "client_id"] as const,
    ["orders_coupon_fk", "coupons", "coupon_id"] as const,
  ].map(([name, parent, column]) => ({
    name,
    parent: { table: parent, columns: ["id"] },
    child: { table: "orders", columns: [column] },
    childCardinality: "0..n",
  })),
  layout: {
    orders: { x: 0, y: 0 },
    client: { x: 380, y: 0 },
    coupons: { x: 0, y: 260 },
    notes: { x: 380, y: 260 },
    phones: { x: 0, y: 420 },
  },
};

/** 改名かもしれない組、値、長い文、ビューの文、参照先のキーの違いがある */
function changed(): Model {
  const m = structuredClone(before);
  const [client, coupons, notes, orders] = m.tables as [Table, Table, Table, Table];
  client.primaryKey = { columns: ["tel"] };
  coupons.name = "vouchers";
  notes.comment = LONG.map((l) => l.replace("explains", "describes")).join("\n");
  Object.assign(orders.columns[3] ?? {}, { type: "text" });
  Object.assign(m.views[0] ?? {}, { sql: ["SELECT tel, id", "FROM client"] });
  m.relations = m.relations.filter((r) => r.name === "orders_coupon_fk");
  for (const r of m.relations) r.parent.table = "vouchers";
  const { coupons: place, ...layout } = m.layout;
  m.layout = { ...layout, ...(place && { vouchers: place }) };
  return m;
}

export const PLACES = ["compare", "review", "conflict"] as const;
export type Place = (typeof PLACES)[number];

/** 欄を出して、その全体を返す。編集欄は開いている */
export async function openPlace(
  workspace: Workspace,
  page: Page,
  place: Place,
  language: Language,
): Promise<Locator> {
  const t = translator(language);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await workspace.open(serializeModel(before));
  await page.evaluate((l) => localStorage.setItem("kasasagi.lang", l), language);
  await page.reload();
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await expect(button(t("dock.close"))).toBeVisible();
  if (place === "compare") {
    const path = join(dirname(workspace.path), "other.kasasagi.json");
    await writeFile(path, serializeModel(changed()));
    await button(t("app.compare")).click();
    const form = page.getByRole("dialog", { name: t("app.compare"), exact: true });
    await form.getByRole("radio", { name: t("compare.file"), exact: false }).check();
    await form.getByLabel(t("source.files")).setInputFiles(path);
    await form.getByRole("button", { name: t("app.compare") }).click();
  } else if (place === "review") {
    await writeFile(workspace.path, serializeModel(changed()));
    await button(t("outside.show")).click();
  } else {
    const name = page.getByLabel(t("table.logicalName"), { exact: true });
    await name.fill("mine");
    await name.press("Enter");
    await writeFile(workspace.path, serializeModel(changed()));
    await button(t("app.save")).click();
  }
  const root =
    place === "conflict"
      ? page.getByRole("dialog", { name: t("conflict.title"), exact: true })
      : page.getByRole("complementary", { name: t(place === "compare" ? "compare.result" : "review.title") });
  await expect(rowsOf(root).first()).toBeVisible();
  return root;
}

export const rowsOf = (root: Locator): Locator => root.getByRole("option");

/** 右の欄の下に出す内容 */
export const CONTENTS = ["候補", "値", "長い文", "断る理由", "一緒に選ぶ"] as const;
export type Content = (typeof CONTENTS)[number];

/** 行を選ぶ。「一緒に選ぶ」では、選ぶ印も押して、一緒に選ばれたものの知らせを出す */
export async function show(root: Locator, content: Content): Promise<void> {
  const named = (name: RegExp) => root.getByRole("option", { name }).first();
  const row = {
    候補: root.locator(".candidate"),
    値: named(/orders\.memo/),
    長い文: named(/line 1:/),
    断る理由: named(/orders\.orders_coupon_fk/),
    一緒に選ぶ: named(/orders\.orders_client_fk/),
  }[content];
  await row.click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  if (content !== "一緒に選ぶ") return;
  // 初めから選ばれているときは、外してから選ぶ
  if ((await row.getAttribute("aria-checked")) === "true") await row.locator(".check").click();
  await row.locator(".check").click();
  await expect(row).toHaveAttribute("aria-checked", "true");
}
