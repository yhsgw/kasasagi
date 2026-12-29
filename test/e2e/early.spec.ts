// モデルを開いた直後の操作。画面が出たあとの準備を止め、その間に操作してから、準備を進める。
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test, type Workspace } from "./fixture.ts";

const entry = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("button", { name, exact: true });
const viewport = (page: Page) =>
  page.locator(".react-flow__viewport").evaluate((e) => getComputedStyle(e).transform);

type Preparation = { held(): number; release(): void };
const preparation = (page: Page, action: keyof Preparation) =>
  page.evaluate(
    (a) => (window as unknown as { preparation: Preparation }).preparation[a]() as number | undefined,
    action,
  );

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

/**
 * 準備を止めたまま、モデルを開く。effects は、ファイル名が出たあとの React の残りの仕事を止める。
 * diagram は、図を動かせるようになったという、React Flow からの知らせ(setTimeout の 1 ミリ秒)だけを止める
 */
async function openHeld(workspace: Workspace, what: "effects" | "diagram"): Promise<void> {
  const { page } = workspace;
  await page.context().addInitScript((what) => {
    let held: (() => void)[] | undefined = [];
    const later = window.setTimeout.bind(window);
    const post = MessagePort.prototype.postMessage;
    if (what === "diagram") {
      window.setTimeout = ((f: () => void, ms?: number, ...rest: unknown[]) =>
        held && ms === 1 ? held.push(f) : later(f, ms, ...rest)) as typeof window.setTimeout;
    } else {
      MessagePort.prototype.postMessage = function (this: MessagePort, message: unknown) {
        const send = () => post.call(this, message, {});
        if (held && document.querySelector(".file-name")) held.push(send);
        else send();
      };
    }
    const release = () => {
      const waiting = held ?? [];
      held = undefined;
      for (const f of waiting) f();
    };
    Object.assign(window, { preparation: { held: () => held?.length ?? 0, release } });
  }, what);
  await workspace.open(row);
  await expect(page.locator(".file-name")).toBeVisible();
  // 止められていなければ、確かめたことにならない
  await expect.poll(() => preparation(page, "held")).toBe(1);
}

test("ファイル名が出たら、残りの準備が終わる前でも、Ctrl+O で開く画面が出る", async ({ workspace, page }) => {
  await openHeld(workspace, "effects");
  await page.keyboard.press("Control+o");
  const dialog = page.getByRole("dialog", { name: "モデルを開く" });
  await preparation(page, "release");
  await expect(dialog.getByRole("link", { name: "shop.kasasagi.json" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // 閉じたあとは、いつもどおり、図のキーをすぐに使える
  await expect(page.locator(".react-flow")).toBeFocused();
});

test("図の準備が終わる前に一覧で選ぶと、準備ができたときに、最後に選んだものへ動く", async ({
  workspace,
  page,
}) => {
  await openHeld(workspace, "diagram");
  await entry(page, "t6").click();
  await entry(page, "t4").click();
  await preparation(page, "release");
  await expect(workspace.table("t4")).toBeInViewport();
  await expect(workspace.table("t6")).toHaveCount(0);

  // 動くのは 1 回だけ。あとから図を動かしても、戻らない
  await page.getByRole("button", { name: "全体を表示" }).click();
  await expect(workspace.table("t1")).toBeInViewport();
  const seen = await viewport(page);
  await page.getByLabel("テーブルの論理名").fill("四番目");
  await page.getByLabel("テーブルの論理名").press("Enter");
  await expect(page.getByTestId("status")).toHaveText("未保存の変更あり");
  expect(await viewport(page)).toBe(seen);
});

test("図の準備が終わる前に一覧で選んで、別のモデルを開いても、開いた方の図は動かない", async ({
  workspace,
  page,
  context,
}) => {
  await writeFile(join(dirname(workspace.path), "other.kasasagi.json"), row);
  await openHeld(workspace, "diagram");
  await entry(page, "t6").click();
  await page.keyboard.press("Control+o");
  const [other] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("dialog").getByRole("link", { name: "other.kasasagi.json" }).click(),
  ]);
  await expect.poll(() => preparation(other, "held")).toBe(1);
  await preparation(other, "release");
  await expect(other.locator('.react-flow__node[data-id="t1"]')).toBeInViewport();
  await expect(other.locator('.react-flow__node[data-id="t6"]')).toHaveCount(0);
  await preparation(page, "release");
  await expect(workspace.table("t6")).toBeInViewport();
});

/** 一覧で選んだあと、準備が終わる前にすること。どれも、選んだものへ動く理由がなくなる */
const LATER: [string, (page: Page) => Promise<void>][] = [
  [
    "図をつかんで動かす",
    async (page) => {
      const before = await viewport(page);
      const box = await page.locator(".react-flow__pane").boundingBox();
      if (!box) throw new Error("図が見えない");
      await page.mouse.move(box.x + 500, box.y + 200);
      await page.mouse.down();
      await page.mouse.move(box.x + 400, box.y + 150, { steps: 4 });
      await page.mouse.up();
      await expect.poll(() => viewport(page)).not.toBe(before);
    },
  ],
  ["全体を表示する", (page) => page.getByRole("button", { name: "全体を表示" }).click()],
  [
    "選んだものを消す",
    async (page) => {
      await entry(page, "t6").focus();
      await page.keyboard.press("Delete");
      await expect(entry(page, "t6")).toHaveCount(0);
    },
  ],
];
for (const [what, act] of LATER)
  test(`図の準備が終わる前に一覧で選んでも、続けて${what}と、選んだものへは動かない`, async ({
    workspace,
    page,
  }) => {
    await openHeld(workspace, "diagram");
    await entry(page, "t6").click();
    await act(page);
    await preparation(page, "release");
    await expect(workspace.table("t1")).toBeInViewport();
    await expect(workspace.table("t6")).toHaveCount(0);
  });
