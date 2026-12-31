// 複数のモデルを開く。1 つのタブで扱うモデルは、閉じるまで 1 つ。
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { PACKAGED } from "../program.ts";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

/** 試験用のホーム。フォルダが 2 つと、モデルが 4 つ */
async function home(workspace: Workspace): Promise<(name: string) => string> {
  const root = join(dirname(workspace.path), "home");
  const at = (name: string) => join(root, name);
  for (const name of ["a/shop", "a/billing", "b/shop", "b/deep/x"]) {
    await mkdir(dirname(at(name)), { recursive: true });
    await writeFile(at(`${name}.kasasagi.json`), exampleText.replace("注文日時", `日時 ${name}`));
  }
  return at;
}
const begin = async (page: Page, workspace: Workspace, at: (name: string) => string, ...names: string[]) => {
  workspace.targets = names.map(at);
  await page.goto(await workspace.start({ HOME: at("") }, []));
};
const orders = (page: Page) => page.locator('.react-flow__node[data-id="orders"]');
const status = (page: Page) => page.getByTestId("status");
const fileName = (page: Page) => page.locator(".file-name strong");
const folder = (page: Page) => page.locator(".file-name small");
const picker = (page: Page) => page.getByRole("dialog", { name: "モデルを開く" });
const tokenOf = (page: Page) => page.evaluate(() => sessionStorage.getItem("kasasagi.token"));

async function edit(page: Page, name = "受注"): Promise<void> {
  await orders(page).click({ position: { x: 40, y: 10 } });
  await page.getByLabel("テーブルの論理名").fill(name);
  await page.getByLabel("テーブルの論理名").blur();
  await expect(status(page)).toHaveText("未保存の変更あり");
}
async function save(page: Page): Promise<void> {
  await page.keyboard.press("ControlOrMeta+s");
  await expect(status(page)).toHaveText("保存済み");
}
/** 2 つの開く方法。引数で渡したものは、起動直後の画面の「渡したもの」から選ぶ */
const WAYS: [string, string[]][] = [
  ["引数で 2 つ渡す", ["a/shop.kasasagi.json", "a/billing.kasasagi.json"]],
  ["引数で 1 つ渡し、もう 1 つは「開く」で選ぶ", ["a/shop.kasasagi.json"]],
];
async function beginBoth(page: Page, workspace: Workspace, at: (name: string) => string, names: string[]) {
  await begin(page, workspace, at, ...names);
  if (names.length > 1) {
    await page.getByRole("region", { name: "渡したもの" }).getByRole("link", { name: /shop/ }).click();
  }
  await expect(fileName(page)).toHaveText("shop.kasasagi.json");
}
/** 「開く」で選び、開いたタブを返す */
async function pick(page: Page, ...names: string[]): Promise<Page> {
  await expect(orders(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+o");
  const popup = page.waitForEvent("popup");
  for (const name of names) {
    await picker(page)
      .getByRole(name.endsWith("/") ? "button" : "link", { name, exact: true })
      .click();
  }
  const opened = await popup;
  await expect(orders(opened)).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
  return opened;
}
const pages = (context: BrowserContext) => context.pages().length;

for (const [way, names] of WAYS)
  test(`${way}: 別のタブに開く。編集は残り、もう一度選ぶと、読み直さずにそのタブへ移る`, async ({
    page,
    workspace,
    context,
  }) => {
    const at = await home(workspace);
    await beginBoth(page, workspace, at, names);
    await edit(page);
    const other = await pick(page, "billing.kasasagi.json");
    await expect(fileName(other)).toHaveText("billing.kasasagi.json");
    await expect(status(page)).toHaveText("未保存の変更あり");
    await edit(other, "請求");

    await page.keyboard.press("ControlOrMeta+o");
    await expect(picker(page).getByRole("link", { name: /^shop/ })).toContainText("このタブ");
    const row = picker(page).getByRole("link", { name: /^billing/ });
    await expect(row).toContainText("別のタブで開いています");
    await row.click();
    await expect(picker(page)).toHaveCount(0);
    expect(pages(context)).toBe(2);
    await expect(status(other)).toHaveText("未保存の変更あり");
    // 開いたタブからも、元のタブへ戻れる
    await other.keyboard.press("ControlOrMeta+o");
    await picker(other).getByRole("link", { name: /^shop/ }).click();
    await expect(picker(other)).toHaveCount(0);
    expect(pages(context)).toBe(2);
    await expect(status(page)).toHaveText("未保存の変更あり");

    await save(other);
    await save(page);
    expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toContain('"受注"');
    expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).not.toContain('"請求"');
    expect(await readFile(at("a/billing.kasasagi.json"), "utf8")).toContain('"請求"');
  });

test("フォルダを移って、同じ名前の別のモデルを開ける。どちらかは、フォルダの名前で分かる", async ({
  page,
  workspace,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await expect(folder(page)).toHaveText("~/a");
  // ファイル名が出た直後は、まだキーを受け付けていないことがある。図のテーブルは、受け付けたあとに出る
  await expect(orders(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+o");
  await picker(page).getByRole("button", { name: "上のフォルダ" }).click();
  // 戻ってきたフォルダが選ばれている
  await expect(picker(page).getByRole("button", { name: "a/" })).toBeFocused();
  await expect(picker(page).getByRole("button", { name: "上のフォルダ" })).toHaveCount(0);
  await picker(page).getByRole("button", { name: "b/" }).click();
  const popup = page.waitForEvent("popup");
  await picker(page).getByRole("link", { name: "shop.kasasagi.json" }).click();
  const other = await popup;
  await expect(folder(other)).toHaveText("~/b");
  await edit(other);
  await save(other);
  expect(await readFile(at("b/shop.kasasagi.json"), "utf8")).toContain('"受注"');
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).not.toContain('"受注"');
});

test("フォルダを渡すと一覧が出て、同じタブで開く。戻る操作でも、編集を黙って捨てない", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a");
  await expect(page.getByRole("heading", { name: "モデルを開く" })).toBeVisible();
  await expect(page).toHaveTitle("モデルを開く - kasasagi");
  await expect(page.getByRole("link", { name: "billing.kasasagi.json" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(fileName(page)).toHaveText("shop.kasasagi.json");
  expect(pages(context)).toBe(1);
  await edit(page);

  const asked: string[] = [];
  page.on("dialog", (d) => {
    asked.push(d.type());
    void d.dismiss();
  });
  // 戻る、URL の書き換え、# の付いた URL
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(["beforeunload"]);
  const id = new URL(page.url()).searchParams.get("model") as string;
  await page.evaluate(
    (to) => {
      location.href = to;
    },
    `/?model=${"x".repeat(22)}`,
  );
  await expect.poll(() => asked).toHaveLength(2);
  await page.evaluate(() => {
    location.hash = "code=x";
  });
  await expect(page).toHaveURL(new RegExp(`\\?model=${id}$`));
  await expect(status(page)).toHaveText("未保存の変更あり");
  await save(page);
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toContain('"受注"');
});

test("モデルが 1 つのフォルダは、すぐに開く。2 つ以上渡すと、渡したものの一覧が出る", async ({
  page,
  workspace,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "b/deep");
  await expect(fileName(page)).toHaveText("x.kasasagi.json");
  workspace.targets = ["a", "b/shop.kasasagi.json", "b/new.kasasagi.json", "b/../a"].map(at);
  await page.goto(await workspace.restart({ HOME: at("") }));
  const given = page.getByRole("region", { name: "渡したもの" });
  await expect(given.getByRole("listitem")).toHaveText([
    "~/a/",
    "~/b/shop.kasasagi.json",
    /^~\/b\/new\.kasasagi\.json\s*新規$/,
  ]);
  await expect(given.getByRole("button", { name: "~/a/" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: "billing.kasasagi.json" })).toBeFocused();
  await given.getByRole("link", { name: /new/ }).click();
  await expect(page.getByRole("dialog", { name: "どの DB のモデルを作りますか" })).toBeVisible();
});

test("読み直しても、複製しても、同じモデルに戻る。別のモデルの場所は使わない", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  const other = await pick(page, "billing.kasasagi.json");
  await other.reload();
  await expect(fileName(other)).toHaveText("billing.kasasagi.json");
  await expect(other).toHaveURL(/\/\?model=[\w-]{22}$/);

  // 元のタブの保存領域が写ったまま、別のモデルの URL を開いた形
  const mixed = await context.newPage();
  await mixed.addInitScript(
    (saved) => sessionStorage.setItem("kasasagi.place", saved),
    (await page.evaluate(() => sessionStorage.getItem("kasasagi.place"))) as string,
  );
  await mixed.goto(other.url());
  await expect(fileName(mixed)).toHaveText("billing.kasasagi.json");
  // 起動し直して番号が知られていないと、写ってきた場所では開かない
  await mixed.goto("about:blank");
  await page.goto(await workspace.restart({ HOME: at("") }));
  await expect(orders(page)).toBeVisible();
  await mixed.goto(other.url());
  await expect(mixed.getByRole("alert")).toContainText("まだ開かれていません");
  await mixed.getByRole("link", { name: "ほかのモデルを選ぶ" }).click();
  await expect(mixed.getByRole("heading", { name: "モデルを開く" })).toBeVisible();
  // 場所を覚えているタブは、読み直すと、もう一度開いてもらえる
  await other.reload();
  await expect(fileName(other)).toHaveText("billing.kasasagi.json");
});

test("同じモデルを 2 つのタブで開くと知らせ、あとから保存した方で違いを出す。閉じると知らせが消える", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await expect(orders(page)).toBeVisible();
  const text = "このモデルは、別のタブでも開いています";
  await expect(page.getByText(text)).toHaveCount(0);
  const copy = await context.newPage();
  await copy.goto(page.url());
  await expect(orders(copy)).toBeVisible();
  for (const p of [page, copy]) await expect(p.getByText(text)).toBeVisible();
  await edit(page);
  await edit(copy, "発注");
  await save(copy);
  await page.keyboard.press("ControlOrMeta+s");
  const conflict = page.getByRole("dialog", { name: "ファイルが他で変更されています" });
  await expect(conflict.getByRole("option")).not.toHaveCount(0);
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toContain('"発注"');
  await copy.close();
  await expect(page.getByText(text)).toHaveCount(0);
});

for (const [way, names] of WAYS)
  test(`${way}: 起動し直すと、残っていた 2 つのタブが、新しいタブから token をもらって保存できる`, async ({
    page,
    workspace,
    context,
  }) => {
    // 2 つのタブを開き、サーバーを起動し直すので、混んだ環境では時間がかかる
    test.slow();
    const at = await home(workspace);
    await beginBoth(page, workspace, at, names);
    const other = await pick(page, "billing.kasasagi.json");
    await edit(page);
    await edit(other, "請求");
    const [old, url] = [await tokenOf(page), await workspace.restart({ HOME: at("") })];

    // 古い token を持つタブどうしでは、たずね合っても直らず、やり取りが続かない
    let sent = 0;
    for (const p of [page, other]) {
      p.on("request", (r) => {
        if (r.url().includes("/api/")) sent++;
      });
      await p.keyboard.press("ControlOrMeta+s");
      await expect(p.getByText("保存できませんでした")).toContainText("#token= の付いた URL を別のタブで");
    }
    const after = sent;
    expect(after).toBeLessThan(10);
    await page.waitForTimeout(800);
    expect(sent).toBe(after);

    const fresh = await context.newPage();
    await fresh.goto(url);
    await expect(fresh.locator(".app, .start").first()).toBeVisible();
    await save(page);
    await save(other);
    expect(await tokenOf(page)).toBe(await tokenOf(fresh));
    expect(await tokenOf(page)).not.toBe(old);
    expect(await readFile(at("a/billing.kasasagi.json"), "utf8")).toContain('"請求"');
    // token と場所を、URL とタブを閉じても残る場所に置かない
    const kept = await page.evaluate(() =>
      JSON.stringify([location.href, { ...localStorage }, document.cookie]),
    );
    expect(kept).not.toContain((await tokenOf(page)) as string);
    expect(kept).not.toContain(at("a"));
    expect(workspace.output).not.toContain(at("a"));
  });

test("2 回起動し直すと、古い token を使えると思っているタブが先に答えても、新しい方を使う", async ({
  page,
  workspace,
  context,
}) => {
  // サーバーを 3 回起動し、開き直すので、混んだ環境では時間がかかる
  test.slow();
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await edit(page);
  const tokens = [await tokenOf(page)];
  for (let i = 0; i < 2; i++) {
    const tab = await context.newPage();
    // 新しい token を持つタブの答えを、あとにする
    await tab.addInitScript((wait) => {
      const post = BroadcastChannel.prototype.postMessage;
      BroadcastChannel.prototype.postMessage = function (message) {
        setTimeout(() => post.call(this, message), wait);
      };
    }, i * 200);
    await tab.goto(await workspace.restart({ HOME: at("") }));
    await expect(orders(tab)).toBeVisible();
    tokens.push(await tokenOf(tab));
  }
  expect(new Set(tokens).size).toBe(3);
  await save(page);
  expect(await tokenOf(page)).toBe(tokens[2]);
});

test("同じポートで別の範囲の kasasagi が動いていたら、編集を残して案内し、元に戻せば保存できる", async ({
  page,
  workspace,
  context,
}) => {
  // サーバーを 3 回起動し、開き直すので、混んだ環境では時間がかかる
  test.slow();
  test.skip(PACKAGED, "コンテナ用の指定は、パッケージでは受け取らない");
  const at = await home(workspace);
  // コンテナ版と同じ、渡したフォルダの中だけを開ける形
  const only = ["--prefix", dirname(workspace.path)];
  workspace.targets = [at("a")];
  await page.goto(await workspace.start({}, only));
  await page.getByRole("link", { name: "shop.kasasagi.json" }).click();
  await expect(folder(page)).toHaveText("home/a");
  await edit(page);

  const open = async (target: string) => {
    workspace.targets = [at(target)];
    const url = await workspace.restart({}, only);
    const fresh = await context.newPage();
    await fresh.goto(url);
    await expect(fresh.locator(".app, .start").first()).toBeVisible();
    return fresh;
  };
  const fresh = await open("b");
  await page.keyboard.press("ControlOrMeta+s");
  const problem = page.getByText("保存できませんでした");
  await expect(problem).toContainText("編集は、このタブに残っています");
  await expect(problem).toContainText(`--port ${new URL(page.url()).port}`);
  await expect(status(page)).toHaveText("未保存の変更あり");
  await fresh.close();
  await open("a");
  await save(page);
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toContain('"受注"');
  expect(await readFile(at("b/shop.kasasagi.json"), "utf8")).not.toContain('"受注"');
});

test("キーボードだけで選び、閉じると元の場所に戻る。狭い画面でも、はみ出さない", async ({
  page,
  workspace,
}) => {
  const at = await home(workspace);
  await mkdir(at("a/empty"));
  await writeFile(at(`a/${"長い名前".repeat(18)}.kasasagi.json`), exampleText);
  await writeFile(at("a/x\u202ey\nz.kasasagi.json"), exampleText);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await page.setViewportSize({ width: 360, height: 600 });
  const button = page.locator(".file-name");
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: /^開く/ })).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = picker(page);
  await expect(dialog.getByRole("link", { name: /shop/ })).toBeFocused();
  await expect(dialog.getByRole("link", { name: /shop/ })).toHaveAttribute("aria-current", "page");
  await expect(dialog.getByText("x\\u202ey\\nz.kasasagi.json")).toBeVisible();
  await expect(dialog.getByRole("status")).toHaveText("フォルダ 1、モデル 4");
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  await page.keyboard.press("Home");
  await expect(dialog.getByRole("button", { name: "empty/" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByText("モデルはありません")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "上のフォルダ" })).toBeFocused();
  await page.keyboard.press("Backspace");
  await expect(dialog.getByRole("button", { name: "empty/" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  // 入力の途中でも、ブラウザの「ファイルを開く」にせず、「開く」を出す
  await page.setViewportSize({ width: 1400, height: 900 });
  await orders(page).click({ position: { x: 40, y: 10 } });
  await page.getByLabel("テーブルの論理名").press("ControlOrMeta+o");
  await expect(dialog.getByRole("status")).toHaveText("フォルダ 1、モデル 4");
});

test("新しいタブを止められたら、リンクを出す。Ctrl を押しながらでも開ける", async ({
  page,
  workspace,
  context,
}) => {
  const at = await home(workspace);
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await edit(page);
  await page.keyboard.press("ControlOrMeta+o");
  const row = picker(page).getByRole("link", { name: /billing/ });
  await row.click();
  const [other] = await Promise.all([
    context.waitForEvent("page"),
    picker(page).getByRole("link", { name: "ここを押して開いてください" }).click(),
  ]);
  await expect(fileName(other)).toHaveText("billing.kasasagi.json");
  await page.keyboard.press("ControlOrMeta+o");
  const [third] = await Promise.all([
    context.waitForEvent("page"),
    row.click({ modifiers: ["ControlOrMeta"] }),
  ]);
  await expect(fileName(third)).toHaveText("billing.kasasagi.json");
  await expect(status(page)).toHaveText("未保存の変更あり");
});

test("開いているファイルがなくなったら、保存を止める。読み直しても、空のモデルにしない", async ({
  page,
  workspace,
}) => {
  const at = await home(workspace);
  await begin(page, workspace, at, "a/shop.kasasagi.json");
  await edit(page);
  await rename(at("a/shop.kasasagi.json"), at("a/moved.kasasagi.json"));
  await page.keyboard.press("ControlOrMeta+s");
  const dialog = page.getByRole("dialog", { name: "ファイルが他で変更されています" });
  await expect(dialog).toContainText("ファイルがなくなっています");
  await dialog.getByRole("button", { name: "上書きする" }).click();
  await expect(status(page)).toHaveText("保存済み");
  expect(await readFile(at("a/shop.kasasagi.json"), "utf8")).toContain('"受注"');
  await rm(at("a/shop.kasasagi.json"));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("ファイルがなくなっています: shop.kasasagi.json");
});

test("読むと内容が消えるモデルは、場所を示して断り、ファイルを変えない。直せば開ける", async ({
  page,
  workspace,
}) => {
  const at = await home(workspace);
  const path = at("a/billing.kasasagi.json");
  const name = '"name": "orders"';
  await writeFile(path, exampleText.replace(name, `${name}, ${name}`));
  await begin(page, workspace, at, "a");
  await page.getByRole("link", { name: "billing.kasasagi.json" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("同じ項目が 2 回以上書かれているところがあります");
  await expect(alert.getByRole("listitem")).toHaveText(
    /^tables\[1\]\(orders\)\.name: \d+ 行目の \d+ 文字目に、同じ項目がもう一度書かれています/,
  );
  const lossy = Buffer.from(exampleText.replace('"注文"', '"\u0001"')).map((b) => (b === 1 ? 0xff : b));
  await writeFile(path, lossy);
  await page.getByRole("button", { name: "もう一度開く" }).click();
  await expect(alert).toContainText("UTF-8 ではない文字があるので、読めません");
  expect((await readFile(path)).equals(lossy)).toBe(true);
  await writeFile(path, exampleText);
  await page.getByRole("button", { name: "もう一度開く" }).click();
  await expect(orders(page)).toBeVisible();
});

test("知らない項目のあるファイルは、開くときも、開いている間に変わったときも、そこで使える項目を知らせる", async ({
  page,
  workspace,
}) => {
  const wrong = exampleText.replace('"name": "orders",', '"name": "orders", "colums": [],');
  const usable = "name、logicalName、comment、columns、primaryKey、uniques、indexes";
  const told = `認識されていないキー: "colums"。ここで使える項目は、${usable} です`;
  await workspace.open(wrong);
  await expect(page.getByRole("alert").getByRole("listitem")).toHaveText(`tables[1](orders): ${told}`);

  await writeFile(workspace.path, exampleText);
  await page.getByRole("button", { name: "もう一度開く" }).click();
  await expect(orders(page)).toBeVisible();
  await writeFile(workspace.path, wrong);
  await expect(page.getByRole("region", { name: "ファイルの変更" })).toContainText(told, { timeout: 15_000 });
  await expect(orders(page)).toBeVisible();
});

test("壊れたモデルが混ざっていても、ほかは開ける", async ({ page, workspace }) => {
  const at = await home(workspace);
  await writeFile(at("a/billing.kasasagi.json"), "{");
  await begin(page, workspace, at, "a");
  await page.getByRole("link", { name: "billing.kasasagi.json" }).click();
  await expect(page.getByRole("alert")).toContainText("JSON として読めません");
  await page.getByRole("link", { name: "ほかのモデルを選ぶ" }).click();
  await page.getByRole("link", { name: "shop.kasasagi.json" }).click();
  await expect(orders(page)).toBeVisible();
});
