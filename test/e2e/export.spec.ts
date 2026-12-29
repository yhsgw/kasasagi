// 図を画像で書き出す。
import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { Page } from "@playwright/test";
import { serializeModel } from "../../src/core/file.ts";
import { autoLayout } from "../../src/core/layout.ts";
import { generateModel } from "../generate.ts";
import { exampleText, expect, test } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function save(page: Page): Promise<{ name: string; path: string; bytes: Buffer }> {
  const waiting = page.waitForEvent("download");
  await button(page, "ファイルに保存").click();
  const file = await waiting;
  const path = await file.path();
  return { name: file.suggestedFilename(), path, bytes: await readFile(path) };
}

/** SVG を、単独の文書としてブラウザで開き、中身を調べる */
async function inspect(page: Page, svg: string) {
  const tab = await page.context().newPage();
  const requests: string[] = [];
  tab.on("request", (r) => requests.push(r.url()));
  await tab.route("http://svg.test/**", (route) =>
    route.fulfill({ contentType: "image/svg+xml; charset=utf-8", body: svg }),
  );
  await tab.goto("http://svg.test/diagram.svg");
  const found = await tab.evaluate(() => {
    const elements = [...document.querySelectorAll("*")];
    return {
      ran: "hit" in window,
      root: document.documentElement.tagName,
      tags: [...new Set(elements.map((e) => e.tagName))].sort(),
      attributes: [...new Set(elements.flatMap((e) => e.getAttributeNames()))],
      texts: [...document.querySelectorAll("text")].map((e) => e.textContent),
    };
  });
  await tab.close();
  return { ...found, requests };
}

test("77 テーブルの SVG がブラウザで開け、すべての名前とカラムを含む", async ({ workspace, page }) => {
  const model = generateModel(77);
  model.layout = autoLayout(model);
  await workspace.open(serializeModel(model));
  // 図を描き終えるまでは、押しても受け付けない。描く時間を、押す時間に含めない
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await button(page, "図を書き出す").click();
  const file = await save(page);
  expect(file.name).toMatch(/\.svg$/);
  const found = await inspect(page, file.bytes.toString("utf8"));
  expect(found.root).toBe("svg");
  expect(found.requests).toEqual(["http://svg.test/diagram.svg"]);
  for (const t of model.tables) {
    expect(found.texts).toContain(t.logicalName);
    for (const c of t.columns) expect(found.texts).toContain(c.logicalName);
  }
});

test("記号の入った名前でも壊れず、スクリプトとして動かない", async ({ workspace, page }) => {
  const evil = [
    `<script>window.hit=1</script>`,
    `"><image href="http://svg.test/x.png" onerror="window.hit=1"/>`,
    `' onload='window.hit=1`,
    `</text></svg><b>&amp; & ]]> <!--`,
  ];
  const model = JSON.parse(exampleText);
  const [customers] = model.tables;
  customers.logicalName = evil[0];
  customers.comment = evil[1];
  customers.columns[0].logicalName = evil[2];
  customers.columns[1].logicalName = evil[3];
  customers.columns[1].comment = evil[0];
  model.name = evil[1];
  await workspace.open(JSON.stringify(model));
  await button(page, "図を書き出す").click();
  await page.getByLabel("モデルの名前と日付を入れる").check();
  const { bytes } = await save(page);
  const text = bytes.toString("utf8");
  const found = await inspect(page, text);
  expect(found.ran).toBe(false);
  expect(found.requests).toEqual(["http://svg.test/diagram.svg"]);
  expect(found.tags).toEqual(["g", "path", "rect", "svg", "text"]);
  expect(found.attributes.filter((a) => a.startsWith("on") || a.includes("href") || a === "style")).toEqual(
    [],
  );
  for (const name of [evil[0], evil[2], evil[3]]) expect(found.texts).toContain(name);
  expect(found.texts.some((t) => t?.startsWith(evil[1] as string))).toBe(true);
});

test("ファイルの場所や利用者の情報を入れない。名前と日付は、初めは入れない", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await button(page, "図を書き出す").click();
  const svg = (await save(page)).bytes.toString("utf8");
  await page.getByLabel("PNG").check();
  const png = await save(page);
  expect(png.name).toMatch(/\.png$/);
  const secrets = [
    dirname(workspace.path),
    basename(workspace.path),
    String(new Date().getFullYear()),
    "127.0.0.1",
  ];
  for (const secret of [...secrets, JSON.parse(exampleText).name]) {
    expect(svg).not.toContain(secret);
    expect(png.bytes.includes(secret)).toBe(false);
  }
  // PNG に、文字やメタデータの区画がない
  const chunks: string[] = [];
  for (let at = 8; at < png.bytes.length; at += png.bytes.readUInt32BE(at) + 12) {
    chunks.push(png.bytes.toString("latin1", at + 4, at + 8));
  }
  expect([...new Set(chunks)].filter((c) => !["IHDR", "sRGB", "IDAT", "IEND"].includes(c))).toEqual([]);
  // 真っ白ではない画像になっている
  const colors = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [image.width, image.height];
    const context = canvas.getContext("2d") as CanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    return new Set(new Uint32Array(context.getImageData(0, 0, image.width, image.height).data.buffer)).size;
  }, png.bytes.toString("base64"));
  expect(colors).toBeGreaterThan(10);
});

test("選んだテーブルだけを書き出し、PNG をコピーできる", async ({ workspace, page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await workspace.open(exampleText);
  await button(page, "図を書き出す").click();
  await expect(page.getByRole("radio", { name: /選んだテーブル/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await button(page, "図を書き出す").click();
  await page.getByRole("radio", { name: /選んだテーブル/ }).check();
  const svg = (await save(page)).bytes.toString("utf8");
  expect(svg.match(/class="table"/g)).toHaveLength(1);
  await page.getByLabel("PNG").check();
  await button(page, "画像をコピー").click();
  await expect(page.getByText("画像をコピーしました")).toBeVisible();
  const types = await page.evaluate(async () => (await navigator.clipboard.read()).flatMap((i) => i.types));
  expect(types).toEqual(["image/png"]);
  await expect(page.getByTestId("status")).toHaveText("保存済み");
});

test("大きすぎて PNG にできないときは、理由と SVG への切り替えを出す", async ({ workspace, page }) => {
  const model = JSON.parse(exampleText);
  model.layout = { customers: { x: 0, y: 0 }, orders: { x: 30000, y: 0 } };
  await workspace.open(JSON.stringify(model));
  await button(page, "図を書き出す").click();
  await page.getByLabel("PNG").check();
  await expect(page.getByRole("alert")).toContainText("図が大きすぎて、PNG にできません");
  await expect(button(page, "ファイルに保存")).toBeDisabled();
  await button(page, "SVG に切り替える").click();
  await expect(page.getByLabel("SVG")).toBeChecked();
  expect((await save(page)).name).toMatch(/\.svg$/);
});
