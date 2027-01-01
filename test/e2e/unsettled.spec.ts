// 打ちかけの文字と、断られた文字の扱い。保存、ほかの変更の反映、「元に戻す」が、どの欄の何を見て決まるかを確かめる。
// 欄がなくなったあとに判断だけが残ると、保存も反映もできないままになる。
import { writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { translator } from "../../src/i18n/message.ts";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const status = (page: Page) => page.getByTestId("status");
const notice = (page: Page) => page.locator(".notice");
const bar = (page: Page) => page.getByRole("region", { name: "ファイルの変更" });
const rejected = (page: Page) => page.locator("[data-rejected]");
const save = (page: Page) => page.keyboard.press("ControlOrMeta+s");

async function select(workspace: Workspace, name: string): Promise<void> {
  await workspace.table(name).click({ position: { x: 40, y: 10 } });
  await expect(field(workspace.page, "テーブルの物理名")).toHaveValue(name);
}
/** 使えない文字を打って、欄を離れる */
async function reject(page: Page, label: string, value: string): Promise<void> {
  const count = await rejected(page).count();
  await field(page, label).fill(value);
  await page.keyboard.press("Tab");
  await expect(rejected(page)).toHaveCount(count + 1);
}
/** 保存でき、そのあとにほかで変わったファイルも反映される */
async function savesAndReflects(workspace: Workspace, page: Page): Promise<void> {
  await expect(rejected(page)).toHaveCount(0);
  await save(page);
  await expect(notice(page)).toContainText("保存しました");
  await expect(status(page)).toHaveText("保存済み");
  await writeFile(workspace.path, (await workspace.read()).replace("合計金額", "ほかの人の金額"));
  await expect(workspace.table("orders")).toContainText("ほかの人の金額", { timeout: 15_000 });
  await expect(status(page)).toHaveText("保存済み");
}

test.describe("断られた文字の欄がなくなったら、保存でき、ほかの変更も反映する", () => {
  // 画面がたずねる間隔を待つので、混んだ環境では時間がかかる
  test.beforeEach(() => test.slow());

  /** 最後は、断られる欄。なければ email の物理名 */
  const ways: [string, (workspace: Workspace, page: Page) => Promise<void>, string?][] = [
    ["別のテーブルを選ぶ", (workspace) => select(workspace, "orders")],
    ["行を削除する", async (_, page) => button(page, "email の行を削除").click()],
    // 行は位置で決まるので、行が 1 つ減ってなくなるのは、末尾にある入力用の空の行の欄
    [
      "上の行を削除して、末尾の空の行の欄がなくなる",
      async (_, page) => button(page, "email の行を削除").click(),
      "新しいカラムの物理名",
    ],
    ["テーブルを削除する", async (_, page) => button(page, "テーブルを削除").click()],
    ["編集欄を閉じる", async (_, page) => button(page, "編集欄を閉じる").click()],
  ];
  for (const [title, leave, label = "email の物理名"] of ways) {
    test(title, async ({ workspace, page }) => {
      await workspace.open(exampleText);
      await select(workspace, "customers");
      await reject(page, label, "id");
      await save(page);
      await expect(notice(page)).toContainText("保存していません。カラム「id」は、すでにあります");
      await leave(workspace, page);
      await savesAndReflects(workspace, page);
    });
  }

  test("モデルの設定を閉じる", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await button(page, "モデルの設定").click();
    await reject(page, "型ドメイン 金額 の名前", "");
    await save(page);
    await expect(notice(page)).toContainText("保存していません。");
    await page.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
    await savesAndReflects(workspace, page);
  });

  test("DB の種類が変わったファイルを開き直す", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    await reject(page, "email の物理名", "id");
    const other = exampleText
      .replace('"formatVersion": 1', '"formatVersion": 2')
      .replace('"postgresql"', '"mysql"')
      .replace(/^ {2}"schema".*\n/m, "")
      .replaceAll("timestamptz", "datetime")
      .replace(', "default": "now()"', "")
      .replaceAll(', "identity": "always"', "");
    await writeFile(workspace.path, other);
    await bar(page).getByRole("button", { name: "開き直す" }).click({ timeout: 15_000 });
    await expect(page.locator(".toolbar .database")).toHaveText("MySQL");
    await savesAndReflects(workspace, page);
  });

  test("元に戻して値が変わり、打った文字が捨てられる", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    await field(page, "email の物理名").fill("mail");
    await page.keyboard.press("Enter");
    await reject(page, "mail の物理名", "id");
    await button(page, "元に戻す").click();
    await expect(field(page, "email の物理名")).toHaveValue("email");
    await savesAndReflects(workspace, page);
  });
});

for (const [title, order] of [
  ["上の欄から", ["id", "email"]],
  ["下の欄から", ["email", "id"]],
] as const) {
  test(`断られた欄が 2 つあれば、保存で、画面の並びで先の欄に戻る: ${title}断られたとき`, async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    for (const name of order) await reject(page, `${name} の物理名`, name === "id" ? "email" : "id");
    await save(page);
    await expect(notice(page)).toContainText("保存していません。カラム「email」は、すでにあります");
    await expect(field(page, "id の物理名")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(rejected(page)).toHaveCount(1);
    await save(page);
    await expect(notice(page)).toContainText("保存していません。カラム「id」は、すでにあります");
    await expect(field(page, "email の物理名")).toBeFocused();
    expect(await workspace.read()).toBe(exampleText);
    await page.keyboard.press("Escape");
    await expect(rejected(page)).toHaveCount(0);
    await save(page);
    await expect(notice(page)).toContainText("保存しました");
  });
}

test("断られた理由は、保存したときに選んでいる言語で出る", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await select(workspace, "customers");
  await reject(page, "email の物理名", "id");
  await page.getByRole("combobox", { name: "Language / 言語" }).selectOption("en");
  const email = field(page, translator("en")("columns.of.physicalName", { column: "email" }));
  await expect(email).toHaveValue("id");
  const reason = (await rejected(page).getAttribute("data-rejected")) ?? "";
  expect(reason).not.toMatch(/[ぁ-ん]/);
  await save(page);
  await expect(notice(page)).toContainText(`Not saved. ${reason}`);
  await expect(email).toBeFocused();
});

test.describe("Ctrl+Z が、欄の文字とモデルのどちらに効くか", () => {
  const undo = (page: Page) => page.keyboard.press("ControlOrMeta+z");
  /** 注文の論理名を変える */
  async function edit(workspace: Workspace, page: Page): Promise<void> {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await field(page, "テーブルの論理名").fill("受注");
    await page.keyboard.press("Enter");
    await expect(workspace.table("orders")).toContainText("受注");
  }

  test("断られた文字の欄では、文字だけに効く", async ({ workspace, page }) => {
    await edit(workspace, page);
    const name = field(page, "total の物理名");
    await name.click();
    await name.press("End");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("id");
    await page.keyboard.press("Enter");
    await expect(rejected(page)).toHaveCount(1);
    await expect(name).toBeFocused();
    await undo(page);
    await expect(name).not.toHaveValue("id");
    await expect(workspace.table("orders")).toContainText("受注");
  });

  test("検索の欄では、文字があれば文字だけに、なければモデルに効く", async ({ workspace, page }) => {
    await edit(workspace, page);
    const find = field(page, "テーブルを探す");
    await find.click();
    await page.keyboard.insertText("ord");
    await undo(page);
    await expect(find).toHaveValue("");
    await expect(workspace.table("orders")).toContainText("受注");
    await undo(page);
    await expect(workspace.table("orders")).toContainText("注文");
    await expect(status(page)).toHaveText("保存済み");
  });

  test("読み取ったカラムの名前の欄では、文字だけに効く", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await button(page, "ビューを追加").click();
    await field(page, "SELECT 文").fill("SELECT 1 AS a");
    await page.keyboard.press("ControlOrMeta+Enter");
    await button(page, "SELECT 文から読み取る").click();
    const name = page.getByRole("dialog").getByRole("textbox").first();
    await name.click();
    await name.press("End");
    await page.keyboard.type("x");
    await expect(name).toHaveValue("ax");
    await undo(page);
    await expect(name).toHaveValue("a");
    await undo(page);
    await expect(name).toHaveValue("a");
    await button(page, "この内容にする").click();
    await expect(field(page, "a の物理名")).toHaveValue("a");
    await expect(field(page, "SELECT 文")).toHaveValue("SELECT 1 AS a");
  });

  test("DB を選ぶ画面では、選んだものが変わらない", async ({ workspace, page }) => {
    await workspace.open(undefined, {}, []);
    const mysql = page.getByRole("radio", { name: "MySQL" });
    await mysql.check();
    await undo(page);
    await expect(mysql).toBeChecked();
    await expect(mysql).toBeFocused();
    await button(page, "始める").click();
    await expect(page.locator(".toolbar .database")).toHaveText("MySQL");
  });
});

test("検索の欄に文字が残っていても、保存でき、ほかの変更も反映する", async ({ workspace, page }) => {
  test.slow();
  await workspace.open(exampleText);
  await select(workspace, "orders");
  const find = field(page, "テーブルを探す");
  await find.fill("ord");
  await savesAndReflects(workspace, page);
  await expect(find).toHaveValue("ord");
  await expect(find).toBeFocused();
});
