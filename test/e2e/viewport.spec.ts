// 図の表示範囲。開いた直後、取り込んだ直後、全体表示、拡大・縮小、一覧から選んだときの移動。
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { autoLayout } from "../../src/core/layout.ts";
import type { Model } from "../../src/core/model.ts";
import { generateModel } from "../generate.ts";
import { expect, test, type Workspace } from "./fixture.ts";

const library = await readFile("examples/library.kasasagi.json", "utf8");
const TABLES = ["authors", "book_authors", "books", "copies", "loans", "members", "publishers"];
/** 全体が見えているとみなす割合。拡大率の端数で、ちょうど 1 にはならないことがある */
const WHOLE = 0.99;

const zoomIn = (page: Page) => page.locator(".react-flow__controls-zoomin");
const zoomOut = (page: Page) => page.locator(".react-flow__controls-zoomout");
const showAll = (page: Page) => page.locator(".react-flow__controls-fitview");
const pick = (page: Page, name: RegExp) =>
  page.getByRole("navigation", { name: "テーブル一覧" }).getByRole("button", { name }).click();
const scale = (page: Page) =>
  page
    .locator(".react-flow__viewport")
    .evaluate((e) => new DOMMatrixReadOnly(getComputedStyle(e).transform).a);

async function expectAllVisible(workspace: Workspace): Promise<void> {
  for (const name of TABLES) await expect(workspace.table(name)).toBeInViewport({ ratio: WHOLE });
}

/** 図の一部がはみ出すまで拡大する */
async function enlarge(workspace: Workspace, page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) await zoomIn(page).click();
  await expect.poll(() => scale(page)).toBeGreaterThan(1.3);
  await expect(workspace.table("loans")).not.toBeInViewport({ ratio: WHOLE });
}

const withoutLayout = (model: Model): Model => ({ ...model, layout: {} });
const small = withoutLayout(parseModel(library));
const large = withoutLayout(generateModel(100));

const viewport = (page: Page) =>
  page.locator(".react-flow__viewport").evaluate((e) => getComputedStyle(e).transform);

/** 表示が落ち着くまで待って、位置と拡大率を返す */
async function settled(page: Page): Promise<string> {
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await page.waitForTimeout(300);
  return viewport(page);
}

/** 読める大きさで、左上の端から表示している */
async function expectTopLeft(page: Page): Promise<void> {
  expect(await scale(page)).toBeGreaterThanOrEqual(0.4);
  await expect(page.locator(".react-flow__node").first()).toBeInViewport();
  const layout = Object.values(autoLayout(large));
  const [left, top] = [Math.min(...layout.map((p) => p.x)), Math.min(...layout.map((p) => p.y))];
  const corner = await page.locator(".react-flow__viewport").evaluate(
    (e, at) => {
      const m = new DOMMatrixReadOnly(getComputedStyle(e).transform);
      return [m.a * at.left + m.e, m.d * at.top + m.f];
    },
    { left, top },
  );
  for (const gap of corner) {
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(100);
  }
}

const sizes: [string, Model, (workspace: Workspace, page: Page) => Promise<void>][] = [
  ["小さい図は全体", small, (workspace) => expectAllVisible(workspace)],
  ["大きい図は左上", large, (_, page) => expectTopLeft(page)],
];
for (const [title, model, check] of sizes) {
  test(`配置のないファイルを開くと、${title}が、いつも同じ位置で見える`, async ({ workspace, page }) => {
    // 5 回開き直すので、遅い環境では時間がかかる
    test.slow();
    await workspace.open(serializeModel(model));
    const first = await settled(page);
    await check(workspace, page);
    for (let i = 0; i < 4; i++) {
      await page.reload();
      expect(await settled(page)).toBe(first);
    }
  });

  test(`取り込んだ直後は、${title}が、いつも同じ位置で見える`, async ({ workspace, page }) => {
    // 5 回開き直すので、遅い環境では時間がかかる
    test.slow();
    await page.route("**/api/import", (route) => route.fulfill({ json: { model, skipped: [] } }));
    // 保存せずに何度も開き直す。前の編集を、戻すかどうか尋ねる画面を出さない
    await workspace.open(library, { KASASAGI_NO_UNSAVED: "1" });
    const seen: string[] = [];
    // 取り込む前の表示位置や選択に、結果が左右されないこと
    const starts = [
      async () => {},
      async () => enlarge(workspace, page),
      async () => pick(page, /^出版社/),
      async () => {
        for (let i = 0; i < 4; i++) await zoomOut(page).click();
      },
      async () => {},
    ];
    for (const start of starts) {
      await page.reload();
      await settled(page);
      await start();
      await page.getByRole("button", { name: "DB から取り込む" }).click();
      await page.getByRole("button", { name: "置き換えて取り込む" }).click();
      await page.getByRole("button", { name: "閉じる", exact: true }).click();
      seen.push(await settled(page));
      await check(workspace, page);
    }
    expect(new Set(seen).size).toBe(1);
  });
}

test("左上の角に何もない大きい図でも、開くとテーブルが見える", async ({ workspace, page }) => {
  const model = parseModel(library);
  model.layout = Object.fromEntries(TABLES.map((name, i) => [name, { x: 9000 - i * 1500, y: i * 1500 }]));
  await workspace.open(serializeModel(model));
  await settled(page);
  await expect(page.locator(".react-flow__node").first()).toBeInViewport({ ratio: WHOLE });
});

const before: [string, (workspace: Workspace, page: Page) => Promise<void>][] = [
  ["何もしていない", async () => {}],
  ["テーブルを選んだ", async (_, page) => pick(page, /^出版社/)],
  [
    "テーブルを選んで、選択を外した",
    async (_, page) => {
      await pick(page, /^出版社/);
      await page.locator(".react-flow__pane").click({ position: { x: 500, y: 10 } });
      await expect(page.getByRole("region", { name: "テーブルの編集" })).toHaveCount(0);
    },
  ],
  ["テーブルを動かした", async (workspace) => workspace.drag("publishers", 20, 20)],
  ["名前の表示を変えた", async (_, page) => void (await page.getByLabel("名前の表示").selectOption("both"))],
];
for (const [title, prepare] of before) {
  test(`全体表示のボタンで、すべてのテーブルが見える: ${title}あと`, async ({ workspace, page }) => {
    await workspace.open(library);
    await expect(workspace.table("loans")).toBeVisible();
    await prepare(workspace, page);
    await enlarge(workspace, page);
    await showAll(page).click();
    await expectAllVisible(workspace);
  });
}

test("全体表示のボタンで、一度も描いていない画面の外のテーブルまで見える", async ({ workspace, page }) => {
  const model = generateModel(100);
  model.layout = autoLayout(model);
  await workspace.open(serializeModel(model));
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await showAll(page).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(100);
});

test("テーブルを選んだあとも、拡大・縮小と、一覧から選んだテーブルへの移動ができる", async ({
  workspace,
  page,
}) => {
  await workspace.open(library);
  await pick(page, /^出版社/);
  const start = await scale(page);
  await zoomIn(page).click();
  await expect.poll(() => scale(page)).toBeCloseTo(start * 1.2, 2);
  await zoomOut(page).click();
  await expect.poll(() => scale(page)).toBeCloseTo(start, 2);

  await enlarge(workspace, page);
  await pick(page, /^貸出/);
  await expect(workspace.table("loans")).toBeInViewport({ ratio: 0.9 });
  await pick(page, /^著者/);
  await expect(workspace.table("authors")).toBeInViewport({ ratio: 0.9 });
});
