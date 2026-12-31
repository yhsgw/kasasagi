// 新しく作る、別名で保存、最近使ったファイル、左上のメニュー。
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { PACKAGED, recentIn } from "../program.ts";
import { exampleText, expect, interceptLater, test, type Workspace } from "./fixture.ts";

async function home(workspace: Workspace): Promise<(name: string) => string> {
  const root = join(dirname(workspace.path), "home");
  const at = (name: string) => join(root, name);
  for (const name of ["a/shop", "a/billing", "b/other"]) {
    await mkdir(dirname(at(name)), { recursive: true });
    await writeFile(at(`${name}.kasasagi.json`), exampleText);
  }
  await mkdir(at("empty"));
  return at;
}
const begin = async (page: Page, workspace: Workspace, at: (name: string) => string, ...names: string[]) => {
  workspace.targets = names.map(at);
  await page.goto(await workspace.start({ HOME: at("") }, []));
};
const orders = (page: Page) => page.locator('.react-flow__node[data-id="orders"]');
const status = (page: Page) => page.getByTestId("status");
const fileName = (page: Page) => page.locator(".file-name strong");
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });
const menu = (page: Page) => page.getByRole("menu", { name: "ファイル" });
const nameField = (page: Page) => page.getByLabel(/^新しい(モデル|ファイル)の名前$/);
const create = (page: Page) => page.getByRole("button", { name: "ここに作る" });
const saveAs = (page: Page) => page.getByRole("button", { name: "ここに保存して開く" });

async function edit(page: Page, name = "受注"): Promise<void> {
  await orders(page).click({ position: { x: 40, y: 10 } });
  await page.getByLabel("テーブルの論理名").fill(name);
  await page.getByLabel("テーブルの論理名").blur();
  await expect(status(page)).toHaveText("未保存の変更あり");
}
const pick = async (page: Page, item: string | RegExp) => {
  await page.locator(".file-name").click();
  await menu(page).getByRole("menuitem", { name: item }).click();
};

test("起動直後の画面で、名前を付けて作る。保存するまで、ファイルはできない", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "empty");
  await expect(page.getByText("このフォルダに、モデルはありません")).toBeVisible();
  await expect(nameField(page)).toBeFocused();
  // 使えない名前は、その場で理由を出し、打った名前を残す
  for (const [name, reason] of [
    ["", "入力してください"],
    ["a/b", "使えません"],
    ["con", "Windows"],
  ] as const) {
    await nameField(page).fill(name);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toContainText(reason);
    await expect(nameField(page)).toHaveValue(name);
    await expect(nameField(page)).toBeFocused();
  }
  // 名前の欄での Backspace と矢印は、文字の編集に使う
  await nameField(page).fill("myappx");
  await page.keyboard.press("Backspace");
  await expect(nameField(page)).toHaveValue("myapp");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Enter");

  await dialog(page, "どの DB のモデルを作りますか").getByRole("button", { name: "始める" }).click();
  await expect(fileName(page)).toHaveText("myapp.kasasagi.json");
  expect(context.pages()).toHaveLength(1);
  await expect(status(page)).toHaveText("新規(未保存)");
  expect(await readdir(at("empty"))).toEqual([]);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(status(page)).toHaveText("保存済み");
  expect(await readdir(at("empty"))).toEqual(["myapp.kasasagi.json"]);
});

test("編集中に新しく作ると、別のタブで開く。同じ名前は断り、同じ名前をもう一度選ぶとそのタブへ移る", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await edit(page);
  await page.keyboard.press("ControlOrMeta+o");
  await nameField(page).fill("BILLING");
  await create(page).click();
  await expect(page.getByRole("alert")).toContainText("同じ名前のファイルがあります: billing.kasasagi.json");
  // 失敗しても、空のタブを残さない
  await expect.poll(() => context.pages().length).toBe(1);

  await nameField(page).fill("new");
  const [made] = await Promise.all([context.waitForEvent("page"), create(page).click()]);
  await made.getByRole("button", { name: "始める" }).click();
  await expect(fileName(made)).toHaveText("new.kasasagi.json");
  await expect(made).toHaveURL(/\/\?model=[\w-]{22}$/);
  await expect(dialog(page, "モデルを開く")).toHaveCount(0);
  await expect(status(page)).toHaveText("未保存の変更あり");

  await page.keyboard.press("ControlOrMeta+o");
  await nameField(page).fill("new.kasasagi.json");
  await create(page).click();
  await expect(dialog(page, "モデルを開く")).toHaveCount(0);
  await expect.poll(() => context.pages().length).toBe(2);
  await expect(fileName(made)).toHaveText("new.kasasagi.json");
});

test("別名で保存すると、編集も含めて別のタブで開く。元のタブは、元のファイルと編集のまま", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await edit(page);
  await pick(page, "別名で保存…");
  await expect(nameField(page)).toHaveValue("shop-2");
  await expect(nameField(page)).toBeFocused();
  // 今ある名前は見えるが、開くためのものではない
  await expect(dialog(page, "別名で保存").getByText("billing.kasasagi.json")).toBeVisible();
  await expect(dialog(page, "別名で保存").getByRole("link")).toHaveCount(0);
  await nameField(page).fill("billing");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("同じ名前のファイルがあります");
  await expect.poll(() => context.pages().length).toBe(1);
  expect(await readFile(at("a/billing.kasasagi.json"), "utf8")).toBe(exampleText);

  // フォルダを移っても、打った名前は残る
  await nameField(page).fill("copy");
  await page.getByRole("button", { name: "上のフォルダ" }).click();
  await page.getByRole("button", { name: "b/" }).click();
  await expect(page.getByRole("heading", { name: "~/b" })).toBeVisible();
  await expect(nameField(page)).toHaveValue("copy");
  const [other] = await Promise.all([context.waitForEvent("page"), saveAs(page).click()]);
  await expect(fileName(other)).toHaveText("copy.kasasagi.json");
  await expect(status(other)).toHaveText("保存済み");
  expect(await readFile(at("b/copy.kasasagi.json"), "utf8")).toContain('"受注"');

  await expect(
    page.getByText("このタブは shop.kasasagi.json のままです。編集は、まだこのファイルに"),
  ).toBeVisible();
  await expect(status(page)).toHaveText("未保存の変更あり");
  await expect(fileName(page)).toHaveText("shop.kasasagi.json");
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toBe(exampleText);
  // 2 つのタブは、別々のファイルに保存する
  await edit(other, "発注");
  await other.keyboard.press("ControlOrMeta+s");
  await expect(status(other)).toHaveText("保存済み");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(status(page)).toHaveText("保存済み");
  expect(await readFile(at("b/copy.kasasagi.json"), "utf8")).toContain('"発注"');
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toContain('"受注"');
});

test("保存に時間がかかっても、新しいタブが止められない。止められたら、保存したことと、開くリンクを出す", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  const creating = await interceptLater(page, "POST", /\/api\/create$/);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  // ブラウザが、押した操作と結び付けるのは 5 秒ほどまで
  creating.start(async (route) => {
    await new Promise((r) => setTimeout(r, 5500));
    await route.continue();
  });
  await pick(page, "別名で保存…");
  const [other] = await Promise.all([context.waitForEvent("page"), saveAs(page).click()]);
  await creating.caught();
  await expect(fileName(other)).toHaveText("shop-2.kasasagi.json", { timeout: 12_000 });
  creating.stop();

  await page.evaluate(() => {
    window.open = () => null;
  });
  await pick(page, "別名で保存…");
  await nameField(page).fill("three");
  await saveAs(page).click();
  await expect(page.getByText("three.kasasagi.json に保存しました。", { exact: true })).toBeVisible();
  const [third] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("link", { name: "ここを押して開いてください" }).click(),
  ]);
  await expect(fileName(third)).toHaveText("three.kasasagi.json");
});

test("ほかで変更されたときに、別名で保存すると、どちらも残る", async ({ page, workspace, context }) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await edit(page);
  const theirs = exampleText.replace("注文日時", "ほかの編集");
  await writeFile(at("a/shop.kasasagi.json"), theirs);
  await page.keyboard.press("ControlOrMeta+s");
  const conflict = dialog(page, "ファイルが他で変更されています");
  await conflict.getByRole("button", { name: "こちらの内容を別名で保存する…" }).click();
  await nameField(page).fill("mine");
  const [other] = await Promise.all([context.waitForEvent("page"), saveAs(page).click()]);
  await expect(fileName(other)).toHaveText("mine.kasasagi.json");
  expect(await readFile(at("a/mine.kasasagi.json"), "utf8")).toContain('"受注"');
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toBe(theirs);
  await expect(status(page)).toHaveText("未保存の変更あり");

  // なくなっていたときも同じ
  await rename(at("a/shop.kasasagi.json"), at("a/moved.kasasagi.json"));
  await page.keyboard.press("ControlOrMeta+s");
  await expect(conflict).toContainText("ファイルがなくなっています");
  await conflict.getByRole("button", { name: "こちらの内容を別名で保存する…" }).click();
  await nameField(page).fill("mine2");
  await Promise.all([context.waitForEvent("page"), saveAs(page).click()]);
  await expect.poll(() => readdir(at("a"))).toContain("mine2.kasasagi.json");
});

test("名前を付けてから保存するまでに同じ名前のファイルができたら、上書きせず、別名で残せる", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  const creating = await interceptLater(page, "POST", /\/api\/create$/);
  await begin(page, workspace, at, "empty");
  await nameField(page).fill("new");
  await create(page).click();
  await page.getByRole("button", { name: "始める" }).click();
  await page.getByRole("button", { name: "テーブルを追加" }).click();
  await writeFile(at("empty/new.kasasagi.json"), exampleText);
  await page.keyboard.press("ControlOrMeta+s");
  const conflict = dialog(page, "ファイルが他で変更されています");
  await expect(conflict.getByRole("option")).not.toHaveCount(0);
  expect(await readFile(at("empty/new.kasasagi.json"), "utf8")).toBe(exampleText);

  // 別名で保存でも、確かめてから書くまでの間にできたものを上書きしない
  await page.getByRole("button", { name: "こちらの内容を別名で保存する…" }).click();
  creating.start(async (route) => {
    const response = await route.fetch();
    await writeFile(at("empty/taken.kasasagi.json"), exampleText);
    await route.fulfill({ response });
  });
  await nameField(page).fill("taken");
  await saveAs(page).click();
  await creating.caught();
  await expect(page.getByRole("alert")).toContainText("先に作られています: taken.kasasagi.json");
  await expect.poll(() => context.pages().length).toBe(1);
  expect(await readFile(at("empty/taken.kasasagi.json"), "utf8")).toBe(exampleText);
  await expect(nameField(page)).toHaveValue("taken");
});

test("書けないフォルダでは作れないことが分かる。保存に失敗しても、編集が残り、別の場所に残せる", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await edit(page);
  await chmod(at("a"), 0o555);
  try {
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByText("保存できませんでした")).toContainText("「別名で保存」で別の場所に残す");
    await expect(status(page)).toHaveText("未保存の変更あり");
    await pick(page, "別名で保存…");
    await expect(page.getByText("このフォルダには書き込めないので")).toBeVisible();
    await expect(nameField(page)).toHaveCount(0);
    await page.getByRole("button", { name: "上のフォルダ" }).click();
    await page.getByRole("button", { name: "b/" }).click();
    const [other] = await Promise.all([context.waitForEvent("page"), saveAs(page).click()]);
    await expect(fileName(other)).toHaveText("shop-2.kasasagi.json");
  } finally {
    await chmod(at("a"), 0o755);
  }
  expect(await readFile(at("b/shop-2.kasasagi.json"), "utf8")).toContain('"受注"');
});

test("別の DB の下書きを、隣に保存して開ける", async ({ page, workspace, context }) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await page.getByRole("button", { name: "モデルの設定" }).click();
  await page.getByRole("button", { name: "別の DB の下書きを作る…" }).click();
  await page.getByRole("button", { name: "MySQL の下書きを保存して開く…" }).click();
  await expect(nameField(page)).toHaveValue("shop.mysql");
  const [draft] = await Promise.all([context.waitForEvent("page"), saveAs(page).click()]);
  await expect(draft.locator(".toolbar .database")).toHaveText("MySQL");
  await expect(fileName(draft)).toHaveText("shop.mysql.kasasagi.json");
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toBe(exampleText);
});

test("最近使ったファイルから、起動し直したあとも開ける。範囲の外となくなったものは出ない。消せる", async ({
  page,
  workspace,
  context,
}) => {
  // 何度も開き直し、サーバーも起動し直すので、混んだ環境では時間がかかる
  test.slow();
  const at = await home(workspace);
  const outside = workspace.path;
  await writeFile(outside, exampleText);
  workspace.targets = [at("a/billing.kasasagi.json"), at("b/other.kasasagi.json"), outside];
  await page.goto(await workspace.start({ HOME: at("") }, []));
  // まだ何も開いていなければ、欄を出さない
  await expect(page.getByRole("region", { name: "渡したもの" })).toBeVisible();
  const recent = page.getByRole("region", { name: "最近使ったファイル" });
  await expect(recent).toHaveCount(0);
  for (const name of [/billing/, /other/, /shop/]) {
    const tab = await context.newPage();
    await tab.goto(page.url());
    await tab.getByRole("region", { name: "渡したもの" }).getByRole("link", { name }).click();
    await expect(orders(tab)).toBeVisible();
    await tab.close();
  }
  await rm(at("b/other.kasasagi.json"));

  workspace.targets = [at("a")];
  await page.goto(await workspace.restart({ HOME: at("") }));
  await expect(recent.getByRole("link")).toHaveText([/^billing\.kasasagi\.json\s*~\/a$/]);
  await recent.getByRole("link").click();
  await expect(fileName(page)).toHaveText("billing.kasasagi.json");
  await expect(orders(page)).toBeVisible();

  // メニューには、このタブのモデルは出さない
  await page.locator(".file-name").click();
  await expect(menu(page)).toContainText("今開けるものは、ほかにありません");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+o");
  const [shop] = await Promise.all([
    context.waitForEvent("page"),
    dialog(page, "モデルを開く").getByRole("link", { name: /^shop/ }).click(),
  ]);
  await expect(orders(shop)).toBeVisible();
  await page.locator(".file-name").click();
  // 開いているモデルなら、そのタブへ移る
  await menu(page).getByRole("menuitem", { name: /^shop/ }).click();
  await expect(menu(page)).toHaveCount(0);
  expect(context.pages()).toHaveLength(2);

  await page.locator(".file-name").click();
  await menu(page).getByRole("menuitem", { name: "一覧を消す" }).click();
  await expect(menu(page).getByText("最近使ったファイル")).toHaveCount(0);
  await expect(menu(page).getByRole("menuitem", { name: /^開く/ })).toBeFocused();
  const state = process.platform === "darwin" ? at("") : join(dirname(workspace.path), "../state");
  expect(await readdir(dirname(recentIn(state).path))).toEqual([]);
  // 場所は、ブラウザに残さない
  const kept = await page.evaluate(() => JSON.stringify([location.href, { ...localStorage }]));
  expect(kept).not.toContain("home");
});

test("コンテナ版と同じ形では、最近使ったファイルを残さず、出さない", async ({ page, workspace }) => {
  test.skip(PACKAGED, "コンテナ用の指定は、パッケージでは受け取らない");
  const at = await home(workspace);
  workspace.targets = [at("a/shop.kasasagi.json")];
  await page.goto(await workspace.start({}, ["--prefix", dirname(workspace.path)]));
  await expect(orders(page)).toBeVisible();
  // 最近使ったファイルがないという答えは、画面に出ない。届く前に見ると、必ず合格してしまう
  const answered = page.waitForResponse(/\/api\/recent$/);
  await page.locator(".file-name").click();
  await answered;
  await expect(menu(page).getByRole("menuitem")).toHaveText([/^開く、新しく作る/, "別名で保存…"]);
  await expect(readdir(join(dirname(workspace.path), "../state"))).rejects.toThrow("ENOENT");
});

test("メニューは、キーでも、押し直しても、外を押しても閉じる", async ({ page, workspace }) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  const button = page.locator(".file-name");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(menu(page).getByRole("menuitem", { name: /^開く/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu(page).getByRole("menuitem", { name: "別名で保存…" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await expect(menu(page)).toBeVisible();
  await button.click();
  await expect(menu(page)).toHaveCount(0);
  await button.click();
  await page.getByLabel("名前の表示").focus();
  await page.locator(".react-flow__pane").click({ position: { x: 700, y: 500 } });
  await expect(menu(page)).toHaveCount(0);
  await expect(button).not.toBeFocused();
  // メニューからキーで開いても、閉じるとボタンに戻る
  await button.click();
  await page.keyboard.press("ControlOrMeta+o");
  await expect(dialog(page, "モデルを開く")).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
});

test("別のフォルダで起動し直され、元の場所に保存できなくなっても、今開ける場所に別名で残せる", async ({
  page,
  workspace,
  context,
}) => {
  // サーバーを起動し直しながら、いくつものタブを開くので、混んだ環境では時間がかかる
  test.slow();
  test.skip(PACKAGED, "コンテナ用の指定は、パッケージでは受け取らない");
  const at = await home(workspace);
  const only = ["--prefix", dirname(workspace.path)];
  workspace.targets = [at("a/shop.kasasagi.json")];
  await page.goto(await workspace.start({}, only));
  await edit(page);
  workspace.targets = [at("b")];
  const url = await workspace.restart({}, only);
  const fresh = await context.newPage();
  await fresh.goto(url);
  await expect(fresh.locator(".app")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("このモデルの場所を開けません")).toContainText("「別名で保存」");
  await pick(page, "別名で保存…");
  await expect(page.getByText("other.kasasagi.json")).toBeVisible();
  const [other] = await Promise.all([context.waitForEvent("page"), saveAs(page).click()]);
  await expect(fileName(other)).toHaveText("shop-2.kasasagi.json");
  expect(await readFile(at("b/shop-2.kasasagi.json"), "utf8")).toContain('"受注"');
  await expect(status(page)).toHaveText("未保存の変更あり");
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toBe(exampleText);
});
