// 取り込めなかった定義の記録。取り込みから、DDL の一覧、対応済み、比べるまで。DB は使わず、SQLite の定義のファイルで確かめる。
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { recentIn } from "../program.ts";
import { expect, interceptLater, test, type Workspace } from "./fixture.ts";

const SQL = `CREATE TABLE a (id INTEGER PRIMARY KEY, n INTEGER CHECK (n > 0));
CREATE TABLE b (id INTEGER PRIMARY KEY, m INTEGER CHECK (m < 9));`;
const SQLITE = ["--database", "sqlite"];
const FILE = "shop.kasasagi-not-imported.json";

const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const status = (page: Page) => page.getByTestId("status");
const missing = (page: Page) => page.getByRole("region", { name: "この DDL に含まれないもの" });
const ddl = (page: Page) => page.getByLabel("DDL", { exact: true });
const beside = (w: Workspace, name = FILE) => join(dirname(w.path), name);
const record = async (w: Workspace, name = FILE) => JSON.parse(await readFile(beside(w, name), "utf8"));
const names = async (w: Workspace) =>
  (await record(w)).notImported.map(
    (i: { name: string; table?: string; handled?: true }) => `${i.name}@${i.table}${i.handled ? "+" : ""}`,
  );
const close = (page: Page) => page.keyboard.press("Escape");

async function importSql(page: Page, w: Workspace, sql = SQL): Promise<void> {
  await writeFile(beside(w, "app.sql"), sql);
  await button(page, "DB から取り込む").click();
  const dialog = page.getByRole("dialog", { name: /から取り込む/ });
  // SQLite は、ファイルからだけ読む
  const fromFile = dialog.getByRole("radio", { name: "ファイルから読む" });
  if (await fromFile.isVisible()) await fromFile.check();
  await dialog.getByLabel("読むファイル").setInputFiles(beside(w, "app.sql"));
  await dialog.getByRole("button", { name: /^(置き換えて)?取り込む$/ }).click();
  await expect(page.getByRole("dialog", { name: "取り込みの結果" })).toBeVisible();
}
/** 取り込んで保存したところから始める */
async function start(page: Page, w: Workspace, sql = SQL): Promise<void> {
  await w.open(undefined, {}, SQLITE);
  await importSql(page, w, sql);
  await expect(page.getByText(`この一覧がモデルの隣の ${FILE} に残ります`)).toBeVisible();
  await close(page);
  await w.save();
}
async function rename(page: Page, from: string, to: string): Promise<void> {
  await page.locator(`.react-flow__node[data-id="${from}"]`).click({ position: { x: 40, y: 10 } });
  await page.getByLabel("テーブルの物理名").fill(to);
  await page.getByLabel("テーブルの物理名").press("Enter");
}
async function compareWith(page: Page, w: Workspace, sql: string): Promise<void> {
  await writeFile(beside(w, "now.sql"), sql);
  await button(page, "比べる").click();
  const dialog = page.getByRole("dialog", { name: "比べる" });
  await dialog.getByRole("radio", { name: /^ファイル/ }).check();
  await dialog.getByLabel("読むファイル").setInputFiles(beside(w, "now.sql"));
  await dialog.getByRole("button", { name: "比べる" }).click();
}

test("保存するまでは書かない。保存すると、一覧が残り、対応済みにして、戻せる", async ({
  workspace,
  page,
}) => {
  await workspace.open(undefined, {}, SQLITE);
  await importSql(page, workspace);
  await close(page);
  await button(page, "DDL を作る").click();
  await expect(missing(page)).toContainText("この DDL に含まれないもの(2 件)");
  await expect(missing(page)).toContainText("保存すると印を付けられます。");
  await expect(missing(page).getByRole("button")).toHaveCount(0);
  await expect(ddl(page)).toHaveValue(/-- NOT INCLUDED: 2 definitions/);
  await close(page);
  expect(existsSync(beside(workspace))).toBe(false);
  await workspace.save();
  expect(await names(workspace)).toEqual(["a.n@a", "b.m@b"]);

  await button(page, "DDL を作る").click();
  await button(missing(page), "CHECK 制約 a.n を対応済みにする").click();
  await expect(missing(page)).toContainText("(1 件)");
  expect(await names(workspace)).toEqual(["a.n@a+", "b.m@b"]);
  await expect(ddl(page)).toHaveValue(/CHECK constraint b\.m.*\n-- 1 more is marked as handled\./);
  // フォーカスは、次の行へ移る
  await expect(button(missing(page), "CHECK 制約 b.m を対応済みにする")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(missing(page)).toContainText("(0 件)");
  await expect(ddl(page)).toHaveValue(
    /-- 2 definitions that kasasagi couldn't import are marked as handled\./,
  );
  await button(missing(page), "対応済み 2 件を表示").click();
  await button(missing(page), "CHECK 制約 a.n を対応済みから戻す").click();
  await expect(missing(page)).toContainText("(1 件)");
  expect(await names(workspace)).toEqual(["a.n@a", "b.m@b+"]);
  await expect(status(page)).toHaveText("保存済み");
});

test("取り込みを元に戻して保存すると、記録も前に戻る。改名にも付いていく", async ({ workspace, page }) => {
  await start(page, workspace);
  await rename(page, "a", "t");
  await button(page, "DDL を作る").click();
  await expect(missing(page)).toContainText("t (取り込んだときの名前: a.n)");
  await close(page);
  await workspace.save();
  expect(await names(workspace)).toEqual(["a.n@t", "b.m@b"]);

  await importSql(page, workspace, "CREATE TABLE b (id INTEGER PRIMARY KEY, k INTEGER CHECK (k > 1));");
  await close(page);
  await workspace.save();
  expect(await names(workspace)).toEqual(["b.k@b"]);
  await button(page, "元に戻す").click();
  await workspace.save();
  expect(await names(workspace)).toEqual(["a.n@t", "b.m@b"]);
});

test("読めない記録は、中身を出さずに知らせ、書き換えない。モデルは保存できる", async ({
  workspace,
  page,
}) => {
  await start(page, workspace);
  const broken = '{"HIMITSU": 1';
  await writeFile(beside(workspace), broken);
  await button(page, "DDL を作る").click();
  const dialog = page.getByRole("dialog", { name: /^DDL/ });
  await expect(dialog.getByRole("alert")).toContainText(`取り込めなかったものの記録(${FILE})を読めないので`);
  await expect(dialog).not.toContainText("HIMITSU");
  await expect(ddl(page)).toHaveValue(/-- NOT CHECKED: /);
  await close(page);
  await rename(page, "a", "t");
  await button(page, "保存").click();
  await expect(page.getByRole("alert")).toContainText("モデルは保存しました。取り込めなかったものの記録は");
  await expect(status(page)).toHaveText("保存済み");
  expect(await readFile(beside(workspace), "utf8")).toBe(broken);
  expect(await workspace.read()).toContain('"t"');
});

test("別名で保存と変換では、印も写す。変換したものは、元の DB のものだと知らせる", async ({
  workspace,
  page,
  context,
}) => {
  await start(page, workspace);
  await button(page, "DDL を作る").click();
  await button(missing(page), "CHECK 制約 a.n を対応済みにする").click();
  await expect(missing(page)).toContainText("(1 件)");
  await close(page);
  const file = await record(workspace);
  await button(page, "モデルの設定").click();
  await button(page, "別の DB の下書きを作る…").click();
  await expect(page.getByText("ダウンロードするファイルには入りません")).toBeVisible();
  const opening = context.waitForEvent("page");
  await button(page, "PostgreSQL の下書きを保存して開く…").click();
  await button(page, "ここに保存して開く").click();
  const next = await opening;
  await button(next, "DDL を作る").click();
  await expect(missing(next)).toContainText("変換する前の SQLite の定義です。");
  await expect(ddl(next)).toHaveValue(/-- It comes from the original SQLite database/);
  expect(await record(workspace, "shop.postgresql.kasasagi-not-imported.json")).toEqual(file);
  await next.close();
});

test("空の記録も別名で保存した先に写り、そこで取り入れたものが記録される", async ({
  workspace,
  page,
  context,
}) => {
  await start(page, workspace);
  await importSql(
    page,
    workspace,
    "CREATE TABLE a (id INTEGER PRIMARY KEY); CREATE TABLE b (id INTEGER PRIMARY KEY);",
  );
  await close(page);
  await workspace.save();
  expect(await names(workspace)).toEqual([]);
  await page.locator(".file-name").click();
  await page.getByRole("menuitem", { name: /別名で保存/ }).click();
  const opening = context.waitForEvent("page");
  await button(page, "ここに保存して開く").click();
  const next = await opening;
  await expect(status(next)).toHaveText("保存済み");
  expect((await record(workspace, "shop-2.kasasagi-not-imported.json")).notImported).toEqual([]);
  await next.close();
});

test("別名で保存する先に前の記録があれば、断り、どちらも変えない", async ({ workspace, page }) => {
  await start(page, workspace);
  const other = beside(workspace, "shop-2.kasasagi-not-imported.json");
  await writeFile(other, "前の記録");
  await page.locator(".file-name").click();
  await page.getByRole("menuitem", { name: /別名で保存/ }).click();
  await button(page, "ここに保存して開く").click();
  await expect(page.getByRole("alert")).toContainText("shop-2.kasasagi-not-imported.json");
  expect(await readFile(other, "utf8")).toBe("前の記録");
  expect(existsSync(beside(workspace, "shop-2.kasasagi.json"))).toBe(false);
});

test("モデルにないテーブルのものは、別に出し、選んだときだけ記録から消す", async ({ workspace, page }) => {
  await start(page, workspace);
  await page.locator('.react-flow__node[data-id="a"]').click({ position: { x: 40, y: 10 } });
  await page.locator(".canvas").press("Delete");
  await button(page, "DDL を作る").click();
  await expect(missing(page)).toContainText("モデルにないテーブルのもの 1 件: a");
  await expect(button(missing(page), "記録から消す")).toBeDisabled();
  await close(page);
  await workspace.save();
  expect(await names(workspace)).toEqual(["a.n@a", "b.m@b"]);
  await button(page, "DDL を作る").click();
  await button(missing(page), "記録から消す").click();
  await expect(missing(page)).not.toContainText("モデルにないテーブルのもの");
  expect(await names(workspace)).toEqual(["b.m@b"]);
});

test("比べた DB から記録を作り、違いがあれば合わせる。保存していない変更があれば、押せない", async ({
  workspace,
  page,
}) => {
  await workspace.open(undefined, {}, SQLITE);
  await importSql(page, workspace, SQL.replaceAll(/ CHECK \(.*?\)(?=\))/g, ""));
  await close(page);
  await workspace.save();
  expect(existsSync(beside(workspace))).toBe(false);
  await compareWith(page, workspace, SQL);
  const fit = page.getByRole("region", { name: "取り込めなかったものの記録" });
  await expect(fit).toContainText("図にできない定義が 2 件ありますが、モデルの隣に記録がありません");
  await button(fit, "記録を作る").click();
  await expect(page.getByText(`${FILE} を今の DB に合わせました`)).toBeVisible();
  expect(await names(workspace)).toEqual(["a.n@a", "b.m@b"]);

  await compareWith(
    page,
    workspace,
    SQL.replace("n > 0", "n > 5").replace(" CHECK (m < 9)", ", k INTEGER CHECK (k = 1)"),
  );
  await expect(fit).toContainText("記録と違います: 増えた 1 件、変わった 1 件、なくなった 1 件");
  await rename(page, "a", "t");
  await expect(button(fit, "記録を今の DB に合わせる")).toBeDisabled();
  await expect(fit).toContainText("モデルを保存すると押せます。");
  await button(page, "元に戻す").click();
  await button(fit, "記録を今の DB に合わせる").click();
  await expect(fit).toBeHidden();
  expect(await names(workspace)).toEqual(["a.n@a", "b.k@b"]);
});

test("選んで取り入れると、そのテーブルの分だけを、保存したときに新しくする", async ({ workspace, page }) => {
  await start(page, workspace);
  const now = SQL.replace("CHECK (n > 0)", ", x TEXT CHECK (x <> '')").replace("m < 9", "m < 5");
  await compareWith(page, workspace, now);
  await page.getByRole("button", { name: /^選んだ \d+ 件を取り入れる$/ }).click();
  await expect(status(page)).toHaveText("未保存の変更あり");
  expect(await names(workspace)).toEqual(["a.n@a", "b.m@b"]);
  await workspace.save();
  expect(await names(workspace)).toEqual(["a.x@a", "b.m@b"]);
  expect((await record(workspace)).notImported[1].details).toEqual(["CHECK (m < 9)"]);
  await button(page, "元に戻す").click();
  await workspace.save();
  expect(await names(workspace)).toEqual(["a.n@a", "b.m@b"]);
});

test("改名を保存しないまま取り入れても、ほかのテーブルのものを取り違えず、元に戻せる", async ({
  workspace,
  page,
}) => {
  await start(page, workspace);
  await rename(page, "a", "t");
  await close(page);
  await rename(page, "b", "a");
  await compareWith(
    page,
    workspace,
    `CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER CHECK (n > 5), x TEXT);
CREATE TABLE a (id INTEGER PRIMARY KEY, m INTEGER CHECK (m < 9));`,
  );
  await page.getByRole("button", { name: /^選んだ \d+ 件を取り入れる$/ }).click();
  await workspace.save();
  expect(await names(workspace)).toEqual(["b.m@a", "t.n@t"]);
  for (let i = 0; i < 3; i++) await button(page, "元に戻す").click();
  await workspace.save();
  expect(await names(workspace)).toEqual(["a.n@a", "b.m@b"]);
});

test("記録がなければ、選んで取り入れても、一部だけの記録を作らない", async ({ workspace, page }) => {
  await start(page, workspace);
  await rm(beside(workspace));
  await compareWith(page, workspace, SQL.replace("n > 0)", "n > 0), x TEXT"));
  await page.getByRole("button", { name: /^選んだ \d+ 件を取り入れる$/ }).click();
  await expect(status(page)).toHaveText("未保存の変更あり");
  await workspace.save();
  expect(existsSync(beside(workspace))).toBe(false);
  const fit = page.getByRole("region", { name: "取り込めなかったものの記録" });
  await expect(fit).toContainText("秘密の値がないか確かめてください");
  await button(fit, "記録を作る").click();
  await expect(page.getByText(`${FILE} を今の DB に合わせました`)).toBeVisible();
  expect(await names(workspace)).toEqual(["a.n@a", "b.m@b"]);
});

test("取り込めなかった定義だけが変わった取り込みは、ほかでモデルが変わっても、知らせずに捨てない", async ({
  workspace,
  page,
}) => {
  await start(page, workspace);
  await importSql(page, workspace, SQL.replace("n > 0", "n > 7"));
  await close(page);
  const model = JSON.parse(await workspace.read());
  model.tables[0].columns.push({ name: "added", type: "text" });
  await writeFile(workspace.path, JSON.stringify(model));
  await button(page, "違いを見る…").click();
  await expect(status(page)).toHaveText("未保存の変更あり");
  await expect(page.getByRole("dialog")).toContainText("added");
  await button(page, "こちらの内容で上書きする").click();
  await expect(status(page)).toHaveText("保存済み");
  expect((await record(workspace)).notImported[0].details).toEqual(["CHECK (n > 7)"]);
});

test("元に戻すとやり直すで、読めなかった記録と、あとから作った記録を失わない", async ({
  workspace,
  page,
}) => {
  await start(page, workspace);
  const good = await readFile(beside(workspace), "utf8");
  await writeFile(beside(workspace), `<<<<<<< HEAD\n${good}`);
  await importSql(page, workspace, SQL.replace("n > 0", "n > 7"));
  await close(page);
  await button(page, "保存").click();
  await expect(
    page.getByText("モデルは保存しました。取り込めなかったものの記録は、読めないので"),
  ).toBeVisible();
  await writeFile(beside(workspace), good);
  await button(page, "元に戻す").click();
  await button(page, "保存").click();
  await expect(status(page)).toHaveText("保存済み");
  expect(await readFile(beside(workspace), "utf8")).toBe(good);

  await rm(beside(workspace));
  await page.goto(await workspace.restart());
  await importSql(page, workspace);
  await close(page);
  await workspace.save();
  await button(page, "元に戻す").click();
  await workspace.save();
  expect(await names(workspace)).toEqual([]);
  await compareWith(page, workspace, SQL);
  await button(page, "記録を今の DB に合わせる").click();
  await expect(page.getByText(`${FILE} を今の DB に合わせました`)).toBeVisible();
  for (const name of ["やり直す", "元に戻す"]) {
    await button(page, name).click();
    await workspace.save();
    expect(await names(workspace)).toEqual(["a.n@a", "b.m@b"]);
  }
});

test("保存の答えを待つ間に DDL を開いても、元に戻せば、前の一覧と印に戻る", async ({ workspace, page }) => {
  const saving = await interceptLater(page, "PUT", /\/model$/);
  await start(page, workspace);
  await button(page, "DDL を作る").click();
  await button(missing(page), "CHECK 制約 a.n を対応済みにする").click();
  await expect(missing(page)).toContainText("(1 件)");
  await close(page);
  await importSql(page, workspace, SQL.replace("n > 0", "n > 7"));
  await close(page);
  const held = Promise.withResolvers<void>();
  saving.start(async (route) => {
    const response = await route.fetch();
    await held.promise;
    await route.fulfill({ response });
  });
  await button(page, "保存").click();
  await expect.poll(async () => (await record(workspace)).notImported[0].details).toEqual(["CHECK (n > 7)"]);
  await button(page, "DDL を作る").click();
  await expect(ddl(page)).toHaveValue(/CHECK \(n > 7\)/);
  held.resolve();
  await expect(status(page)).toHaveText("保存済み");
  await close(page);
  await button(page, "元に戻す").click();
  await workspace.save();
  expect(await names(workspace)).toEqual(["a.n@a+", "b.m@b"]);
  expect((await record(workspace)).notImported[0].details).toEqual(["CHECK (n > 0)"]);
});

test("保存の直後に記録を作っても、そのあと取り入れられる", async ({ workspace, page }) => {
  const loading = await interceptLater(page, "GET", /\/not-imported$/);
  await start(page, workspace);
  await rm(beside(workspace));
  await compareWith(page, workspace, SQL.replace("n > 0)", "n > 0), x TEXT"));
  const adopt = page.getByRole("button", { name: /^選んだ \d+ 件を取り入れる$/ });
  await adopt.click();
  const held = Promise.withResolvers<void>();
  loading.start(async (route) => {
    await held.promise;
    await route.continue();
  });
  await workspace.save();
  await button(page, "記録を作る").click();
  await expect(page.getByText(`${FILE} を今の DB に合わせました`)).toBeVisible();
  const answered = page.waitForResponse(/\/not-imported$/);
  held.resolve();
  await answered;
  await button(page, "元に戻す").click();
  await expect(adopt).toBeEnabled();
});

/** 控えに残るのを待ってから画面を落とし、開き直す */
async function crash(page: Page, w: Workspace, isKept: (change: Kept) => void): Promise<Page> {
  const kept = join(dirname(recentIn(join(dirname(w.path), "../state")).path), "unsaved");
  await expect(async () => {
    const [name] = await readdir(kept);
    isKept(JSON.parse(await readFile(join(kept, name as string), "utf8")).notImported);
  }).toPass();
  const session = await page.context().newCDPSession(page);
  const crashed = page.waitForEvent("crash");
  session.send("Page.crash").catch(() => undefined);
  await crashed;
  const next = await page.context().newPage();
  await next.goto(w.output.match(/http:\S+/)?.[0] as string);
  return next;
}
type Kept = { renamed: [string, string][]; set?: { items: unknown[] } } | undefined;

test("取り込めなかった定義だけが変わった取り込みも、画面が落ちたあとに戻せる", async ({
  workspace,
  page,
}) => {
  await start(page, workspace);
  await importSql(page, workspace, SQL.replace("n > 0", "n > 7"));
  await close(page);
  const next = await crash(page, workspace, (c) => expect(c?.set?.items).toHaveLength(2));
  await expect(next.getByRole("dialog")).toContainText("取り込めなかったものの一覧も変わっています");
  await button(next, "編集を戻す").click();
  await expect(next.getByRole("dialog")).toBeHidden();
  await expect(status(next)).toHaveText("未保存の変更あり");
  await button(next, "保存").click();
  await expect(status(next)).toHaveText("保存済み");
  expect((await record(workspace)).notImported[0].details).toEqual(["CHECK (n > 7)"]);
  await next.close();
});

test("取り込んだまま画面が落ちても、戻して保存すれば、記録が残る。改名にも付いていく", async ({
  workspace,
  page,
}) => {
  await start(page, workspace);
  await importSql(page, workspace, SQL.replace("n > 0", "n > 7"));
  await close(page);
  await rename(page, "b", "c");
  const next = await crash(page, workspace, (c) => expect(c?.renamed).toEqual([["b", "c"]]));
  await button(next, "編集を戻す").click();
  await expect(next.getByRole("dialog")).toBeHidden();
  await button(next, "保存").click();
  await expect(status(next)).toHaveText("保存済み");
  expect(await names(workspace)).toEqual(["a.n@a", "b.m@c"]);
  expect((await record(workspace)).notImported[0].details).toEqual(["CHECK (n > 7)"]);
  await next.close();
});

test("記録を読み終えるまで、DDL を渡さない。読めなければ、そう書く", async ({ workspace, page }) => {
  const loading = await interceptLater(page, "GET", /\/not-imported$/);
  await start(page, workspace);
  let release: () => void = () => undefined;
  const held = new Promise<void>((done) => {
    release = done;
  });
  loading.start(async (route) => {
    await held;
    await route.continue();
  });
  await button(page, "DDL を作る").click();
  await expect(button(page, "コピー")).toBeDisabled();
  await expect(ddl(page)).toHaveCount(0);
  await workspace.closed();
  release();
  await expect(page.getByRole("alert")).toContainText("抜けている定義を確かめられません");
  await expect(ddl(page)).toHaveValue(/-- NOT CHECKED: /);
});

test("調べていないものは、取り込めなかったものと分けて出し、対応済みにできる", async ({
  workspace,
  page,
}) => {
  const details = [{ code: "noPrivilege" }];
  const unchecked = { id: "note:notChecked:trigger", code: "notChecked", name: "trigger", details };
  await workspace.open();
  await writeFile(
    beside(workspace),
    JSON.stringify({ formatVersion: 1, database: "mysql", notImported: [unchecked] }),
  );
  await page.reload();
  await button(page, "DDL を作る").click();
  await expect(missing(page)).toContainText("この DDL に含まれないもの(0 件)");
  await expect(missing(page)).toContainText("調べていないもの(1 件)");
  await expect(missing(page)).toContainText("トリガー DB の利用者に見る権限がないので");
  await expect(ddl(page)).toHaveValue(/-- NOT CHECKED: /);
  await button(missing(page), "トリガー を対応済みにする").click();
  await expect(missing(page)).not.toContainText("調べていないもの(");
  await expect(ddl(page)).not.toHaveValue(/NOT CHECKED/);
});

test("調べていないことは、記録を合わせたときだけ足す。選んで取り入れても、記録を作らず、足さない", async ({
  workspace,
  page,
}) => {
  const column = (name: string, position: number) => ({
    ...{ table: "a", name, position, type: "int", nullable: position === 1 ? "NO" : "YES", default: null },
    ...{ extra: "", generation: null, comment: "", collated: 0 },
  });
  /** 書き出した定義。columns は id のうしろのカラム */
  const definition = (columns: string[], checks: object[], privileges: string[]) =>
    JSON.stringify({
      ...{ format: "kasasagi-mysql-1", version: "9.7.4", database: "shop" },
      tables: [{ name: "a", type: "BASE TABLE", engine: "InnoDB", comment: "", options: "" }],
      columns: ["id", ...columns].map((name, n) => column(name, n + 1)),
      ...{
        indexes: null,
        foreignKeys: null,
        checks,
        triggers: null,
        routines: null,
        events: null,
        views: null,
      },
      ...{ databaseCollation: "utf8mb4_bin", serverCollation: "utf8mb4_bin", grantedTables: 0 },
      ...{ globalGrants: null, partialRevokes: 0 },
      databaseGrants: privileges.map((type) => ({ database: "shop", type })),
    });
  const check = [{ table: "a", name: "c", clause: "id > 0" }];
  const all = ["SELECT", "TRIGGER", "EVENT", "EXECUTE"];
  const adopt = async () => {
    await page.getByRole("button", { name: /^選んだ \d+ 件を取り入れる$/ }).click();
    await expect(status(page)).toHaveText("未保存の変更あり");
    await workspace.save();
  };
  await workspace.open(undefined, {}, ["--database", "mysql"]);
  await importSql(page, workspace, definition([], [], all));
  await close(page);
  await workspace.save();
  await compareWith(page, workspace, definition(["x"], check, ["SELECT"]));
  await adopt();
  expect(existsSync(beside(workspace))).toBe(false);

  await importSql(page, workspace, definition(["x"], check, all));
  await close(page);
  await workspace.save();
  expect(await names(workspace)).toEqual(["a.c@a"]);
  const now = definition(["x", "y"], check, ["SELECT"]);
  await compareWith(page, workspace, now);
  await adopt();
  expect(await names(workspace)).toEqual(["a.c@a"]);

  const fit = page.getByRole("region", { name: "取り込めなかったものの記録" });
  await expect(fit).toContainText("記録と違います: 増えた 3 件");
  await button(fit, "記録を今の DB に合わせる").click();
  await expect(page.getByText(`${FILE} を今の DB に合わせました`)).toBeVisible();
  const whole = ["a.c@a", "event@undefined", "routine@undefined", "trigger@undefined"];
  expect((await names(workspace)).sort()).toEqual(whole);
  await close(page);
  await button(page, "DDL を作る").click();
  await button(missing(page), "トリガー を対応済みにする").click();
  await expect(missing(page)).toContainText("調べていないもの(2 件)");
  await close(page);
  await compareWith(page, workspace, now);
  await expect(page.getByText("違いはありません").first()).toBeVisible();
  await expect(fit).toBeHidden();
  expect((await names(workspace)).sort()).toEqual([...whole.slice(0, 3), "trigger@undefined+"]);
});
