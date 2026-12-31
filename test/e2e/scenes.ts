// 主な画面を、どの言語でも同じ手順で開く。画面の文は、訳のファイルから引く。
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { convertModel } from "../../src/core/convert/index.ts";
import { deleteItem, renameColumn } from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Database, Model } from "../../src/core/model.ts";
import type { Language } from "../../src/i18n/languages.ts";
import { type Translator, translator } from "../../src/i18n/message.ts";
import { expect, type Workspace } from "./fixture.ts";
import { openRelation } from "./relations.ts";

export interface Scene {
  page: Page;
  workspace: Workspace;
  t: Translator;
  model: Model;
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });
/** 図のテーブルか、ビューの編集欄を開く */
const edit = ({ workspace }: Scene, name: string) =>
  workspace.table(name).click({ position: { x: 40, y: 10 } });
const fileMenu = async ({ page }: Scene, item: "open.menuOpen" | "open.menuSaveAs", t: Translator) => {
  await page.locator(".file-name").click();
  await page.getByRole("menuitem", { name: t(item) }).click();
};

/** 比べる相手。消えたもの、足したもの、改名かもしれないもの、型の違いがある */
function changed(model: Model): Model {
  const renamed = renameColumn(model, "members", "card_number", "card_no");
  const removed = deleteItem(renamed, "overdue_loans");
  const tables = removed.tables.map((x) =>
    x.name !== "books"
      ? x
      : {
          ...x,
          columns: [
            ...x.columns.map((c) => (c.name === "published_on" ? { ...c, type: "text" } : c)),
            { name: "price", type: "numeric(10,2)" },
          ],
        },
  );
  return { ...removed, tables };
}
async function compareWithFile({ page, workspace, t, model }: Scene): Promise<void> {
  const path = join(dirname(workspace.path), "other.kasasagi.json");
  await writeFile(path, serializeModel(changed(model)));
  await button(page, t("app.compare")).click();
  const form = dialog(page, t("app.compare"));
  await form.getByRole("radio", { name: t("compare.file"), exact: false }).check();
  await form.getByLabel(t("source.files")).setInputFiles(path);
  await form.getByRole("button", { name: t("app.compare") }).click();
  await expect(page.getByRole("complementary", { name: t("compare.result") })).toBeVisible();
}

/** 名前、開き方、DB の種類。省くと、例のモデルの PostgreSQL */
export const SCENES: [string, (scene: Scene) => Promise<void>, Database?][] = [
  ["01-diagram", async () => {}],
  [
    "02-table-columns",
    async (s) => {
      await edit(s, "books");
      await expect(s.page.getByLabel(s.t("table.physicalName"))).toBeVisible();
    },
  ],
  [
    "03-table-keys",
    async (s) => {
      await edit(s, "loans");
      await s.page.getByRole("tab", { name: s.t("table.keys") }).click();
    },
  ],
  [
    "04-table-relationships",
    async (s) => {
      await edit(s, "books");
      await s.page.getByRole("tab", { name: s.t("term.relationships") }).click();
    },
  ],
  [
    "05-view",
    async (s) => {
      await edit(s, "book_loan_counts");
      await expect(s.page.getByLabel(s.t("view.physicalName"))).toBeVisible();
    },
  ],
  [
    "06-relationship",
    async (s) => {
      await edit(s, "books");
      await s.page.getByRole("tab", { name: s.t("term.relationships") }).click();
      await button(s.page, s.t("table.editRelationship")).first().click();
      await expect(s.page.getByLabel(s.t("relationship.name"))).toBeVisible();
    },
  ],
  [
    "06a-relationship-notes",
    async (s) => {
      await openRelation(s.page, "book_authors_book_id_fkey");
      await s.page.getByLabel(s.t("relationship.cardinality")).selectOption("1");
      await expect(s.page.getByText(s.t("relationship.leastOne"))).toBeVisible();
      await expect(s.page.getByText(s.t("relationship.keyColumn"))).toBeVisible();
    },
  ],
  [
    "07-new-relationship",
    async ({ page, workspace, t }) => {
      await workspace.table("publishers").click({ position: { x: 40, y: 10 } });
      await workspace.table("books").click({ position: { x: 40, y: 10 }, modifiers: ["ControlOrMeta"] });
      await button(page, t("app.addRelationship")).click();
      await expect(dialog(page, t("connect.title"))).toBeVisible();
    },
  ],
  [
    "08-align",
    async ({ page, workspace }) => {
      await workspace.table("publishers").click({ position: { x: 40, y: 10 } });
      await workspace.table("books").click({ position: { x: 40, y: 10 }, modifiers: ["ControlOrMeta"] });
      await expect(page.locator(".align")).toBeVisible();
    },
  ],
  [
    "09-settings",
    async ({ page, t }) => {
      await button(page, t("app.settings")).click();
    },
  ],
  [
    "10-convert",
    async ({ page, t }) => {
      await button(page, t("app.settings")).click();
      await button(page, t("settings.convert")).click();
      await dialog(page, t("convert.title")).getByRole("combobox").selectOption("bigquery");
    },
  ],
  [
    "11-import",
    async ({ page, t }) => {
      await button(page, t("app.import")).click();
    },
  ],
  [
    "12-import-file",
    async ({ page, t }) => {
      await button(page, t("app.import")).click();
      await page.getByRole("radio", { name: t("import.fromFile") }).check();
    },
    "mysql",
  ],
  [
    "13-ddl",
    async ({ page, t }) => {
      await button(page, t("app.ddl")).click();
    },
  ],
  [
    "14-export",
    async ({ page, t }) => {
      await button(page, t("app.export")).click();
    },
  ],
  [
    "15-find",
    async ({ page, t }) => {
      await button(page, t("app.find")).click();
      await page.getByPlaceholder(t("search.hint")).fill("book");
    },
  ],
  [
    "16-shortcuts",
    async ({ page, t }) => {
      await button(page, t("app.keys")).click();
    },
  ],
  ["17-file-menu", async ({ page }) => page.locator(".file-name").click()],
  ["18-open", async (s) => fileMenu(s, "open.menuOpen", s.t)],
  ["19-save-as", async (s) => fileMenu(s, "open.menuSaveAs", s.t)],
  [
    "20-compare",
    async ({ page, t }) => {
      await button(page, t("app.compare")).click();
    },
  ],
  ["21-compare-result", compareWithFile],
  [
    "22-compare-detail",
    async (s) => {
      await compareWithFile(s);
      const list = s.page.getByRole("listbox", { name: s.t("compare.list") });
      await list.getByRole("option", { name: /published_on/ }).click();
      await expect(s.page.getByRole("region", { name: s.t("compare.chosen") })).toBeVisible();
    },
  ],
  [
    "23-compare-rename",
    async (s) => {
      await compareWithFile(s);
      const list = s.page.getByRole("listbox", { name: s.t("compare.list") });
      await list
        .getByRole("option", { name: /card_no/ })
        .first()
        .click();
    },
  ],
  [
    "24-apply",
    async (s) => {
      await compareWithFile(s);
      await button(s.page, s.t("apply.all")).click();
      await s.page.getByRole("button", { name: applyName(s.t) }).click();
      await expect(dialog(s.page, s.t("apply.confirm"))).toBeVisible();
    },
  ],
  [
    "25-conflict",
    async (s) => {
      // 編集する前に書くと、図に反映されて、衝突にならない
      await button(s.page, s.t("sidebar.addTable")).click();
      await writeFile(s.workspace.path, serializeModel(changed(s.model)));
      await button(s.page, s.t("app.save")).click();
      await expect(s.page.getByRole("region", { name: s.t("conflict.label") })).toBeVisible();
    },
  ],
  [
    "26-start",
    async ({ page, t }) => {
      await page.goto(page.url().replace(/[?#].*$/, "?open"));
      await expect(page.getByRole("heading", { name: t("open.title") })).toBeVisible();
    },
  ],
  [
    "27-open-failure",
    async ({ page, workspace, t }) => {
      await writeFile(workspace.path, '{ "format": "kasasagi", "formatVersion": 3, "tables": [{ "x": 1 }] }');
      await page.reload();
      await expect(page.getByText(t("open.failed"))).toBeVisible();
    },
  ],
  [
    "28-storage",
    async (s) => {
      await edit(s, "loans");
      await s.page.getByRole("tab", { name: s.t("term.storage") }).click();
      await expect(s.page.getByLabel(s.t("storage.partitionBy"))).toBeVisible();
    },
    "bigquery",
  ],
  [
    "29-ddl-issues",
    async ({ page, t }) => {
      await button(page, t("app.ddl")).click();
      await expect(page.getByText(t("ddl.fails"))).toBeVisible();
    },
    "bigquery",
  ],
  [
    "30-new-model",
    async (s) => {
      await fileMenu(s, "open.menuOpen", s.t);
      const popup = s.page.waitForEvent("popup");
      await s.page.getByLabel(s.t("open.newName")).fill(`new-${s.t.language}`);
      await button(s.page, s.t("open.createHere")).click();
      const created = await popup;
      await expect(dialog(created, s.t("database.title"))).toBeVisible();
      const url = created.url();
      await created.close();
      await s.page.goto(url);
      await expect(dialog(s.page, s.t("database.title"))).toBeVisible();
    },
  ],
  [
    "31-outside",
    async (s) => {
      await writeFile(s.workspace.path, serializeModel(changed(s.model)));
      const bar = s.page.getByRole("region", { name: s.t("outside.label") });
      await expect(bar).toContainText(s.t("outside.applied"));
    },
  ],
  [
    "32-outside-review",
    async (s) => {
      await writeFile(s.workspace.path, serializeModel(changed(s.model)));
      await button(s.page, s.t("outside.show")).click();
      const review = s.page.getByRole("complementary", { name: s.t("review.title") });
      await review.getByRole("option").first().click();
      await expect(review.getByRole("region", { name: s.t("compare.chosen") })).toBeVisible();
    },
  ],
  [
    "33-outside-revert",
    async (s) => {
      await writeFile(s.workspace.path, serializeModel(changed(s.model)));
      await button(s.page, s.t("outside.show")).click();
      await button(s.page, s.t("apply.all")).click();
      const chosen = s.t("revert.chosen", { count: 7 }).replace("7", "\\d+");
      await s.page.getByRole("button", { name: new RegExp(`^${chosen}$`) }).click();
      await expect(dialog(s.page, s.t("revert.confirm"))).toBeVisible();
    },
  ],
];

/** 「選んだ 5 件を取り入れる」の、数を問わない名前 */
export const applyName = (t: Translator) =>
  new RegExp(`^${t("apply.chosen", { count: 7 }).replace("7", "\\d+")}$`);

/** その言語で開き直し、画面を出す */
export async function openScene(
  scene: Omit<Scene, "t">,
  language: Language,
  open: (scene: Scene) => Promise<void>,
  /** モデルを開いたときの URL */
  home: string,
): Promise<Translator> {
  const { page, workspace, model } = scene;
  const t = translator(language);
  await writeFile(workspace.path, serializeModel(model));
  await page.evaluate((l) => localStorage.setItem("kasasagi.lang", l), language);
  await page.goto(home);
  await expect(workspace.table("books")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", language);
  await open({ ...scene, t });
  return t;
}

/** 英語の例のモデル。横に、開く画面に並ぶファイルも作る */
export async function prepare(workspace: Workspace, text: string, database?: Database): Promise<Model> {
  const folder = dirname(workspace.path);
  const model = parseModel(text);
  await mkdir(join(folder, "archive"));
  await writeFile(join(folder, "billing.kasasagi.json"), text);
  return database === undefined ? model : convertModel(model, database).model;
}
