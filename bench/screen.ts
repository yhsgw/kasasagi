// 大きな図での画面の性能を測る。./dev bench-screen で実行し、Markdown の表を出す。
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { serializeModel } from "../src/core/file.ts";
import { autoLayout } from "../src/core/layout.ts";
import { generateModel, withViews } from "../test/generate.ts";

const dir = mkdtempSync(join(tmpdir(), "kasasagi-screen-"));
const browser = await chromium.launch();

/** 操作の間に描画されたコマの間隔(ms)の、中央値と最大 */
async function frames(page: Page, action: () => Promise<void>): Promise<string> {
  await page.evaluate(() => {
    const w = window as unknown as { gaps: number[]; stop: boolean };
    w.gaps = [];
    w.stop = false;
    let last = performance.now();
    const tick = (now: number) => {
      w.gaps.push(now - last);
      last = now;
      if (!w.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await action();
  const gaps = await page.evaluate(() => {
    const w = window as unknown as { gaps: number[]; stop: boolean };
    w.stop = true;
    return w.gaps.sort((a, b) => a - b);
  });
  return `${(gaps[gaps.length >> 1] ?? 0).toFixed(0)} / ${(gaps.at(-1) ?? 0).toFixed(0)}`;
}

const rows: string[] = [];
let port = 6300;
for (const [count, views] of [
  [100, 0],
  [100, 100],
  [300, 0],
  [1000, 0],
  [1000, 100],
] as const) {
  const model = withViews(generateModel(count), views);
  const started = performance.now();
  model.layout = autoLayout(model);
  const layoutMs = performance.now() - started;
  const path = join(dir, `m${count}-${views}.kasasagi.json`);
  writeFileSync(path, serializeModel(model));
  port++;
  const server = spawn("node", ["src/server/cli.ts", path, "--port", String(port)]);
  const url = await new Promise<string>((resolve) => {
    server.stdout.on("data", (d: Buffer) => {
      const found = d.toString().match(/http:\S+/);
      if (found) resolve(found[0]);
    });
  });

  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const time = async (action: () => Promise<unknown>) => {
    const t = performance.now();
    await action();
    return (performance.now() - t).toFixed(0);
  };
  const open = await time(async () => {
    await page.goto(url);
    await page.locator(".react-flow__node").first().waitFor();
  });
  const node = page.locator(".react-flow__node").first();
  const box = await node.boundingBox();
  if (!box) throw new Error("テーブルが見えない");
  const drag = await frames(page, async () => {
    await page.mouse.move(box.x + 30, box.y + 8);
    await page.mouse.down();
    for (let i = 1; i <= 40; i++) await page.mouse.move(box.x + 30 + i * 4, box.y + 8 + i * 2);
    await page.mouse.up();
  });
  const pan = await frames(page, async () => {
    await page.mouse.move(700, 60);
    await page.mouse.down({ button: "left" });
    for (let i = 1; i <= 40; i++) await page.mouse.move(700 - i * 8, 60 + i * 8);
    await page.mouse.up();
  });
  const zoomOut = await frames(page, async () => {
    await page.mouse.move(700, 400);
    for (let i = 0; i < 20; i++) {
      await page.mouse.wheel(0, 240);
      await page.waitForTimeout(16);
    }
  });
  await page.getByLabel("テーブルを探す").fill("table_00007");
  await page.getByRole("button", { name: /table_00007/ }).click();
  const edit = await time(async () => {
    await page.getByLabel("テーブルの論理名").fill("変更後");
    await page.getByLabel("テーブルの論理名").press("Enter");
    await page.getByRole("button", { name: "変更後 table_00007" }).waitFor();
  });
  const save = await time(async () => {
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("保存しました").waitFor();
  });
  const ddl = await time(async () => {
    await page.getByRole("button", { name: "DDL を作る" }).click();
    await page.getByLabel("DDL", { exact: true }).waitFor();
  });
  await page.close();
  server.kill();
  rows.push(
    `| ${[views ? `${count} と、ビュー ${views}` : count, layoutMs.toFixed(0), open, drag, pan, zoomOut, edit, save, ddl].join(" | ")} |`,
  );
}
await browser.close();
rmSync(dir, { recursive: true });

console.log(`Node.js ${process.version}、Chromium ${browser.version()}\n`);
console.log("| テーブル数 | 自動配置 ms | 開く ms | 移動 | 図を動かす | 縮小 | 編集 ms | 保存 ms | DDL ms |");
console.log("|--:|--:|--:|--:|--:|--:|--:|--:|--:|");
console.log(rows.join("\n"));
console.log("\n移動、図を動かす、縮小は、描画の間隔(中央値 / 最大、ms)");
