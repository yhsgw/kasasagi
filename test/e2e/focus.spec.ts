// 縮小したときの名前、関係の強調、表示の細かさ、編集欄の高さ。
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { serializeModel } from "../../src/core/file.ts";
import { autoLayout } from "../../src/core/layout.ts";
import { generateModel } from "../generate.ts";
import { exampleText, expect, test } from "./fixture.ts";

const library = await readFile("examples/library.kasasagi.json", "utf8");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const editorHeight = (page: Page) =>
  page.locator(".editor-dock").evaluate((e) => (e as HTMLElement).offsetHeight);

function manyTables() {
  const model = generateModel(77);
  model.layout = autoLayout(model);
  return model;
}

test("77 テーブルを全体表示しても、すべての名前が 10px 以上で枠に収まる", async ({ workspace, page }) => {
  await workspace.open(serializeModel(manyTables()));
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await button(page, "全体を表示").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(77);
  const titles = await page.locator(".table-node .table-title").evaluateAll((all) => {
    const view = document.querySelector(".react-flow__viewport") as Element;
    const zoom = new DOMMatrixReadOnly(getComputedStyle(view).transform).a;
    return all.map((e) => {
      const node = e.closest(".table-node") as HTMLElement;
      return {
        size: Number.parseFloat(getComputedStyle(e).fontSize) * zoom,
        cut: e.scrollHeight > node.clientHeight + 1 || e.scrollWidth > node.clientWidth + 1,
        text: e.textContent,
      };
    });
  });
  expect(titles).toHaveLength(77);
  expect(Math.min(...titles.map((t) => t.size))).toBeGreaterThanOrEqual(10);
  expect(titles.filter((t) => t.cut)).toEqual([]);
});

test("テーブルを選ぶと、つながる線と相手だけを強調する", async ({ workspace, page }) => {
  const model = manyTables();
  await workspace.open(serializeModel(model));
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await button(page, "全体を表示").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(77);
  const name = "table_00000";
  const linked = model.relations.filter((r) => r.parent.table === name || r.child.table === name);
  const others = new Set(linked.flatMap((r) => [r.parent.table, r.child.table]).filter((n) => n !== name));
  expect(linked.length).toBeGreaterThan(3);
  await workspace.table(name).locator(".table-title").click();
  await button(page, "編集欄を閉じる").click();
  await expect(page.locator(".table-node.selected")).toHaveCount(1);
  await expect(page.locator(".react-flow__edge.related")).toHaveCount(linked.length);
  await expect(page.locator(".react-flow__node.related")).toHaveCount(others.size);
  const look = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((e) => {
        const { strokeWidth, outlineStyle } = getComputedStyle(e);
        return { width: Number.parseFloat(strokeWidth), outline: outlineStyle };
      });
  // 色だけでなく、線の太さと枠でも見分けられる
  const strong = await look(".react-flow__edge.related path.line");
  const weak = await look(".react-flow__edge:not(.related) path.line");
  expect(strong.width).toBeGreaterThan(weak.width * 1.5);
  expect((await look(".react-flow__node.related .table-node")).outline).not.toBe("none");
  await page.locator(".react-flow__pane").click({ position: { x: 3, y: 3 } });
  await expect(page.locator(".related")).toHaveCount(0);
});

test("線を指すと、両端のカラムを示す", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  const line = page.locator(".react-flow__edge .react-flow__edge-interaction").first();
  await expect(line).toBeAttached();
  const at = await line.evaluate((e) => {
    const path = e as unknown as SVGPathElement;
    const p = path
      .getPointAtLength(path.getTotalLength() / 2)
      .matrixTransform(path.getScreenCTM() as DOMMatrix);
    return { x: p.x, y: p.y };
  });
  await page.mouse.move(at.x, at.y);
  await expect(page.locator(".relation-tip")).toHaveText("顧客.顧客ID → 注文.顧客ID");
  await expect(workspace.table("customers").locator(".table-row.marked")).toHaveCount(1);
  await expect(workspace.table("orders").locator(".table-row.marked")).toHaveCount(1);
  await page.mouse.move(at.x, at.y + 150);
  await expect(page.locator(".relation-tip")).toHaveCount(0);
  await expect(page.locator(".table-row.marked")).toHaveCount(0);
});

test("表示の細かさを変えても、位置は変わらず、次に開いたときも覚えている", async ({ workspace, page }) => {
  await workspace.open(library);
  const books = workspace.table("books");
  const rows = books.locator(".table-row");
  await expect(rows).toHaveCount(5);
  const before = await books.boundingBox();
  await field(page, "表示の細かさ").selectOption("キーだけ");
  await expect(rows).toHaveCount(2);
  const keys = await books.boundingBox();
  expect([keys?.x, keys?.y]).toEqual([before?.x, before?.y]);
  expect(keys?.height).toBeLessThan(before?.height ?? 0);
  await field(page, "表示の細かさ").selectOption("名前だけ");
  await expect(rows).toHaveCount(0);
  await field(page, "名前の表示").selectOption("物理名");
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  await page.reload();
  await expect(field(page, "表示の細かさ")).toHaveValue("names");
  await expect(field(page, "名前の表示")).toHaveValue("physical");
  await expect(books).toHaveText("books");
});

test("編集欄の高さを、ドラッグ、キー、ボタンで変えられ、覚えている", async ({ workspace, page }) => {
  await workspace.open(library);
  await workspace.table("books").click({ position: { x: 40, y: 10 } });
  const start = await editorHeight(page);
  const bar = await page.getByRole("separator", { name: "編集欄の高さ" }).boundingBox();
  if (!bar) throw new Error("境目が見えない");
  await page.mouse.move(bar.x + 200, bar.y + 3);
  await page.mouse.down();
  await page.mouse.move(bar.x + 200, bar.y - 97, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => editorHeight(page)).toBe(start + 100);

  await field(page, "id の論理名").focus();
  await page.keyboard.press("Alt+Shift+ArrowDown");
  const lower = await editorHeight(page);
  expect(lower).toBeLessThan(start + 100);
  await expect(field(page, "id の論理名")).toBeFocused();
  // 打ちかけの文字があるときは、文字の選択を妨げない
  await page.keyboard.type("x");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  expect(await editorHeight(page)).toBe(lower);
  await page.keyboard.press("Escape");
  await button(page, "編集欄を高くする").click();
  expect(await editorHeight(page)).toBe(start + 100);
  await button(page, "編集欄を低くする").click();

  await page.reload();
  await workspace.table("books").click({ position: { x: 40, y: 10 } });
  await expect.poll(() => editorHeight(page)).toBe(lower);
  await button(page, "編集欄を閉じる").click();
  await expect(page.locator("section.editor")).toHaveCount(0);
  await expect(workspace.table("books")).toBeFocused();
  await expect(page.getByTestId("status")).toHaveText("保存済み");
});
