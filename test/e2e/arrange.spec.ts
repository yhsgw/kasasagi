// テーブルの置き場所と並べ方。

import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { type NameMode, tableSize } from "../../src/core/geometry.ts";
import { emptyModel } from "../../src/core/model.ts";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

const library = await readFile("examples/library.kasasagi.json", "utf8");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const editor = (page: Page) => page.locator("section.editor");
const view = (page: Page) =>
  page.locator(".react-flow__viewport").evaluate((e) => getComputedStyle(e).transform);
const height = (page: Page) => page.locator(".canvas").evaluate((e) => (e as HTMLElement).offsetHeight);
const selected = (page: Page) => page.locator(".table-node.selected");

async function layout(workspace: Workspace) {
  await workspace.save();
  return parseModel(await workspace.read()).layout;
}

function overlaps(text: string, mode: NameMode): string[] {
  const model = parseModel(text);
  const boxes = model.tables.map((t) => ({
    name: t.name,
    ...(model.layout[t.name] ?? { x: 0, y: 0 }),
    ...tableSize(model, t, mode),
  }));
  return boxes.flatMap((a, i) =>
    boxes
      .slice(i + 1)
      .filter(
        (b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height,
      )
      .map((b) => `${a.name} と ${b.name}`),
  );
}

/** 続けて作ったときにできるはずのファイル。テーブルごとに、id のほかに 9 カラムある */
function entities(count: number): string {
  const names = Array.from({ length: count }, (_, i) => `entity_${i + 1}`);
  const columns = Array.from({ length: 9 }, (_, i) => ({ name: `attribute_${i + 1}`, type: "text" }));
  return serializeModel({
    ...emptyModel("shop"),
    schema: "public",
    tables: names.map((name) => ({
      name,
      columns: [{ name: "id", type: "bigint", notNull: true, identity: "always" }, ...columns],
      primaryKey: { columns: ["id"] },
    })),
    layout: Object.fromEntries(names.map((name, i) => [name, { x: 354 + 400 * i, y: 213 }])),
  });
}

async function addEntities(workspace: Workspace, page: Page, from: number, to: number): Promise<void> {
  for (let t = from; t <= to; t++) {
    await page.keyboard.press("n");
    await expect(field(page, "テーブルの物理名")).toBeFocused();
    await page.keyboard.type(`entity_${t}`);
    await page.keyboard.press("Enter");
    for (let c = 1; c < 10; c++) {
      await expect(field(page, "新しいカラムの物理名")).toBeFocused();
      await page.keyboard.type(`attribute_${c}`);
      await page.keyboard.press("Enter");
    }
    await page.keyboard.press("Escape");
    await expect(workspace.table(`entity_${t}`)).toBeInViewport();
  }
  await workspace.save();
  for (const mode of ["logical", "physical", "both"] as const) {
    expect(overlaps(await workspace.read(), mode)).toEqual([]);
  }
}

// 続けて入力する量が多く、描画が遅い環境では時間がかかるので、2 つに分ける。
// 前半の結果と後半のはじまりは、同じモデルなので、合わせると 10 テーブルを続けて作ったことになる
test("10 テーブルを続けて作り、カラムを入れても、重ならない: 1〜5", async ({ workspace, page }) => {
  test.slow();
  await workspace.open();
  await expect(page.locator(".react-flow")).toBeFocused();
  await addEntities(workspace, page, 1, 5);
  expect(await workspace.read()).toBe(entities(5));
});

test("10 テーブルを続けて作り、カラムを入れても、重ならない: 6〜10", async ({ workspace, page }) => {
  test.slow();
  await workspace.open(entities(5));
  // 次のテーブルは、選んでいるテーブルの隣に置く
  await workspace.table("entity_5").click();
  await expect(selected(page)).toHaveCount(1);
  await addEntities(workspace, page, 6, 10);
  expect(await workspace.read()).toBe(entities(10));
});

test("続けてドラッグしても、図の位置と高さが変わらず、編集欄も開かない", async ({ workspace, page }) => {
  // 11 回ドラッグし、毎回、図が動かないことを見るので、混んだ環境では時間がかかる
  test.slow();
  await workspace.open(library);
  await expect(workspace.table("loans")).toBeVisible();
  await page.waitForTimeout(300);
  const before = [await view(page), await height(page)];
  const names = ["authors", "books", "copies", "loans", "members"];
  for (let i = 0; i < 10; i++) {
    const name = names[i % names.length] as string;
    await workspace.drag(name, i % 2 ? 24 : -18, i % 3 ? 16 : -22);
    await expect(selected(page)).toHaveCount(1);
    await page.waitForTimeout(50);
    expect([await view(page), await height(page)], `${i + 1} 回目`).toEqual(before);
  }
  await expect(editor(page)).toHaveCount(0);
  // クリックなら開く
  await workspace.table("books").click({ position: { x: 40, y: 10 } });
  await expect(field(page, "テーブルの物理名")).toHaveValue("books");
  // 開いているときにほかのテーブルを動かしても、図は動かない
  await page.waitForTimeout(100);
  const opened = [await view(page), await height(page)];
  await workspace.drag("authors", 20, 20);
  await page.waitForTimeout(100);
  expect([await view(page), await height(page)]).toEqual(opened);
  // 何もないところを押すと閉じる
  await page.locator(".react-flow__pane").click({ position: { x: 3, y: 3 } });
  await expect(editor(page)).toHaveCount(0);
});

test("並べ直しは、選んだものだけか全体に効き、1 回で戻せる", async ({ workspace, page }) => {
  const model = parseModel(library);
  model.tables.forEach((t, i) => {
    model.layout[t.name] = { x: i * 30, y: i * 60 };
  });
  await workspace.open(JSON.stringify(model));
  await expect(workspace.table("loans")).toBeVisible();
  await button(page, "並べ直す").click();
  await workspace.save();
  expect(overlaps(await workspace.read(), "both")).toEqual([]);
  for (const t of model.tables) await expect(workspace.table(t.name)).toBeInViewport();
  await button(page, "元に戻す").click();
  expect(await layout(workspace)).toEqual(model.layout);

  const first = model.tables[0]?.name as string;
  const last = model.tables.at(-1)?.name as string;
  await workspace.table(first).click({ position: { x: 20, y: 8 } });
  await button(page, "全体を表示").click();
  await workspace.table(last).click({ position: { x: 60, y: 15 }, modifiers: ["ControlOrMeta"] });
  await expect(selected(page)).toHaveCount(2);
  await button(page, "並べ直す").click();
  const after = await layout(workspace);
  const moved = model.tables
    .map((t) => t.name)
    .filter((n) => {
      const [a, b] = [after[n], model.layout[n]];
      return a?.x !== b?.x || a?.y !== b?.y;
    });
  expect(moved.length).toBeGreaterThan(0);
  expect([first, last]).toEqual(expect.arrayContaining(moved));
});

test("選んだテーブルを、左、上、等間隔にそろえる", async ({ workspace, page }) => {
  const model = parseModel(library);
  model.tables.forEach((t, i) => {
    model.layout[t.name] = { x: (i % 3) * 420 + i * 7, y: Math.floor(i / 3) * 300 + i * 9 };
  });
  await workspace.open(JSON.stringify(model));
  await expect(page.getByRole("group", { name: "選んだテーブルの整列" })).toHaveCount(0);
  await expect(page.locator(".react-flow")).toBeFocused();
  await page.keyboard.press("Control+a");
  await expect(selected(page)).toHaveCount(model.tables.length);
  const xs = Object.values(model.layout).map((p) => p.x);
  await button(page, "左にそろえる").click();
  const left = await layout(workspace);
  expect(new Set(Object.values(left).map((p) => p.x))).toEqual(new Set([Math.min(...xs)]));
  expect(overlaps(await workspace.read(), "both")).toEqual([]);
  await button(page, "等間隔に並べる").click();
  const boxes = model.tables
    .map((t) => ({ ...t, height: tableSize(model, t, "both").height }))
    .map((t) => ({ name: t.name, height: t.height }));
  const even = await layout(workspace);
  const sorted = boxes.map((b) => ({ ...b, y: even[b.name]?.y ?? 0 })).sort((a, b) => a.y - b.y);
  const gaps = sorted.slice(1).map((b, i) => b.y - (sorted[i]?.y ?? 0) - (sorted[i]?.height ?? 0));
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  await button(page, "上にそろえる").click();
  expect(new Set(Object.values(await layout(workspace)).map((p) => p.y)).size).toBe(1);
  expect(overlaps(await workspace.read(), "both")).toEqual([]);
});

test("Shift+1 で全体、Shift+2 で選んだテーブルを表示する", async ({ workspace, page }) => {
  const model = parseModel(exampleText);
  model.layout = { customers: { x: 0, y: 0 }, orders: { x: 5000, y: 3000 } };
  await workspace.open(JSON.stringify(model));
  await expect(page.locator(".react-flow")).toBeFocused();
  await page.getByRole("navigation").getByRole("button", { name: /^注文/ }).click();
  await expect(workspace.table("customers")).toHaveCount(0);
  await workspace.table("orders").focus();
  await page.keyboard.press("Shift+Digit1");
  await expect(workspace.table("customers")).toBeInViewport();
  await expect(workspace.table("orders")).toBeInViewport();
  await page.keyboard.press("Shift+Digit2");
  await expect(workspace.table("orders")).toBeInViewport({ ratio: 0.99 });
  await expect(workspace.table("customers")).toHaveCount(0);
});
