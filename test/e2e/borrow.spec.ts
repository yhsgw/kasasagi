// 起動し直したあと、残っていたタブが、新しいタブから token をもらって保存する。新しいタブの返事が遅いときと、
// 返事が来ないとき。PC の混み具合に頼らないよう、返す側の処理を止めるか、待つ側の時計を止めて確かめる。
import { type BrowserContext, expect, type Page } from "@playwright/test";
import { exampleText, test, type Workspace } from "./fixture.ts";

declare global {
  interface Window {
    /** このタブがほかのタブへ送ったものの種類。token の値は残さない */
    sent: string[];
  }
}

const status = (page: Page) => page.getByTestId("status");
const failure = (page: Page) => page.getByText("保存できませんでした: kasasagi が起動し直されています");
const press = (page: Page) => page.keyboard.press("ControlOrMeta+s");
const count = (page: Page, type: string) =>
  page.evaluate((type) => window.sent.filter((x) => x === type).length, type);
const locks = (page: Page) =>
  page.evaluate(async () => (await navigator.locks.query()).held?.map((x) => x.name ?? "") ?? []);
/** 「答えられる」と示しているタブ */
const marks = async (page: Page) => (await locks(page)).filter((name) => name.startsWith("kasasagi.ready."));

/** 編集の残るタブを置いて、起動し直す。新しい URL を返す。before は、起動し直す前にすること */
async function leave(
  page: Page,
  workspace: Workspace,
  context: BrowserContext,
  before = async () => {},
): Promise<string> {
  // サーバーを 2 回起動するので、混んだ環境では時間がかかる
  test.slow();
  await context.addInitScript(() => {
    window.sent = [];
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (message) {
      window.sent.push(message.type);
      post.call(this, message);
    };
  });
  await workspace.open(exampleText);
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await page.getByLabel("テーブルの論理名").fill("受注");
  await page.getByLabel("テーブルの論理名").blur();
  await expect(status(page)).toHaveText("未保存の変更あり");
  await before();
  return workspace.restart();
}

/** 初めてたずねられたとき、stall ミリ秒だけ画面の処理を止める。負の数なら、いつまでも答えない */
async function openStalling(context: BrowserContext, url: string, stall: number): Promise<Page> {
  const fresh = await context.newPage();
  await fresh.addInitScript((stall) => {
    let left = Math.max(stall, 0);
    const listen = BroadcastChannel.prototype.addEventListener;
    BroadcastChannel.prototype.addEventListener = function (
      this: BroadcastChannel,
      type: string,
      handler: (e: MessageEvent) => void,
    ) {
      listen.call(this, type, (e) => {
        const isNeed = (e as MessageEvent).data.type === "need";
        if (isNeed && stall < 0) return;
        const end = performance.now() + (isNeed ? left : 0);
        while (performance.now() < end);
        if (isNeed) left = 0;
        handler(e as MessageEvent);
      });
    } as typeof listen;
  }, stall);
  await fresh.goto(url);
  await expect(fresh.locator(".react-flow__node").first()).toBeVisible();
  return fresh;
}

/** 待つ側の時計を止める。進めるのは clock.runFor だけ */
async function freeze(page: Page): Promise<void> {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
}

test("新しいタブの返事が遅くても、待って保存する。待つ間に 2 回押しても、1 回だけ書く", async ({
  page,
  workspace,
  context,
}) => {
  const url = await leave(page, workspace, context);
  const fresh = await openStalling(context, url, 1500);
  const saves: Promise<number | undefined>[] = [];
  page.on("request", (r) => {
    if (r.method() === "PUT") saves.push(r.response().then((x) => x?.status()));
  });
  await press(page);
  await expect(status(page)).toHaveText("保存中…");
  await press(page);
  await expect(status(page)).toHaveText("保存済み");
  // 起動し直されて断られたものと、token をもらってから書いたもの
  expect(await Promise.all(saves)).toEqual([403, 200]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await workspace.read()).toContain('"受注"');
  // たずねるのも返すのも、1 回だけ
  expect([await count(page, "need"), await count(fresh, "token")]).toEqual([1, 1]);

  // 示すものに、token を入れない
  expect(await marks(page)).toHaveLength(2);
  const names = await locks(page);
  const token = await page.evaluate(() => sessionStorage.getItem("kasasagi.token") as string);
  expect(
    names.filter((name) => name.includes(token) || !/^kasasagi\.(ready|editing)\.[0-9a-f-]{36}$/.test(name)),
  ).toEqual([]);
});

test("答えられるタブがなければ、500 ミリ秒で知らせる。編集は残る", async ({ page, workspace, context }) => {
  await leave(page, workspace, context);
  await freeze(page);
  await press(page);
  await expect.poll(() => count(page, "need")).toBe(1);
  await page.clock.runFor(499);
  await expect(status(page)).toHaveText("保存中…");
  await page.clock.runFor(1);
  await expect(failure(page)).toBeVisible();
  await expect(status(page)).toHaveText("未保存の変更あり");
  expect(await marks(page)).toEqual([]);
});

test("使えない token を持ったままのタブが答えても、長く待たずに知らせる", async ({
  page,
  workspace,
  context,
}) => {
  const stale = await context.newPage();
  // 裏で版をたずねられないと、起動し直されたことに気づかない
  await stale.route("**/revision", (route) => route.abort());
  await leave(page, workspace, context, async () => {
    await stale.goto(page.url());
    await expect(workspace.table("orders")).toBeVisible();
    await expect.poll(() => marks(page)).toHaveLength(2);
  });
  await freeze(page);
  await press(page);
  await expect.poll(() => count(page, "need")).toBe(1);
  await expect.poll(() => count(stale, "token")).toBe(1);
  expect(await marks(page)).toHaveLength(1);
  await page.clock.runFor(500);
  await expect(failure(page)).toBeVisible();
  await expect(status(page)).toHaveText("未保存の変更あり");
});

test("答えられるはずのタブが固まっていても、5 秒で知らせる。次からは長く待たず、答えられるタブを開けば保存できる", async ({
  page,
  workspace,
  context,
}) => {
  const url = await leave(page, workspace, context);
  const stuck = await openStalling(context, url, -1);
  await freeze(page);
  /** 知らせが出るまでに進めた時間 */
  const wait = async () => {
    const asked = await count(page, "need");
    await press(page);
    await expect(status(page)).toHaveText("保存中…");
    await expect.poll(() => count(page, "need")).toBeGreaterThan(asked);
    for (let passed = 0; ; passed += 100) {
      if ((await status(page).textContent()) === "未保存の変更あり") return passed;
      expect(passed).toBeLessThan(20_000);
      await page.clock.runFor(100);
      // 時計を止めている間も、タブどうしのやり取りは進む
      await stuck.waitForTimeout(20);
    }
  };
  const first = await wait();
  expect(first).toBeGreaterThanOrEqual(5000);
  expect(first).toBeLessThan(6000);
  await expect(failure(page)).toBeVisible();
  expect(await wait()).toBeLessThan(1500);

  const fresh = await context.newPage();
  await fresh.goto(url);
  await expect(fresh.locator(".react-flow__node").first()).toBeVisible();
  await press(page);
  await expect(status(page)).toHaveText("保存済み");
  expect(await workspace.read()).toContain('"受注"');
});

test("たずねたあとに使えると分かったタブにも、たずね直して保存する", async ({ page, workspace, context }) => {
  const url = await leave(page, workspace, context);
  const fresh = await context.newPage();
  let go = () => {};
  const ready = new Promise<void>((done) => {
    go = done;
  });
  await fresh.route("**/api/start", async (route) => {
    await ready;
    await route.continue();
  });
  await fresh.goto(url);
  await freeze(page);
  await press(page);
  await expect.poll(() => count(page, "need")).toBe(1);
  // 新しいタブにも届いてから、サーバーの答えを通す
  await fresh.waitForTimeout(100);
  go();
  await expect(fresh.locator(".react-flow__node").first()).toBeVisible();
  expect(await count(fresh, "token")).toBe(0);
  await expect(status(page)).toHaveText("保存中…");
  await page.clock.runFor(500);
  await expect(status(page)).toHaveText("保存済み");
  expect(await count(fresh, "token")).toBe(1);
});

test("Web Locks を使えないブラウザでは、500 ミリ秒だけ待つ。編集は残り、もう一度押せば保存できる", async ({
  page,
  workspace,
  context,
}) => {
  await context.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
  const url = await leave(page, workspace, context);
  await openStalling(context, url, 1500);
  await press(page);
  await expect(failure(page)).toBeVisible();
  await expect(status(page)).toHaveText("未保存の変更あり");
  await expect(async () => {
    await press(page);
    await expect(status(page)).toHaveText("保存済み", { timeout: 3000 });
  }).toPass();
});
