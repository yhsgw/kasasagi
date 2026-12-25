// 大きな図での画面の性能を測る。./dev bench-screen で実行し、Markdown の表を出す。
// 引数に compare を付けると、比べる画面だけを測る。
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { serializeModel } from "../src/core/file.ts";
import { autoLayout } from "../src/core/layout.ts";
import type { Model } from "../src/core/model.ts";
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

let port = 6300;
/** モデルを開くサーバーと画面を用意する */
async function start(name: string, model: Model) {
  const path = join(dir, `${name}.kasasagi.json`);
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
  const stop = async () => {
    await page.close();
    server.kill();
  };
  return { page, url, stop };
}
const time = async (action: () => Promise<unknown>) => {
  const t = performance.now();
  await action();
  return (performance.now() - t).toFixed(0);
};

/** 図を動かす */
async function slide(page: Page) {
  await page.mouse.move(700, 60);
  await page.mouse.down({ button: "left" });
  for (let i = 1; i <= 40; i++) await page.mouse.move(700 - i * 8, 60 + i * 8);
  await page.mouse.up();
}
/** 全体が見えるほど縮小する */
async function shrink(page: Page) {
  await page.mouse.move(700, 400);
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(16);
  }
}

const onlyCompare = process.argv[2] === "compare";
const rows: string[] = [];
for (const [count, views] of [
  [100, 0],
  [100, 100],
  [300, 0],
  [1000, 0],
  [1000, 100],
] as const) {
  if (onlyCompare) break;
  const model = withViews(generateModel(count), views);
  const started = performance.now();
  model.layout = autoLayout(model);
  const layoutMs = performance.now() - started;
  const { page, url, stop } = await start(`m${count}-${views}`, model);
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
  const pan = await frames(page, () => slide(page));
  const zoomOut = await frames(page, () => shrink(page));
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
  await stop();
  rows.push(
    `| ${[views ? `${count} と、ビュー ${views}` : count, layoutMs.toFixed(0), open, drag, pan, zoomOut, edit, save, ddl].join(" | ")} |`,
  );
}

// 比べる。違いは、テーブルごとに 1 つの型と、カラムの論理名の数で変える
const compared: string[] = [];
const adopted: string[] = [];
async function chooseFile(page: Page, path: string): Promise<void> {
  await page.getByRole("button", { name: "比べる", exact: true }).click();
  await page.getByRole("radio", { name: /^ファイル/ }).check();
  await page.getByLabel("読むファイル").setInputFiles(path);
}
const compareNow = (page: Page) => page.getByRole("dialog").getByRole("button", { name: "比べる" }).click();
/** 選び方を変え、すべてを取り入れ、元に戻す */
async function adoptAll(page: Page, label: string): Promise<string> {
  const button = page.getByRole("button", { name: /^選んだ \d+ 件を取り入れる$/ });
  const none = page.getByText("取り入れるものを選んでください。");
  const checked = page.locator('.row-list [aria-checked="true"]').first();
  await page.waitForFunction(() => document.querySelector(".compare")?.getAttribute("aria-busy") === "false");
  await page.locator(".row-list").focus();
  await page.keyboard.press("Home");
  while ((await page.locator('.row-list [aria-selected="true"][aria-checked]').count()) === 0)
    await page.keyboard.press("ArrowDown");
  const before = await button.innerText();
  const one = await time(async () => {
    await page.keyboard.press("Space");
    await page.waitForFunction(
      (text) => document.querySelector(".adopt-bar .primary")?.textContent !== text,
      before,
    );
  });
  const clear = await time(async () => {
    await page.getByRole("button", { name: "すべて外す", exact: true }).click();
    await none.waitFor();
  });
  const all = await time(async () => {
    await page.getByRole("button", { name: "すべて選ぶ", exact: true }).click();
    await checked.waitFor();
  });
  const count = (await button.innerText()).replace(/\D/g, "");
  const dialog = page.getByRole("dialog", { name: "取り入れる前の確認" });
  const notice = page.getByText(/を取り入れました/);
  const check = await time(async () => {
    await button.click();
    await dialog.or(notice).first().waitFor();
  });
  const compared = page.locator('.compare[aria-busy="false"]');
  const run = await time(async () => {
    if (await dialog.isVisible())
      await dialog.getByRole("button", { name: "取り入れる", exact: true }).click();
    await notice.waitFor();
    await compared.getByText("違い 0").waitFor();
  });
  const undo = await time(async () => {
    await page.keyboard.press("Control+z");
    await button.waitFor();
  });
  return `| ${[label, count, one, clear, all, check, run, undo].join(" | ")} |`;
}
for (const all of [false, true]) {
  const model = generateModel(1000);
  model.layout = autoLayout(model);
  const { page, url, stop } = await start(`compare-${all}`, model);
  const other = {
    ...model,
    tables: model.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c, i) => ({
        ...c,
        ...(i === t.columns.length - 1 ? { type: "xml", domain: undefined } : {}),
        ...(all ? { logicalName: "別の名前" } : {}),
      })),
    })),
  };
  const path = join(dir, `other-${all}.kasasagi.json`);
  writeFileSync(path, serializeModel(other));
  await page.goto(url);
  const list = page.getByRole("listbox", { name: "違いの一覧" });
  const options = list.getByRole("option");
  await chooseFile(page, path);
  const first = await time(async () => {
    await compareNow(page);
    await options.first().waitFor();
  });
  const total = await options.first().getAttribute("aria-setsize");
  const drawn = await options.count();
  const scroll = await frames(page, async () => {
    await list.hover();
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, 600);
      await page.waitForTimeout(16);
    }
  });
  const pan = await frames(page, () => slide(page));
  const zoomOut = await frames(page, () => shrink(page));
  await page.getByRole("button", { name: "全体を表示" }).click();
  // 縮小したまま、札のあるテーブルを出し入れする
  const panFar = await frames(page, () => slide(page));
  await list.focus();
  const move = await frames(page, async () => {
    for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowDown");
  });
  await page.keyboard.press("End");
  await page.getByLabel("テーブルを探す").fill("table_00007");
  await page.getByRole("button", { name: /table_00007/ }).click();
  const again = await time(async () => {
    await page.getByLabel("テーブルの論理名").fill("変更後");
    await page.getByLabel("テーブルの論理名").press("Enter");
    await page.waitForFunction(
      (before) =>
        document.querySelector('.row-list [role="option"]')?.getAttribute("aria-setsize") !== before,
      total,
    );
  });
  compared.push(`| ${[total, drawn, first, scroll, pan, zoomOut, panFar, move, again].join(" | ")} |`);
  adopted.push(await adoptAll(page, "変わったもの"));
  await stop();
}
// 半分のテーブルが、相手だけにある
{
  const other = generateModel(1000);
  const kept = new Set(other.tables.slice(0, 500).map((t) => t.name));
  const model = {
    ...other,
    tables: other.tables.filter((t) => kept.has(t.name)),
    relations: other.relations.filter((r) => kept.has(r.parent.table) && kept.has(r.child.table)),
  };
  model.layout = autoLayout(model);
  const { page, url, stop } = await start("compare-new", model);
  const path = join(dir, "other-new.kasasagi.json");
  writeFileSync(path, serializeModel({ ...other, layout: autoLayout(other) }));
  await page.goto(url);
  await chooseFile(page, path);
  await compareNow(page);
  await page.locator('.row-list [role="option"]').first().waitFor();
  adopted.push(await adoptAll(page, "500 テーブルの追加"));
  await stop();
}
await browser.close();
rmSync(dir, { recursive: true });

console.log(`Node.js ${process.version}、Chromium ${browser.version()}\n`);
if (!onlyCompare) {
  console.log(
    "| テーブル数 | 自動配置 ms | 開く ms | 移動 | 図を動かす | 縮小 | 編集 ms | 保存 ms | DDL ms |",
  );
  console.log("|--:|--:|--:|--:|--:|--:|--:|--:|--:|");
  console.log(rows.join("\n"));
  console.log("\n移動、図を動かす、縮小は、描画の間隔(中央値 / 最大、ms)");
}
console.log("\n1000 テーブルの、別のファイルとの比較\n");
console.log(
  "| 違い | 描いた行 | 一覧が出るまで ms | 一覧を送る | 図を動かす | 縮小 | 縮小して動かす | 行を選んで動く | 編集のあと比べ直す ms |",
);
console.log("|--:|--:|--:|--:|--:|--:|--:|--:|--:|");
console.log(compared.join("\n"));
console.log("\n選んで取り入れる\n");
console.log(
  "| 違い | 件数 | 1 件を選ぶ ms | すべて外す ms | すべて選ぶ ms | 確認を出す ms | 適用して比べ直す ms | 元に戻して比べ直す ms |",
);
console.log("|---|--:|--:|--:|--:|--:|--:|--:|");
console.log(adopted.join("\n"));
