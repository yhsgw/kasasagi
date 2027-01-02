// 保存していない編集の控え。画面が落ちても、読み直しても戻せること、どちらの編集も黙って失わないこと。
import { chmod, mkdir, readdir, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { recentIn } from "../program.ts";
import { API, exampleText, expect, holdLater, interceptLater, test, type Workspace } from "./fixture.ts";

const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const status = (page: Page) => page.getByTestId("status");
const asking = (page: Page) => page.getByRole("dialog", { name: "保存していない編集が残っています" });
const bar = (page: Page) => page.getByRole("region", { name: "保存していない編集" });
const notKept = (page: Page) => page.getByText("保存していない編集の控えを残せていません");
const conflict = (page: Page) => page.getByRole("dialog", { name: "ファイルが他で変更されています" });
const name = (page: Page) => page.getByLabel("テーブルの論理名");

const folderOf = ({ path }: Workspace) =>
  join(dirname(recentIn(join(dirname(path), "../state")).path), "unsaved");
const list = async (w: Workspace) => (await readdir(folderOf(w)).catch(() => [])).sort();
/** 控えの中身。書いている途中の一時ファイルと、読む前に消えたものは、ないものとする */
const read = async (w: Workspace) => {
  const files = (await list(w)).filter((f) => !f.endsWith(".tmp"));
  const texts = files.map((f) =>
    readFile(join(folderOf(w), f), "utf8").catch((e) => {
      if (e.code === "ENOENT") return undefined;
      throw e;
    }),
  );
  return (await Promise.all(texts)).flatMap((text) => (text === undefined ? [] : [JSON.parse(text)]));
};
const labelOf = (m: Model, table: string) => m.tables.find((t) => t.name === table)?.logicalName;
/** 残っている控えの、注文テーブルの論理名が、挙げたものになるまで待つ */
const expectKept = (w: Workspace, ...labels: string[]) =>
  expect
    .poll(async () => (await read(w)).map((k) => labelOf(k.model, "orders")).sort())
    .toEqual(labels.sort());

const table = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
async function relabelIn(page: Page, label: string, id = "orders"): Promise<void> {
  await table(page, id).click({ position: { x: 40, y: 10 } });
  await name(page).fill(label);
  await name(page).blur();
}
const url = (w: Workspace) => w.output.match(/http:\S+/)?.[0] as string;
/** 画面を動かしているプロセスを落とす。beforeunload も、閉じるときの処理も動かない */
async function crash(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  const crashed = page.waitForEvent("crash");
  session.send("Page.crash").catch(() => undefined);
  await crashed;
}
const shop = parseModel(exampleText);
const relabel = (model: Model, id: string, logicalName: string): Model => ({
  ...model,
  tables: model.tables.map((t) => (t.name === id ? { ...t, logicalName } : t)),
});

test.beforeEach(() => test.slow());

test("画面が落ちたら、次に開いたときに尋ね、戻して保存できる。保存すると控えは消える", async ({
  page,
  workspace,
  context,
}) => {
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await crash(page);
  const next = await context.newPage();
  await next.goto(url(workspace));
  await expect(asking(next)).toContainText("shop.kasasagi.json には、保存しないまま閉じた編集が残っています");
  await expect(asking(next)).toContainText(`(最後の編集: ${new Date().getFullYear()}/`);
  await expect(asking(next)).toContainText("残っている編集 受注、ファイル 注文");
  // 尋ねている間は、今のファイルのまま
  await expect(status(next)).toHaveText("保存済み");
  await expect(table(next, "orders")).toContainText("注文");
  expect(await workspace.read()).toBe(exampleText);
  await button(asking(next), "編集を戻す").click();
  await expect(asking(next)).toBeHidden();
  await expect(status(next)).toHaveText("未保存の変更あり");
  await expect(table(next, "orders")).toContainText("受注");
  expect(await workspace.read()).toBe(exampleText);
  // 戻しただけでは、控えは消えない
  await expectKept(workspace, "受注");
  // 戻したあとの編集も残る
  await relabelIn(next, "受注2");
  await expectKept(workspace, "受注2");
  await next.keyboard.press("ControlOrMeta+s");
  await expect(status(next)).toHaveText("保存済み");
  expect(await workspace.read()).toBe(serializeModel(relabel(shop, "orders", "受注2")));
  await expect.poll(() => list(workspace)).toEqual([]);
  await next.reload();
  await expect(status(next)).toHaveText("保存済み");
  await expect(asking(next)).toBeHidden();
  await next.close();
});

test("「離れる」を選んでも残り、読み直すと尋ねる。あとで決めると、次にまた尋ねる。捨てると、確かめてから消す", async ({
  page,
  workspace,
}) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.reload();
  await button(asking(page), "あとで決める").click();
  await expect(asking(page)).toBeHidden();
  await expect(status(page)).toHaveText("保存済み");
  // あとで決めてから編集しても、前のものは消えない
  await relabelIn(page, "発注");
  await expectKept(workspace, "受注", "発注");
  await page.reload();
  // 新しい順に、1 つずつ
  await expect(asking(page)).toContainText("残っている編集 発注");
  await page.keyboard.press("Escape");
  await expect(asking(page)).toContainText("残っている編集 受注");
  await page.keyboard.press("Escape");
  await expect(asking(page)).toBeHidden();
  await page.reload();
  await button(asking(page), "残っている編集を捨てる").click();
  const confirm = page.getByRole("dialog", { name: "残っている編集を捨てる" });
  await expect(confirm).toContainText("元に戻せません");
  await button(confirm, "やめる").click();
  await expectKept(workspace, "受注", "発注");
  await button(asking(page), "残っている編集を捨てる").click();
  await button(confirm, "捨てる").click();
  await expect(asking(page)).toContainText("残っている編集 受注");
  await expectKept(workspace, "受注");
  await button(asking(page), "編集を戻す").click();
  await expect(table(page, "orders")).toContainText("受注");
  expect(await workspace.read()).toBe(exampleText);
});

test("保存した内容まで元に戻すか、編集を捨てて開き直すと、消える", async ({ page, workspace }) => {
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await button(page, "元に戻す").first().click();
  await expect(status(page)).toHaveText("保存済み");
  await expectKept(workspace);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await writeFile(workspace.path, serializeModel(relabel(shop, "customers", "お客様")));
  await button(page, "違いを見る…").click();
  await button(conflict(page), "こちらの編集を捨てて、読み込み直す").click();
  await expect(status(page)).toHaveText("保存済み");
  await expectKept(workspace);
});

test("ほかでファイルが変わっていたら、戻して保存しても、ほかの変更を黙って上書きしない", async ({
  page,
  workspace,
}) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.goto("about:blank");
  const other = serializeModel(relabel(shop, "customers", "お客様"));
  await writeFile(workspace.path, other);
  await page.goto(url(workspace));
  await expect(asking(page)).toContainText("そのあとに、ファイルがほかで変更されています");
  await button(asking(page), "編集を戻す").click();
  await expect(table(page, "orders")).toContainText("受注");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(conflict(page)).toContainText("お客様");
  expect(await workspace.read()).toBe(other);
  await button(conflict(page), "こちらの内容で上書きする").click();
  await expect(status(page)).toHaveText("保存済み");
  expect(await workspace.read()).toBe(serializeModel(relabel(shop, "orders", "受注")));
});

test("図の配置だけを変えていたら、戻したあと、ほかの変更と自動で合わせる", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await workspace.drag("orders", 80, 60);
  await expectKept(workspace, "注文");
  const [{ model }] = await read(workspace);
  await page.goto("about:blank");
  await writeFile(workspace.path, serializeModel(relabel(shop, "customers", "お客様")));
  await page.goto(url(workspace));
  await button(asking(page), "編集を戻す").click();
  // 戻した直後は、残っていた内容が出る。次に版をたずねたときに、合わせる
  await expect(page.getByText("ファイルがほかで変更されたので、図に反映しました。")).toBeVisible({
    timeout: 15_000,
  });
  await expect(table(page, "customers")).toContainText("お客様");
  await workspace.save();
  const saved = parseModel(await workspace.read());
  expect(saved.layout.orders).toEqual(model.layout.orders);
  expect(labelOf(saved, "customers")).toBe("お客様");
});

test("ほかのタブが編集しているものは尋ねず、そのタブが落ちると尋ねる", async ({
  page,
  workspace,
  context,
}) => {
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  const other = await context.newPage();
  await other.goto(url(workspace));
  await expect(status(other)).toHaveText("保存済み");
  await relabelIn(other, "発注");
  await expectKept(workspace, "受注", "発注");
  await expect(asking(other)).toBeHidden();
  // 片方の保存は、もう片方の控えを消さない
  await other.keyboard.press("ControlOrMeta+s");
  await expect(status(other)).toHaveText("保存済み");
  await expectKept(workspace, "受注");
  await crash(page);
  await other.reload();
  await expect(asking(other)).toContainText("残っている編集 受注");
  await other.close();
});

test("別のブラウザが編集しているかもしれなければ、そう伝える。先に捨てられていたら、戻さない", async ({
  page,
  workspace,
  browser,
}) => {
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  // 別の利用環境からは、ロックが見えない
  const elsewhere = await browser.newContext({ locale: "ja-JP" });
  const other = await elsewhere.newPage();
  await other.goto(url(workspace));
  await expect(asking(other)).toContainText("ほかのブラウザで編集中かもしれません。");
  await workspace.save();
  await expectKept(workspace);
  await button(asking(other), "編集を戻す").click();
  await expect(asking(other)).toContainText("残っている編集は、もうないか、あとから変わっています");
  await button(asking(other), "あとで決める").click();
  await expect(status(other)).toHaveText("保存済み");
  await elsewhere.close();
});

test("古くなった控えには、編集中かもしれないとは書かない。今のファイルと同じ内容なら、尋ねずに消す", async ({
  page,
  workspace,
}) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.goto("about:blank");
  const [file] = (await list(workspace)) as [string];
  const old = new Date(Date.now() - 120_000);
  await utimes(join(folderOf(workspace), file), old, old);
  await page.goto(url(workspace));
  await expect(asking(page)).toContainText("残っている編集 受注");
  await expect(asking(page)).not.toContainText("ほかのブラウザ");
  await page.goto("about:blank");
  await writeFile(workspace.path, serializeModel(relabel(shop, "orders", "受注")));
  await page.goto(url(workspace));
  await expect(status(page)).toHaveText("保存済み");
  await expectKept(workspace);
  await expect(asking(page)).toBeHidden();
});

test("送っている途中と、保存の途中で落ちても、どこまでかが残る", async ({ page, workspace, context }) => {
  const save = await holdLater(workspace, "PUT", API.model);
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  // モデルは書き終え、答えが画面に届く前。待つ間に、次の編集をする
  save.start("answer");
  await page.keyboard.press("ControlOrMeta+s");
  await save.caught();
  expect(await workspace.read()).toContain("受注");
  await relabelIn(page, "受注2");
  await expectKept(workspace, "受注2");
  await crash(page);
  const next = await context.newPage();
  await next.goto(url(workspace));
  await expect(asking(next)).toContainText("残っている編集 受注2、ファイル 受注");
  await next.close();
});

test("まだ保存していない新しいモデルと、なくなったファイルの編集も戻せる", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open();
  await page.keyboard.press("n");
  await button(page, "テーブルを追加").first().click();
  await expect.poll(async () => (await read(workspace)).map((k) => k.baseRevision)).toEqual([null]);
  await page.reload();
  await expect(asking(page)).not.toContainText("今のファイルの違い");
  await button(asking(page), "編集を戻す").click();
  await expect(page.locator(".react-flow__node")).not.toHaveCount(0);
  await workspace.save();
  await expectKept(workspace);

  await writeFile(workspace.path, exampleText);
  await page.reload();
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await rm(workspace.path);
  await page.reload();
  await expect(asking(page)).toContainText("shop.kasasagi.json は見つかりませんが、");
  await button(asking(page), "あとで決める").click();
  await expect(page.getByRole("alert")).toContainText("ファイルがなくなっています: shop.kasasagi.json");
  await page.reload();
  await button(asking(page), "編集を戻す").click();
  await expect(table(page, "orders")).toContainText("受注");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(conflict(page)).toContainText("ファイルがなくなっています");
  await button(conflict(page), "こちらの内容で上書きする").click();
  await expect(status(page)).toHaveText("保存済み");
  expect(await workspace.read()).toBe(serializeModel(relabel(shop, "orders", "受注")));
});

test("残せなければ 1 回だけ知らせ、編集と保存は続けられる。残せたら、知らせを消す", async ({
  page,
  workspace,
}) => {
  await mkdir(folderOf(workspace), { recursive: true, mode: 0o755 });
  await chmod(folderOf(workspace), 0o755);
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expect(bar(page)).toContainText("控えを残せていません(置き場所のフォルダに書けません)");
  await expect(bar(page)).not.toContainText("state");
  await button(bar(page), "閉じる").click();
  const sent = page.waitForResponse((r) => r.request().method() === "PUT" && r.status() === 422);
  await relabelIn(page, "受注2");
  await sent;
  await workspace.settled();
  await expect(notKept(page)).toBeHidden();
  await workspace.save();
  await chmod(folderOf(workspace), 0o700);
  await relabelIn(page, "受注3");
  await expectKept(workspace, "受注3");
  await chmod(folderOf(workspace), 0o755);
  await relabelIn(page, "受注4");
  await expect(notKept(page)).toBeVisible();
  await chmod(folderOf(workspace), 0o700);
  await relabelIn(page, "受注5");
  await expect(notKept(page)).toBeHidden();
});

test("kasasagi が止まったことも知らせ、起動し直すと、次の編集からまた残す", async ({ page, workspace }) => {
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await workspace.closed();
  await relabelIn(page, "受注2");
  await expect(bar(page)).toContainText("kasasagi につながりません");
  const fresh = await workspace.restart();
  const hash = new URL(fresh).hash;
  await page.evaluate((hash) => {
    location.hash = hash;
  }, hash);
  await relabelIn(page, "受注3");
  await expectKept(workspace, "受注3");
  await expect(notKept(page)).toBeHidden();
});

test("新しい版の控えは、触らずに知らせる。壊れた控えは、捨てるだけを選べる", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  const [file] = (await list(workspace)) as [string];
  const path = join(folderOf(workspace), file);
  await writeFile(path, JSON.stringify({ formatVersion: 2, himitsu: 1 }));
  await page.reload();
  await expect(asking(page)).toContainText("新しい版の kasasagi で作られた");
  await expect(button(asking(page), "編集を戻す")).toBeHidden();
  await expect(button(asking(page), "残っている編集を捨てる")).toBeHidden();
  await writeFile(path, "himitsu");
  await page.reload();
  await expect(asking(page)).toContainText("残っている編集を読めないので、戻せません");
  await expect(asking(page)).not.toContainText("himitsu");
  await expect(button(asking(page), "編集を戻す")).toBeHidden();
  await button(asking(page), "残っている編集を捨てる").click();
  await button(page.getByRole("dialog", { name: "残っている編集を捨てる" }), "捨てる").click();
  await expect(asking(page)).toBeHidden();
  expect(await list(workspace)).toEqual([]);
});

test("KASASAGI_NO_UNSAVED で、残さず、前のものも出さず、消しもしない", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.goto("about:blank");
  await page.goto(await workspace.restart({ KASASAGI_NO_UNSAVED: "1" }));
  await expect(status(page)).toHaveText("保存済み");
  await relabelIn(page, "発注");
  await expect(status(page)).toHaveText("未保存の変更あり");
  await page.waitForTimeout(1500);
  await expect(asking(page)).toBeHidden();
  await expectKept(workspace, "受注");
});

test("編集が続いていても、5 秒ごとに送る。タブが隠れたら、待たずに送る", async ({ page, workspace }) => {
  await page.clock.install();
  await workspace.open(exampleText);
  await table(page, "orders").click({ position: { x: 40, y: 10 } });
  await expect(name(page)).toBeVisible();
  // 画面の時計を、進めた分だけ動かす
  await page.clock.pauseAt(Date.now() + 60_000);
  let puts = 0;
  page.on("request", (r) => {
    if (r.method() === "PUT") puts++;
  });
  const type = async (label: string) => {
    await name(page).fill(label);
    await name(page).press("Enter");
  };
  for (let i = 0; i < 6; i++) {
    await type(`受注${i}`);
    await page.clock.runFor(800);
  }
  expect(puts).toBe(0);
  await type("受注6");
  await page.clock.runFor(300);
  await expectKept(workspace, "受注6");
  expect(puts).toBe(1);
  await type("受注7");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expectKept(workspace, "受注7");
});

test("改名したファイルの分は「モデルを開く」から戻して、別名で保存できる。一覧からも、確かめてから捨てられる", async ({
  page,
  workspace,
  context,
}) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  const renamed = join(dirname(workspace.path), "renamed.kasasagi.json");
  await rename(workspace.path, renamed);
  await page.goto(new URL("/?open", url(workspace)).href);
  const section = page.getByRole("region", { name: "保存していない編集" });
  await expect(section).toContainText("shop.kasasagi.json");
  await expect(section).toContainText("ファイルが見つかりません");
  await section.getByRole("link").click();
  await expect(asking(page)).toContainText("shop.kasasagi.json は見つかりませんが、");
  await button(asking(page), "編集を戻す").click();
  await expect(table(page, "orders")).toContainText("受注");
  await page.locator(".file-name").click();
  await page.getByRole("menuitem", { name: "別名で保存…" }).click();
  const saveAs = page.getByRole("dialog", { name: "別名で保存" });
  await saveAs.getByRole("textbox").fill("found");
  await button(saveAs, "ここに保存して開く").click();
  await expect
    .poll(() => readFile(join(dirname(workspace.path), "found.kasasagi.json"), "utf8").catch(() => ""))
    .toBe(serializeModel(relabel(shop, "orders", "受注")));
  expect(await readFile(renamed, "utf8")).toBe(exampleText);
  // 元のタブの編集は残るので、控えも残る
  await expectKept(workspace, "受注");

  // 開いているタブが編集しているものは、一覧に出さない
  const other = await context.newPage();
  await other.goto(new URL("/?open", url(workspace)).href);
  await expect(other.getByRole("link", { name: /found/ }).first()).toBeVisible();
  await expect(other.getByRole("region", { name: "保存していない編集" })).toBeHidden();
  await crash(page);
  await other.reload();
  const left = other.getByRole("region", { name: "保存していない編集" });
  await button(left, "shop.kasasagi.json の残っている編集を捨てる").click();
  const confirm = other.getByRole("dialog", { name: "残っている編集を捨てる" });
  await button(confirm, "やめる").click();
  await expectKept(workspace, "受注");
  await button(left, "shop.kasasagi.json の残っている編集を捨てる").click();
  await button(confirm, "捨てる").click();
  await expect(left).toBeHidden();
  expect(await list(workspace)).toEqual([]);
  await other.close();
});

test("編集中に「開く」から選ぶと、新しいタブで尋ねる。このタブの編集は残る", async ({
  page,
  workspace,
  context,
}) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.reload();
  await button(asking(page), "あとで決める").click();
  await relabelIn(page, "発注");
  await page.keyboard.press("ControlOrMeta+o");
  const opened = context.waitForEvent("page");
  const section = page.getByRole("region", { name: "保存していない編集" });
  await section.getByRole("link").click();
  const next = await opened;
  await expect(asking(next)).toContainText("残っている編集 受注");
  await expect(status(page)).toHaveText("未保存の変更あり");
  await expect(page.getByRole("dialog")).toBeHidden();
  await next.close();
});

test("移した元の場所にリンクを置いても、一覧から戻せて、捨てられる", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.goto("about:blank");
  const folder = dirname(workspace.path);
  await rename(folder, `${folder}2`);
  await symlink(`${folder}2`, folder);
  await page.goto(new URL(`/?open${new URL(await workspace.restart()).hash}`, url(workspace)).href);
  const section = page.getByRole("region", { name: "保存していない編集" });
  await section.getByRole("link").click();
  await expect(asking(page)).toContainText("残っている編集 受注");
  await page.goBack();
  await button(section, "shop.kasasagi.json の残っている編集を捨てる").click();
  await button(page.getByRole("dialog", { name: "残っている編集を捨てる" }), "捨てる").click();
  await expect(section).toBeHidden();
  expect(await list(workspace)).toEqual([]);
});

test("「編集を戻す」の答えだけが届かなくても、もう一度戻せる。あとで決めて編集しても、上書きしない", async ({
  page,
  workspace,
}) => {
  page.on("dialog", (d) => d.accept());
  const take = await interceptLater(page, "POST", /\/take$/);
  /** サーバーは番号を替え終え、答えだけが届かない */
  const lose = () =>
    take.start(async (route) => {
      take.stop();
      await route.fetch();
      await route.fulfill({ status: 502, json: {} });
    });
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.reload();
  lose();
  await button(asking(page), "編集を戻す").click();
  await expect(asking(page).getByRole("alert")).toBeVisible();
  await button(asking(page), "あとで決める").click();
  await relabelIn(page, "発注");
  await expectKept(workspace, "受注", "発注");
  await workspace.save();
  await expectKept(workspace, "受注");
  await page.reload();
  lose();
  await button(asking(page), "編集を戻す").click();
  await expect(asking(page).getByRole("alert")).toBeVisible();
  await button(asking(page), "編集を戻す").click();
  await expect(table(page, "orders")).toContainText("受注");
  await relabelIn(page, "受注2");
  await expectKept(workspace, "受注2");
  await page.reload();
  await expect(asking(page)).toContainText("残っている編集 受注2");
});

test("尋ね終わると、すぐに図のキーを使える。なくなったファイルの編集を戻すと、図が見える位置に出る", async ({
  page,
  workspace,
}) => {
  page.on("dialog", (d) => d.accept());
  const far = Object.fromEntries(
    Object.entries(shop.layout).map(([k, p]) => [k, { x: p.x + 6000, y: p.y + 6000 }]),
  );
  await workspace.open(serializeModel({ ...shop, layout: far }));
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  const focused = () => page.evaluate(() => document.activeElement?.closest(".canvas") !== null);
  await page.reload();
  await button(asking(page), "あとで決める").click();
  await expect.poll(focused).toBe(true);
  await rm(workspace.path);
  await page.reload();
  await button(asking(page), "編集を戻す").click();
  await expect.poll(focused).toBe(true);
  await expect(table(page, "orders")).toBeInViewport();
  await page.keyboard.press("n");
  await expect(page.getByLabel("テーブルの物理名")).toBeFocused();
});

test("ファイルがなければ、残っている編集を調べ終えるのが遅くても尋ねる", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  const slow = await interceptLater(page, "GET", /\/unsaved$/);
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await rm(workspace.path);
  slow.start(async (route) => {
    await new Promise((done) => setTimeout(done, 1500));
    await route.continue();
  });
  await page.reload();
  await expect(asking(page)).toContainText("見つかりませんが、");
});

test("ファイルがなければ、前のタブが消えるのを待って尋ねる", async ({ page, workspace, context }) => {
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  const [file = ""] = await list(workspace);
  await rm(workspace.path);
  await crash(page);
  // 消えるのが遅いタブの代わりに、ロックを少しの間だけ持つ
  const closing = await context.newPage();
  await closing.goto(new URL("/?open", url(workspace)).href);
  await closing.evaluate((edit) => {
    void navigator.locks.request(
      `kasasagi.editing.${edit}`,
      () => new Promise((done) => setTimeout(done, 1500)),
    );
  }, file.split(".")[1]);
  const next = await context.newPage();
  await next.goto(url(workspace));
  await expect(asking(next)).toContainText("見つかりませんが、");
  await next.close();
  await closing.close();
});

test("空のモデルに、離れた所のテーブルを戻しても、見える位置に出る", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  const empty = { ...shop, tables: [], relations: [], layout: {} };
  await workspace.open(serializeModel(empty));
  await button(page, "テーブルを追加").first().click();
  await expect.poll(async () => (await list(workspace)).length).toBe(1);
  await page.goto("about:blank");
  const path = join(folderOf(workspace), (await list(workspace))[0] as string);
  const kept = JSON.parse(await readFile(path, "utf8"));
  const [added] = kept.model.tables;
  kept.model.layout = { [added.name]: { x: 6000, y: 6000 } };
  await writeFile(path, JSON.stringify(kept));
  await page.goto(url(workspace));
  await button(asking(page), "編集を戻す").click();
  await expect(table(page, added.name)).toBeInViewport();
});

test("一覧から捨てても、キーボードの操作を続けられる", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.reload();
  await expect(asking(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(asking(page)).toBeHidden();
  await relabelIn(page, "発注");
  await expectKept(workspace, "受注", "発注");
  await page.goto(new URL("/?open", url(workspace)).href);
  const discards = page.getByRole("button", { name: "shop.kasasagi.json の残っている編集を捨てる" });
  for (const left of [1, 0]) {
    await discards.first().focus();
    await page.keyboard.press("Enter");
    await button(page.getByRole("dialog", { name: "残っている編集を捨てる" }), "捨てる").press("Enter");
    await expect(discards).toHaveCount(left);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest(".picker") !== null))
      .toBe(true);
  }
});

test("このブラウザの編集だと分かるときは、ほかで編集中かもしれないとは書かない", async ({
  page,
  workspace,
  context,
}) => {
  page.on("dialog", (d) => d.accept());
  const maybe = "ほかのブラウザで編集中かもしれません。";
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  // 読み直しただけ
  await page.reload();
  await expect(asking(page)).toContainText("残っている編集 受注");
  await expect(asking(page)).not.toContainText(maybe);
  // 戻してから、編集せずに読み直したとき
  await button(asking(page), "編集を戻す").click();
  await expect(asking(page)).toBeHidden();
  await page.reload();
  await expect(asking(page)).toContainText("残っている編集 受注");
  await expect(asking(page)).not.toContainText(maybe);
  // 戻して編集を続けたあとで、画面が落ちたとき
  await button(asking(page), "編集を戻す").click();
  await relabelIn(page, "発注");
  await expectKept(workspace, "発注");
  await crash(page);
  const next = await context.newPage();
  await next.goto(url(workspace));
  await expect(asking(next)).toContainText("残っている編集 発注");
  await expect(asking(next)).not.toContainText(maybe);
  // 覚えるのは編集の番号だけ
  const kept = await next.evaluate(() => ({ ...localStorage }));
  expect(Object.keys(kept)).toEqual(["kasasagi.edits"]);
  expect(JSON.parse(kept["kasasagi.edits"] as string)).toEqual([
    expect.stringMatching(/^[0-9a-f-]{36}$/),
    expect.stringMatching(/^[0-9a-f-]{36}$/),
    expect.stringMatching(/^[0-9a-f-]{36}$/),
  ]);
});

test("覚えられないブラウザでは、編集中かもしれないことを伝える", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage) throw new DOMException("full", "QuotaExceededError");
      set.call(this, key, value);
    };
  });
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.reload();
  await expect(asking(page)).toContainText("ほかのブラウザで編集中かもしれません。");
  await button(asking(page), "編集を戻す").click();
  await expect(table(page, "orders")).toContainText("受注");
});

test("起動したときの画面で、見出しの間が詰まらない", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  await page.goto(new URL("/?open", url(workspace)).href);
  const box = async (at: Locator) =>
    (await at.boundingBox()) as NonNullable<Awaited<ReturnType<Locator["boundingBox"]>>>;
  const title = await box(page.getByRole("heading", { name: "モデルを開く" }));
  const unsaved = await box(page.getByRole("region", { name: "保存していない編集" }));
  const recent = await box(page.getByRole("region", { name: "最近使ったファイル" }));
  const between = recent.y - (unsaved.y + unsaved.height);
  expect(unsaved.y - (title.y + title.height)).toBeGreaterThanOrEqual(between);
});

test("戻すか捨てる答えを待つ間は、尋ねる画面を閉じられない", async ({ page, workspace }) => {
  page.on("dialog", (d) => d.accept());
  const take = await holdLater(workspace, "POST", /\/take$/);
  const drop = await holdLater(workspace, "DELETE", /\/unsaved\//);
  await workspace.open(exampleText);
  for (const label of ["受注", "発注"]) {
    await relabelIn(page, label);
    await expect
      .poll(async () => (await read(workspace)).some((k) => labelOf(k.model, "orders") === label))
      .toBe(true);
    await page.reload();
    await expect(asking(page)).toBeVisible();
    if (label === "受注") await button(asking(page), "あとで決める").click();
  }
  const isStuck = async (shown: string) => {
    await expect(button(asking(page), "閉じる")).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(asking(page)).toContainText(shown);
  };
  await expect(asking(page)).toContainText("残っている編集 発注");
  drop.start("answer");
  await button(asking(page), "残っている編集を捨てる").click();
  await button(page.getByRole("dialog", { name: "残っている編集を捨てる" }), "捨てる").click();
  await drop.caught();
  await isStuck("残っている編集 発注");
  await drop.release();
  await expect(asking(page)).toContainText("残っている編集 受注");
  take.start("answer");
  await button(asking(page), "編集を戻す").click();
  await take.caught();
  await isStuck("残っている編集 受注");
  await take.release();
  await expect(asking(page)).toBeHidden();
  await expect(table(page, "orders")).toContainText("受注");
});

for (const how of ["編集", "打ちかけの文字"])
  test(`戻す答えを待つ間に${how}が増えたら、置き換えない。残っていた編集も失わない`, async ({
    page,
    workspace,
  }) => {
    page.on("dialog", (d) => d.accept());
    const take = await holdLater(workspace, "POST", /\/take$/);
    await workspace.open(exampleText);
    await relabelIn(page, "受注");
    await expectKept(workspace, "受注");
    await page.reload();
    await expect(asking(page)).toBeVisible();
    take.start("answer");
    await button(asking(page), "編集を戻す").click();
    await take.caught();
    // 画面の守りが外れても、もう 1 つの守りが効くことを見る
    await page.evaluate(() => document.querySelector("dialog")?.close());
    await table(page, "orders").click({ position: { x: 40, y: 10 } });
    await name(page).fill("発注");
    if (how === "編集") await name(page).blur();
    await take.release();
    await expect(asking(page)).toHaveCount(0);
    await expect(name(page)).toHaveValue("発注");
    await name(page).blur();
    await expect(table(page, "orders")).toContainText("発注");
    await expectKept(workspace, "受注", "発注");
    await page.reload();
    await expect(asking(page)).toContainText("残っている編集 発注");
    await button(asking(page), "あとで決める").click();
    await expect(asking(page)).toContainText("残っている編集 受注");
  });

test("保存が遅れて、あとの編集の控えが先に届いても、その控えを消さない", async ({
  page,
  workspace,
  context,
}) => {
  const save = await holdLater(workspace, "PUT", API.model);
  await workspace.open(exampleText);
  await relabelIn(page, "受注");
  await expectKept(workspace, "受注");
  save.start("request");
  await button(page, "保存").click();
  await save.caught();
  await relabelIn(page, "発注");
  await expectKept(workspace, "発注");
  await save.release();
  await expect.poll(async () => labelOf(parseModel(await workspace.read()), "orders")).toBe("受注");
  await expect(status(page)).toHaveText("未保存の変更あり");
  await crash(page);
  await expectKept(workspace, "発注");
  const next = await context.newPage();
  await next.goto(url(workspace));
  await expect(asking(next)).toContainText("残っている編集 発注、ファイル 受注");
});

test("控えを送った答えが返らなければ、残せないことを知らせ、次の編集からまた残す", async ({
  page,
  workspace,
}) => {
  await page.clock.install();
  const keep = await holdLater(workspace, "PUT", /\/unsaved\//);
  await workspace.open(exampleText);
  keep.start("request");
  await relabelIn(page, "受注");
  await keep.caught();
  await expect(notKept(page)).toBeHidden();
  await page.clock.fastForward(61_000);
  await expect(notKept(page)).toBeVisible();
  await relabelIn(page, "発注");
  await expectKept(workspace, "発注");
  await expect(notKept(page)).toBeHidden();
  await workspace.save();
  await expectKept(workspace);
});
