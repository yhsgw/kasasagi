// 編集欄を開いて右の欄が低くなっても、中のボタンと説明のどれにも届くこと。
// 要素があるかではなく、ほかのものに覆われずに押せるかで確かめる。
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixture.ts";
import { CONTENTS, openPlace, show } from "./reach-scenes.ts";

const WIDTH = 1400;
const HEIGHTS = [900, 800, 700];
const PARTS = "button, summary, select, h2, h3, p, dt, dd";

/** 欄の中のボタンと説明のうち、真ん中がほかのものに覆われていないものに印を付け、まだ印のないものを返す */
const unseen = (root: Locator, fresh: boolean): Promise<string[]> =>
  root.evaluate(
    (r, [parts, fresh]) => {
      const left: string[] = [];
      for (const e of r.querySelectorAll<HTMLElement>(parts)) {
        if (fresh) delete e.dataset.seen;
        if (!e.checkVisibility() || e.textContent === "" || e.closest("[role=listbox]")) continue;
        const box = e.getBoundingClientRect();
        // 長いものは、上の端が見えればよい
        const y = box.top + Math.min(box.height / 2, 12);
        const top = document.elementFromPoint(box.left + Math.min(box.width / 2, 12), y);
        if (top && e.contains(top)) e.dataset.seen = "";
        if (e.dataset.seen === undefined) left.push(`${e.tagName} ${e.textContent?.slice(0, 30)}`);
      }
      return left;
    },
    [PARTS, fresh] as const,
  );

const frame = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

/** 欄の左の端にマウスを置いて、ホイールを回す。長い文の枠の上に置くと、先に枠の中が動く */
async function wheel(page: Page, root: Locator, by: number): Promise<void> {
  const box = await root.boundingBox();
  if (!box) throw new Error("欄が見えない");
  await page.mouse.move(box.x + 5, box.y + 20);
  await page.mouse.wheel(0, by);
  await frame(page);
}
const toTop = (root: Locator) =>
  root.evaluate((e) => {
    e.scrollTop = 0;
  });
/** 上から下まで、少しずつホイールを回す。一度も見えなかったものを返す */
async function wheelThrough(page: Page, root: Locator): Promise<string[]> {
  await toTop(root);
  let left = await unseen(root, true);
  for (let i = 0; i < 25 && left.length > 0; i++) {
    await wheel(page, root, 80);
    left = await unseen(root, false);
  }
  return left;
}
/** その場所を押したら、本当にその要素に当たるか */
const isOnTop = (target: Locator): Promise<boolean> =>
  target.evaluate((e) => {
    const { left, top, width, height } = e.getBoundingClientRect();
    return e.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });
const scrollable = (part: Locator): Promise<boolean> =>
  part.evaluate((e) => getComputedStyle(e).overflowY !== "visible" && e.scrollHeight > e.clientHeight + 1);

for (const place of ["compare", "review"] as const)
  for (const language of ["ja", "en"] as const)
    test(`編集欄を開いたままでも、右の欄のどのボタンと説明にも、ホイールで届く(${place}、${language})`, async ({
      workspace,
      page,
    }) => {
      test.slow();
      const root = await openPlace(workspace, page, place, language);
      for (const content of CONTENTS) {
        await page.setViewportSize({ width: WIDTH, height: 1600 });
        await show(root, content);
        for (const height of [1080, ...HEIGHTS]) {
          await page.setViewportSize({ width: WIDTH, height });
          await frame(page);
          expect(await wheelThrough(page, root), `${content}、高さ ${height}`).toEqual([]);
        }
      }
    });

for (const place of ["compare", "review"] as const)
  test(`編集欄を開いたままでも、Tab で移った先が、見える所に来る(${place})`, async ({ workspace, page }) => {
    const root = await openPlace(workspace, page, place, "ja");
    await show(root, "値");
    for (const height of HEIGHTS) {
      await page.setViewportSize({ width: WIDTH, height });
      await toTop(root);
      await root.getByRole("listbox").focus();
      const buttons = root
        .getByRole("listbox")
        .locator("xpath=following::button")
        .and(root.getByRole("button"));
      const names = await buttons.allInnerTexts();
      expect(names.length).toBeGreaterThan(4);
      for (const name of names) {
        await page.keyboard.press("Tab");
        const focused = page.locator(":focus");
        await expect(focused).toHaveText(name);
        expect(await isOnTop(focused), `${name}、高さ ${height}`).toBe(true);
      }
      // 戻るときも同じ
      for (const name of names.toReversed().slice(1)) {
        await page.keyboard.press("Shift+Tab");
        expect(await isOnTop(page.locator(":focus")), `${name} に戻る、高さ ${height}`).toBe(true);
      }
    }
  });

test("編集欄を開いたまま、改名の候補を決められ、したことの知らせと、選ばれた行が見える", async ({
  workspace,
  page,
}) => {
  const root = await openPlace(workspace, page, "compare", "ja");
  await show(root, "候補");
  const pair = root.getByRole("button", { name: "改名として扱う" });
  await expect(async () => {
    await wheel(page, root, 80);
    expect(await isOnTop(pair)).toBe(true);
  }).toPass();
  const { x, y, width, height } = (await pair.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  // click は自分でスクロールするので、マウスで、見えている所を押す
  await page.mouse.click(x + width / 2, y + height / 2);
  await expect(root).toContainText("改名として比べ直しました");
  await expect(root.getByRole("listbox")).toBeFocused();
  await expect(root.locator(".candidate")).toHaveCount(0);
  // 押した所を見せたままにし、選ばれた行と、したことの知らせも見える
  for (const part of [root.locator('[aria-selected="true"]'), root.locator(".message-line")])
    expect(await isOnTop(part)).toBe(true);
});

for (const place of ["compare", "review"] as const)
  test(`欄をスクロールしていても、一覧のキー操作で、選んだ行が見える所に来る(${place})`, async ({
    workspace,
    page,
  }) => {
    const root = await openPlace(workspace, page, place, "ja");
    await show(root, "値");
    const selected = root.locator('[aria-selected="true"]');
    const listbox = root.getByRole("listbox");
    for (const height of HEIGHTS) {
      await page.setViewportSize({ width: WIDTH, height });
      for (const key of ["Home", "ArrowDown", "End", "ArrowUp", " "]) {
        await listbox.focus();
        await wheel(page, root, 5000);
        const checked = await selected.getAttribute("aria-checked");
        await page.keyboard.press(key);
        await frame(page);
        expect(await isOnTop(selected), `「${key}」、高さ ${height}`).toBe(true);
        // 先頭の行では、どのテーブルのものか分かるように、見出しも見せる
        if (key === "Home") expect(await isOnTop(root.locator(".row-list .head").first())).toBe(true);
        if (key === " " && checked !== null)
          await expect(selected).not.toHaveAttribute("aria-checked", checked);
        await expect(listbox).toBeFocused();
      }
    }
  });

test("欄をスクロールしていても、押した行はマウスの下から動かず、続けて押しても別の行に当たらない", async ({
  workspace,
  page,
}) => {
  const root = await openPlace(workspace, page, "compare", "ja");
  const target = root.getByRole("option", { name: /orders\.orders_coupon_fk/ });
  const memo = root.getByRole("option", { name: /orders\.memo/ });
  for (const height of HEIGHTS)
    for (const part of ["行", "印"]) {
      await page.setViewportSize({ width: WIDTH, height: 1600 });
      await show(root, "長い文");
      await page.setViewportSize({ width: WIDTH, height });
      await target.scrollIntoViewIfNeeded();
      // 行が欄の上の端に来るまで送る。ここで説明が短くなると、欄の中身も短くなる
      const box = await target.boundingBox();
      const top = await root.boundingBox();
      if (!box || !top) throw new Error("行が見えない");
      await wheel(page, root, box.y - top.y - 8);
      const at = await target.boundingBox();
      if (!at) throw new Error("行が見えない");
      const checked = await memo.getAttribute("aria-checked");
      for (let i = 0; i < 2; i++) {
        await page.mouse.click(at.x + (part === "印" ? 20 : 150), at.y + at.height / 2);
        await frame(page);
        await expect(target, `${part}、高さ ${height}`).toHaveAttribute("aria-selected", "true");
        expect((await target.boundingBox())?.y, `${part}、高さ ${height}`).toBeCloseTo(at.y, 0);
      }
      await expect(memo).toHaveAttribute("aria-checked", checked ?? "");
    }
});

const topOf = async (part: Locator) => (await part.boundingBox())?.y ?? Number.NaN;

test("欄をスクロールしていても、印を続けて押すと、一緒に選ばれたものの知らせが出入りしても、同じ行に当たる", async ({
  workspace,
  page,
}) => {
  const root = await openPlace(workspace, page, "compare", "ja");
  const relation = root.getByRole("option", { name: /orders\.orders_client_fk/ });
  for (const height of HEIGHTS) {
    await page.setViewportSize({ width: WIDTH, height: 1600 });
    await show(root, "長い文");
    await page.setViewportSize({ width: WIDTH, height });
    await relation.scrollIntoViewIfNeeded();
    await wheel(page, root, (await topOf(relation)) - (await topOf(root)) - 8);
    const box = await relation.boundingBox();
    if (!box) throw new Error("行が見えない");
    const checked = await relation.getAttribute("aria-checked");
    for (let i = 0; i < 4; i++) {
      await page.mouse.click(box.x + 20, box.y + box.height / 2);
      await frame(page);
      expect(await topOf(relation), `${i + 1} 回目、高さ ${height}`).toBeCloseTo(box.y, 0);
    }
    await expect(relation).toHaveAttribute("aria-checked", checked ?? "");
  }
});

test("欄をスクロールしている間に、上の知らせが消えても、一覧は動かない", async ({ workspace, page }) => {
  test.slow();
  const root = await openPlace(workspace, page, "compare", "ja");
  await page.context().grantPermissions(["clipboard-write"]);
  const listbox = root.getByRole("listbox");
  for (const height of [800, 700]) {
    await page.setViewportSize({ width: WIDTH, height: 1600 });
    await show(root, "値");
    await page.setViewportSize({ width: WIDTH, height });
    await toTop(root);
    await root.getByRole("button", { name: "コピー" }).click();
    const notice = root.getByText("コピーしました");
    await expect(notice).toBeAttached();
    await wheel(page, root, 5000);
    const before = await topOf(listbox);
    await expect(notice).toHaveCount(0);
    await frame(page);
    // 1 ピクセルに満たない端数は、丸めで変わる
    expect(Math.abs((await topOf(listbox)) - before), `高さ ${height}`).toBeLessThan(1);
  }
});

test("下のボタンを押して行が一覧から消えても、欄の下に空きが残らない", async ({ workspace, page }) => {
  const root = await openPlace(workspace, page, "compare", "ja");
  await page.setViewportSize({ width: WIDTH, height: 1600 });
  await show(root, "長い文");
  await page.setViewportSize({ width: WIDTH, height: 800 });
  await wheel(page, root, 5000);
  const detail = root.getByRole("region", { name: "選んだ違い" });
  await detail.getByRole("button", { name: "確認済みにする" }).click();
  await expect(root.locator(".message-line")).toContainText("確認済みにしました");
  await frame(page);
  expect(await isOnTop(root.locator('[aria-selected="true"]'))).toBe(true);
  const bottom = (part: Locator) => part.evaluate((e) => e.getBoundingClientRect().bottom);
  await wheel(page, root, 5000);
  expect(Math.abs((await bottom(root)) - (await bottom(detail)))).toBeLessThan(2);
});

test("右の欄が低いときは、欄だけがスクロールし、一覧はつぶれない", async ({ workspace, page }) => {
  const root = await openPlace(workspace, page, "compare", "en");
  await show(root, "長い文");
  const heightOf = (part: Locator) => part.evaluate((e) => e.getBoundingClientRect().height);
  for (const height of HEIGHTS) {
    await page.setViewportSize({ width: WIDTH, height });
    await frame(page);
    expect(await scrollable(root)).toBe(true);
    for (const part of [".summary", ".detail"])
      expect(await scrollable(root.locator(part)), part).toBe(false);
    expect(await heightOf(root.getByRole("listbox"))).toBeGreaterThanOrEqual(160);
  }
  // 編集欄をいちばん高くしても、一覧の外にマウスを置ける所が残り、一覧の行も見える
  for (let i = 0; i < 8; i++) await page.keyboard.press("Alt+Shift+ArrowUp");
  await frame(page);
  const [list, room] = [await heightOf(root.getByRole("listbox")), await heightOf(root)];
  expect(list).toBeGreaterThanOrEqual(78);
  expect(list).toBeLessThan(room * 0.7);
  await expect.poll(() => wheelThrough(page, root)).toEqual([]);
});
