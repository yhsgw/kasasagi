// 画面の描画が操作に追いつかないとき。描画を止めたまま操作を進め、あとで再開する。

import type { Page } from "@playwright/test";
import { expect, test } from "./fixture.ts";

const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const pick = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("button", { name, exact: true }).click();

type Frames = { hold(): void; release(): void };
const frames = (page: Page, action: keyof Frames) =>
  page.evaluate((a) => (window as unknown as { frames: Frames }).frames[a](), action);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    let held: Map<number, FrameRequestCallback> | undefined;
    let id = 0;
    window.requestAnimationFrame = (f) => {
      if (!held) return request(f);
      held.set(--id, f);
      return id;
    };
    window.cancelAnimationFrame = (n) => {
      if (!held?.delete(n)) cancel(n);
    };
    const release = () => {
      const waiting = [...(held?.values() ?? [])];
      held = undefined;
      for (const f of waiting) request(f);
    };
    Object.assign(window, { frames: { hold: () => (held ??= new Map()), release } });
  });
});

/** 横に離して並べた t1〜t6。t4 から先は、開いたときには見えない */
const row = JSON.stringify({
  format: "kasasagi",
  formatVersion: 1,
  name: "row",
  database: "postgresql",
  schema: "public",
  tables: [1, 2, 3, 4, 5, 6].map((n) => ({
    name: `t${n}`,
    columns: [{ name: "id", type: "bigint", notNull: true }],
    primaryKey: { columns: ["id"] },
  })),
  relations: [],
  layout: Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`t${n}`, { x: n * 1000, y: 0 }])),
});

test("続けて作って名前を付けても、新しいテーブルが見える", async ({ workspace, page }) => {
  await workspace.open();
  await expect(page.locator(".react-flow")).toBeFocused();
  for (let t = 1; t <= 6; t++) {
    await frames(page, "hold");
    await page.keyboard.press("n");
    await page.keyboard.type(`entity_${t}`);
    await page.keyboard.press("Enter");
    await expect(field(page, "テーブルの物理名")).toHaveValue(`entity_${t}`);
    await frames(page, "release");
    await page.keyboard.press("Escape");
    await expect(workspace.table(`entity_${t}`)).toBeInViewport();
  }
});

test("検索から追加して名前を変えても、新しいテーブルが見える", async ({ workspace, page }) => {
  await workspace.open(row);
  // 一覧は、図の準備が終わる前に出る。先に押すと、図が動かない
  await expect(page.locator(".react-flow")).toBeFocused();
  await pick(page, "t3");
  await expect(workspace.table("t3")).toBeInViewport();
  for (const name of ["first", "second", "third", "fourth"]) {
    await frames(page, "hold");
    await page.keyboard.press("Control+k");
    await page.keyboard.type(`${name}_draft`);
    await page.keyboard.press("Enter");
    await expect(field(page, "テーブルの物理名")).toBeFocused();
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await expect(field(page, "テーブルの物理名")).toHaveValue(name);
    await frames(page, "release");
    await expect(workspace.table(name)).toBeInViewport();
  }
});

test("検索で移ってすぐ編集を始めても、フォーカスを奪われない", async ({ workspace, page }) => {
  await workspace.open(row);
  await expect(workspace.table("t1")).toBeVisible();
  await frames(page, "hold");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("t6");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(field(page, "テーブルの物理名")).toBeFocused();
  await page.keyboard.type("ren");
  await frames(page, "release");
  await expect(workspace.table("t6")).toBeInViewport();
  await page.waitForTimeout(300);
  await page.keyboard.type("amed");
  await page.keyboard.press("Enter");
  await expect(workspace.table("renamed")).toBeInViewport();
});

test("編集欄から検索で移ってすぐ打ったキーが、前の欄に入らない", async ({ workspace, page }) => {
  await workspace.open(row);
  await pick(page, "t1");
  await field(page, "テーブルの物理名").focus();
  const entries = page.getByRole("navigation").getByRole("button");
  const before = await entries.count();
  await frames(page, "hold");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("t6");
  await page.keyboard.press("Enter");
  await page.keyboard.press("n");
  await frames(page, "release");
  await expect(entries).toHaveCount(before + 1);
});

test("元に戻してすぐ名前を変えても、戻ったテーブルが見える", async ({ workspace, page }) => {
  await workspace.open(row);
  await pick(page, "t6");
  await page.locator(".react-flow").focus();
  await page.keyboard.press("Delete");
  await pick(page, "t1");
  await expect(workspace.table("t1")).toBeInViewport();
  await page.locator(".react-flow").focus();
  await frames(page, "hold");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Enter");
  await expect(field(page, "テーブルの物理名")).toBeFocused();
  await page.keyboard.type("back");
  await page.keyboard.press("Enter");
  await expect(field(page, "テーブルの物理名")).toHaveValue("back");
  await frames(page, "release");
  await expect(workspace.table("back")).toBeInViewport();
});

test("使っていた欄が元に戻して消えても、すぐに図のキーを使える", async ({ workspace, page }) => {
  await workspace.open(row);
  const entries = page.getByRole("navigation").getByRole("button");
  await page.locator(".react-flow").focus();
  await page.keyboard.press("n");
  await expect(field(page, "テーブルの物理名")).toBeFocused();
  const before = await entries.count();
  await frames(page, "hold");
  await page.keyboard.press("Control+z");
  await expect(entries).toHaveCount(before - 1);
  await page.keyboard.press("n");
  await expect(entries).toHaveCount(before);
  await frames(page, "release");
});

test("並べ直してすぐ別の操作をしても、並べたテーブルが見える", async ({ workspace, page }) => {
  await workspace.open(row);
  // 一覧は、図の準備が終わる前に出る。先に押すと、図が動かない
  await expect(page.locator(".react-flow")).toBeFocused();
  await pick(page, "t6");
  await expect(workspace.table("t6")).toBeInViewport();
  await frames(page, "hold");
  await page.getByRole("button", { name: "並べ直す", exact: true }).click();
  await page.locator(".react-flow").focus();
  await page.keyboard.press("Control+a");
  await frames(page, "release");
  await expect(workspace.table("t1")).toBeInViewport();
});
