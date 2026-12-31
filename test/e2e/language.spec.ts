// 画面の言語の決まり方と、切り替え。切り替えても編集が消えず、言語によらず同じファイルができること。
import { readFile, writeFile } from "node:fs/promises";
import type { Browser, Page } from "@playwright/test";
import { parseModel } from "../../src/core/file.ts";
import type { Language } from "../../src/i18n/languages.ts";
import { translator } from "../../src/i18n/message.ts";
import { JAPANESE } from "../japanese.ts";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

const english = await readFile("examples/en/library-views.kasasagi.json", "utf8");
const select = (page: Page) => page.getByRole("combobox", { name: "Language / 言語" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const lang = (page: Page) => page.locator("html").getAttribute("lang");
const status = (page: Page) => page.getByTestId("status");

/** ブラウザの言語を変えて開く */
async function openIn(browser: Browser, url: string, languages: string[]): Promise<Page> {
  const context = await browser.newContext({ locale: languages[0] ?? "en-US" });
  await context.addInitScript((list) => {
    Object.defineProperty(navigator, "languages", { get: () => list });
  }, languages);
  const page = await context.newPage();
  await page.goto(url);
  await expect(select(page)).toBeVisible();
  return page;
}

test("ブラウザの言語の一覧から、対応しているものを選ぶ。なければ英語", async ({
  workspace,
  page,
  browser,
}) => {
  // ブラウザを 3 回開き直すので、混んだ環境では時間がかかる
  test.slow();
  await workspace.open(exampleText);
  // モデルを読み終える前にサーバーを止めると、その要求が途中で切れる
  await expect(status(page)).toHaveText("保存済み");
  // ふだんのテストは、日本語のブラウザで動かしている
  expect(await lang(page)).toBe("ja");
  const url = await workspace.restart();
  for (const [languages, expected] of [
    [["en-US", "ja"], "en"],
    [["qaa-QA", "ja-JP", "en"], "ja"],
    [["qaa-QA"], "en"],
  ] as const) {
    const other = await openIn(browser, url, [...languages]);
    expect(await lang(other), languages.join()).toBe(expected);
    await expect(select(other)).toHaveValue(expected);
    await expect(button(other, translator(expected)("app.save"))).toBeVisible();
    // 選んだ言語は、ブラウザの言語より先。読み直しても残る
    const chosen = expected === "ja" ? "en" : "ja";
    await select(other).selectOption(chosen);
    expect(await lang(other)).toBe(chosen);
    await other.reload();
    await expect(button(other, translator(chosen)("app.save"))).toBeVisible();
    expect(await lang(other)).toBe(chosen);
    await other.context().close();
  }
});

test("覚えた値が壊れていれば、ブラウザの言語に合わせる。最初の画面でも選べる", async ({
  workspace,
  page,
}) => {
  await workspace.open(exampleText);
  for (const broken of ["qaa", "", "<b>", "__proto__"]) {
    await page.evaluate((v) => localStorage.setItem("kasasagi.lang", v), broken);
    await page.reload();
    await expect(select(page)).toHaveValue("ja");
  }
  await page.goto(page.url().replace(/[?#].*$/, "?open"));
  await page.getByLabel("新しいモデルの名前").fill("書きかけ");
  await select(page).selectOption("en");
  await expect(page.getByRole("heading", { name: "Open a model" })).toBeVisible();
  await expect(page.getByLabel("New model name")).toHaveValue("書きかけ");
  await expect(page).toHaveTitle("Open a model - kasasagi");
});

test("切り替えても、編集、元に戻す、開いている欄、比べた結果、打ちかけの文字が残る", async ({
  workspace,
  page,
}) => {
  await workspace.open(exampleText);
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await page.getByLabel("テーブルの論理名").fill("受注");
  await page.getByLabel("テーブルの論理名").press("Enter");
  await expect(status(page)).toHaveText("未保存の変更あり");
  await button(page, "比べる").click();
  const dialog = page.getByRole("dialog", { name: "比べる" });
  await dialog.getByRole("button", { name: "比べる" }).click();
  const rows = page.getByRole("listbox").getByRole("option");
  await expect(rows).toHaveCount(1);
  // まだ確定していない文字と、一覧の絞り込み
  await page.getByLabel("テーブルを探す").fill("ord");
  await page.getByLabel("テーブルの物理名").fill("orders_draft");
  const view = await page.locator(".react-flow__viewport").getAttribute("style");

  await select(page).selectOption("en");
  await expect(status(page)).toHaveText("Unsaved changes");
  expect(await lang(page)).toBe("en");
  await expect(page.getByLabel(translator("en")("table.logicalName"), { exact: true })).toHaveValue("受注");
  await expect(page.getByLabel(translator("en")("sidebar.find"))).toHaveValue("ord");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("logical name");
  expect(await page.locator(".react-flow__viewport").getAttribute("style")).toBe(view);
  expect(await workspace.read()).toBe(exampleText);

  await select(page).selectOption("ja");
  await expect(status(page)).toHaveText("未保存の変更あり");
  await select(page).selectOption("en");
  while (await button(page, "Undo").isEnabled()) await button(page, "Undo").click();
  await expect(status(page)).toHaveText("Saved");
  await expect(workspace.table("orders")).toContainText("注文");
  await button(page, "Redo").click();
  await expect(workspace.table("orders")).toContainText("受注");
});

test("2 つのタブで言語が違っても、混ざらない。サーバーからの理由も、タブごとの言語で出る", async ({
  workspace,
  page,
}) => {
  await workspace.open(exampleText);
  await select(page).selectOption("en");
  const other = await page.context().newPage();
  const url = await workspace.restart();
  await other.goto(url);
  await expect(button(other, "Save")).toBeVisible();
  await select(other).selectOption("ja");
  await expect(button(other, "保存")).toBeVisible();
  // もう一方は、読み直すまで変わらない
  await expect(button(page, "Save")).toBeVisible();
  expect(await lang(page)).toBe("en");

  // 同じ失敗を、それぞれの言語で知らせる
  await writeFile(workspace.path, "{");
  await other.reload();
  await expect(other.getByText("ファイルを開けませんでした")).toBeVisible();
  // あとから選んだほうが、次に読み込むときの言語になる
  await select(page).selectOption("ja");
  await select(page).selectOption("en");
  await page.goto("about:blank");
  await page.goto(url);
  await expect(page.getByText("Couldn't open the file")).toBeVisible();
  const text = await page.locator("main").innerText();
  expect(text).not.toMatch(JAPANESE);
});

/** 同じ操作を、その言語の画面でする。保存したファイルと、できた DDL を返す */
async function work(workspace: Workspace, page: Page, language: Language) {
  const t = translator(language);
  const at = (name: string) => page.getByLabel(name, { exact: true });
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true });
  await writeFile(workspace.path, english);
  await page.evaluate((l) => localStorage.setItem("kasasagi.lang", l), language);
  await page.reload();
  await expect(button(page, t("app.save"))).toBeVisible();

  // テーブルを足し、名前とカラムを付ける
  await button(page, t("sidebar.addTable")).click();
  await at(t("table.physicalName")).fill("fines");
  await page.keyboard.press("Enter");
  await expect(workspace.table("fines")).toBeVisible();
  await at(t("table.logicalName")).fill("Fines");
  await page.keyboard.press("Enter");
  await at(t("columns.new.physicalName")).fill("amount");
  await at(t("columns.new.type")).fill("integer");
  await page.keyboard.press("Enter");
  await expect(at(t("columns.of.physicalName", { column: "amount" }))).toHaveValue("amount");

  // リレーション
  await button(page, t("app.addRelationship")).click();
  const relation = dialog(t("connect.title"));
  await relation.getByLabel(t("connect.parent")).selectOption("members");
  await relation.getByLabel(t("connect.child")).selectOption("fines");
  await relation.getByRole("button", { name: t("connect.create"), exact: true }).click();
  await expect(relation).toHaveCount(0);

  // 型ドメイン
  await button(page, t("app.settings")).click();
  await at(t("settings.newName")).fill("Money");
  await at(t("settings.newType")).fill("numeric(12,2)");
  await button(page, t("settings.addDomain")).click();
  await expect(at(t("settings.nameOf", { name: "Money" }))).toBeVisible();
  await dialog(t("app.settings"))
    .getByRole("button", { name: t("common.close") })
    .click();

  // 探して、消して、戻す
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(t("search.hint")).fill("copies");
  await page.keyboard.press("Enter");
  await expect(dialog(t("search.title"))).toHaveCount(0);
  await button(page, t("common.undo")).click();
  await button(page, t("app.redo")).click();

  // 並べ直す
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await button(page, t("app.arrange")).click();
  await expect(status(page)).toHaveText(t("app.unsaved"));

  await button(page, t("app.ddl")).click();
  const ddl = await dialog(t("ddl.title", { database: "PostgreSQL" }))
    .getByRole("textbox")
    .inputValue();
  await page.keyboard.press("Escape");
  await button(page, t("app.save")).click();
  await expect(status(page)).toHaveText(t("app.saved"));
  return { ddl, saved: await workspace.read() };
}

test("同じ操作をすると、どの言語でも、同じファイルと DDL になる", async ({ workspace, page }) => {
  // ひと続きの操作を 2 回するので、混んだ環境では時間がかかる
  test.slow();
  await workspace.open(english);
  const ja = await work(workspace, page, "ja");
  const en = await work(workspace, page, "en");
  expect(en).toEqual(ja);
  const { tables, relations, domains } = parseModel(en.saved);
  expect(tables.find((x) => x.name === "fines")?.columns.map((c) => c.name)).toContain("amount");
  expect(relations.some((r) => r.child.table === "fines")).toBe(true);
  expect(domains.some((d) => d.name === "Money")).toBe(true);
  expect(ja.saved).not.toBe(english);
  expect(en.ddl).not.toMatch(JAPANESE);
});
