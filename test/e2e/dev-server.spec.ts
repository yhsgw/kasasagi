import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { exampleText } from "./fixture.ts";

test("開発サーバーでも、開いて編集し、保存できる", async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), "kasasagi-dev-"));
  const path = join(dir, "dev.kasasagi.json");
  await writeFile(path, exampleText);
  const port = "6290";
  const server = spawn("node", ["scripts/dev.ts", path], {
    env: { ...process.env, KASASAGI_DEV_PORT: port },
  });
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400) problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  try {
    const url = await new Promise<string>((resolve) => {
      server.stdout.on("data", (d: Buffer) => {
        const found = d.toString().match(/http:\S+/);
        if (found) resolve(found[0]);
      });
    });
    await expect
      .poll(() =>
        fetch(`http://127.0.0.1:${port}/`).then(
          (r) => r.status,
          () => 0,
        ),
      )
      .toBe(200);
    await page.goto(url);
    await page.locator('.react-flow__node[data-id="orders"]').click({ position: { x: 40, y: 10 } });
    await page.getByLabel("テーブルの論理名").fill("受注");
    await page.keyboard.press("Control+s");
    await expect(page.getByText("保存しました")).toBeVisible();
    expect(await readFile(path, "utf8")).toContain('"logicalName": "受注"');
    expect(problems).toEqual([]);
  } finally {
    server.kill("SIGTERM");
    await rm(dir, { recursive: true });
  }
});
