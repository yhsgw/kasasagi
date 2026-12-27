import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { exampleText, expect, test } from "./fixture.ts";

/** 上の並びの段の数。上下に少しでも重なるものは同じ段とするので、高さの違いや、端数の丸めに左右されない */
const rows = (page: Page) =>
  page.locator(".toolbar > *").evaluateAll((items) => {
    let [count, bottom] = [0, Number.NEGATIVE_INFINITY];
    const boxes = items.map((e) => e.getBoundingClientRect()).sort((a, b) => a.top - b.top);
    for (const box of boxes) {
      if (box.top >= bottom) count++;
      bottom = Math.max(bottom, box.bottom);
    }
    return count;
  });

const long = "とても長い名前".repeat(8);
const NAMES: [string, string, string][] = [
  ["短い名前", "d", "a"],
  ["普通の名前", "x/proj a", "myapp"],
  ["普通の名前で、フォルダが少し長い", "services/database", "billing"],
  ["とても長い名前", `${long}/${long}`, long],
  ["幅の広い文字の名前", "W".repeat(60), "W".repeat(60)],
];
for (const [title, folder, name] of NAMES) {
  test(`${title}でも、幅 1280 から、上のボタンが 1 段に収まり、名前の初めを読める`, async ({
    workspace,
    page,
  }) => {
    const path = join(dirname(workspace.path), folder, `${name}.kasasagi.json`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(workspace.path, exampleText);
    await copyFile(workspace.path, path);
    workspace.targets = [path];
    await workspace.open();
    const button = page.locator(".file-name");
    const check = async () => {
      // 1520 は、ボタンの間隔が変わる境目
      for (const width of [1280, 1400, 1401, 1440, 1520, 1521]) {
        await page.setViewportSize({ width, height: 700 });
        expect(await rows(page), `幅 ${width} の段の数`).toBe(1);
        const shown = await button.locator("strong").evaluate((e) => [e.clientWidth, e.scrollWidth]);
        const [seen = 0, whole = 0] = shown;
        expect(seen, `幅 ${width} で見えるファイル名`).toBeGreaterThanOrEqual(Math.min(whole, 100));
      }
    };
    await expect(page.getByTestId("status")).toHaveText("保存済み");
    await check();
    await page.getByRole("button", { name: "テーブルを追加" }).click();
    await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");
    await check();
    // 縮めても、全部の場所は、マウスを乗せると分かる
    await expect(button).toHaveAttribute("title", new RegExp(`${folder}/${name}\\.kasasagi\\.json\n`));
    // 段の数え方の確かめ。狭ければ 2 段以上になる
    await page.setViewportSize({ width: 800, height: 700 });
    expect(await rows(page)).toBeGreaterThan(1);
  });
}
