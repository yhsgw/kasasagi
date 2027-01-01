// カラムの間に差し込む空の行。選んだ所に残り、続けて入力できることを確かめる。
import { writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const blank = (page: Page, cell: "物理名" | "コメント") => page.getByLabel(`新しいカラムの${cell}`).first();
const cancel = (page: Page) => button(page, "差し込みをやめる");

const shop = parseModel(exampleText);
const textOf = (names: readonly string[]) =>
  serializeModel({
    ...shop,
    tables: [{ name: "t", columns: names.map((name) => ({ name, type: "text" })), uniques: [], indexes: [] }],
    relations: [],
    views: [],
    layout: { t: { x: 80, y: 80 } },
  });

/** 上からの並び。差し込む空の行は「+」、末尾の空の行は出さない */
const rows = (page: Page) =>
  page.locator("table.columns tbody tr").evaluateAll((all) =>
    all
      .slice(0, -1)
      .map((tr) => tr.querySelector<HTMLInputElement>("[data-cell=name]")?.value || "+")
      .join(),
  );
const savedNames = async (workspace: Workspace) => {
  await workspace.save();
  return parseModel(await workspace.read())
    .tables[0]?.columns.map((c) => c.name)
    .join();
};
/** b の下に差し込む行を出す */
async function begin(workspace: Workspace, names = ["a", "b", "c", "d"]): Promise<void> {
  const { page } = workspace;
  await workspace.open(textOf(names));
  await workspace.table("t").click({ position: { x: 40, y: 10 } });
  await button(page, "b の行の下に差し込む").click();
  await expect.poll(() => rows(page)).toBe("a,b,+,c,d");
  await expect(blank(page, "物理名")).toBeFocused();
}

test.describe("差し込む空の行は、選んだ所に残る", () => {
  test("上の離れたカラムを削除し、元に戻し、やり直しても、b の下にある", async ({ workspace, page }) => {
    await begin(workspace);
    await button(page, "a の行を削除").click();
    await expect.poll(() => rows(page)).toBe("b,+,c,d");
    await button(page, "元に戻す").first().click();
    await expect.poll(() => rows(page)).toBe("a,b,+,c,d");
    await button(page, "やり直す").click();
    await expect.poll(() => rows(page)).toBe("b,+,c,d");
    await blank(page, "物理名").fill("new");
    await page.keyboard.press("Tab");
    expect(await savedNames(workspace)).toBe("b,new,c,d");
  });

  test("すぐ上のカラムを削除すると、その上のカラムの下に残り、元に戻せば b の下に戻る", async ({
    workspace,
    page,
  }) => {
    await begin(workspace);
    await button(page, "b の行を削除").click();
    await expect.poll(() => rows(page)).toBe("a,+,c,d");
    await button(page, "a の行を削除").click();
    await expect.poll(() => rows(page)).toBe("+,c,d");
    await button(page, "元に戻す").first().click();
    await expect.poll(() => rows(page)).toBe("a,+,c,d");
    await button(page, "元に戻す").first().click();
    await expect.poll(() => rows(page)).toBe("a,b,+,c,d");
  });

  test("上のカラムが 1 つもなくなっても、先頭に差し込め、やめればフォーカスが次の行に移る", async ({
    workspace,
    page,
  }) => {
    await begin(workspace);
    await button(page, "b の行を削除").click();
    await button(page, "a の行を削除").click();
    await expect.poll(() => rows(page)).toBe("+,c,d");
    await blank(page, "物理名").press("Escape");
    await expect.poll(() => rows(page)).toBe("c,d");
    await expect(field(page, "c の物理名")).toBeFocused();
  });

  test("すぐ上のカラムを改名しても、動かしても、その下に付いていく", async ({ workspace, page }) => {
    await begin(workspace);
    await field(page, "b の物理名").fill("z");
    await page.keyboard.press("Enter");
    await expect.poll(() => rows(page)).toBe("a,z,+,c,d");
    await field(page, "z の物理名").press("Alt+ArrowDown");
    await expect.poll(() => rows(page)).toBe("a,c,z,+,d");
    await expect(field(page, "z の物理名")).toBeFocused();
    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("Alt+ArrowUp");
    await expect.poll(() => rows(page)).toBe("z,+,a,c,d");
    await expect(field(page, "z の物理名")).toBeFocused();
    // 差し込む行の下のカラムを、上へ越えさせても、フォーカスは付いていく
    await field(page, "a の物理名").press("Alt+ArrowUp");
    await expect.poll(() => rows(page)).toBe("a,z,+,c,d");
    await expect(field(page, "a の物理名")).toBeFocused();
  });

  test("続けて差し込んだあとで、元に戻してやり直しても、足したカラムの下にある", async ({
    workspace,
    page,
  }) => {
    await begin(workspace);
    await page.keyboard.type("n1");
    await page.keyboard.press("Enter");
    await expect.poll(() => rows(page)).toBe("a,b,n1,+,c,d");
    await page.keyboard.type("n2");
    await page.keyboard.press("Enter");
    await expect.poll(() => rows(page)).toBe("a,b,n1,n2,+,c,d");
    await button(page, "元に戻す").click();
    await expect.poll(() => rows(page)).toBe("a,b,n1,+,c,d");
    await button(page, "元に戻す").click();
    await expect.poll(() => rows(page)).toBe("a,b,+,c,d");
    await button(page, "やり直す").click();
    await expect.poll(() => rows(page)).toBe("a,b,n1,+,c,d");
    expect(await savedNames(workspace)).toBe("a,b,n1,c,d");
  });

  test("空の行にいるまま、キーで元に戻してやり直しても、フォーカスは空の行に残る", async ({
    workspace,
    page,
  }) => {
    await begin(workspace);
    await page.keyboard.type("n1");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => rows(page)).toBe("a,b,+,c,d");
    await expect(blank(page, "物理名")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => rows(page)).toBe("a,b,n1,+,c,d");
    await expect(blank(page, "物理名")).toBeFocused();
    await page.keyboard.type("n2");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => rows(page)).toBe("a,b,+,c,d");
    await page.keyboard.type("n3");
    await page.keyboard.press("Enter");
    expect(await savedNames(workspace)).toBe("a,b,n3,c,d");
  });

  test("上のカラムの削除を、空の行にいるまま元に戻しても、フォーカスは同じ欄に残る", async ({
    workspace,
    page,
  }) => {
    await begin(workspace);
    await button(page, "a の行を削除").click();
    await expect.poll(() => rows(page)).toBe("b,+,c,d");
    await blank(page, "コメント").click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => rows(page)).toBe("a,b,+,c,d");
    await expect(blank(page, "コメント")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => rows(page)).toBe("b,+,c,d");
    await expect(blank(page, "コメント")).toBeFocused();
  });

  test("足したカラムの欄へ Tab で移ったときは、フォーカスはそのカラムに残る", async ({ workspace, page }) => {
    await begin(workspace);
    await page.keyboard.type("n1");
    await page.keyboard.press("Tab");
    await expect.poll(() => rows(page)).toBe("a,b,n1,+,c,d");
    await expect(field(page, "n1 の論理名")).toBeFocused();
  });

  test("すぐ上のカラムを削除した所に足してから、2 回元に戻すと、b の下に戻る", async ({
    workspace,
    page,
  }) => {
    await begin(workspace);
    await button(page, "b の行を削除").click();
    await blank(page, "物理名").fill("n1");
    await page.keyboard.press("Enter");
    await expect.poll(() => rows(page)).toBe("a,n1,+,c,d");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => rows(page)).toBe("a,+,c,d");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => rows(page)).toBe("a,b,+,c,d");
    await expect(blank(page, "物理名")).toBeFocused();
  });

  test("上のカラムがなくなったあと、下のカラムを同じ名前に変えても、先頭に残る", async ({
    workspace,
    page,
  }) => {
    await begin(workspace);
    await button(page, "b の行を削除").click();
    await button(page, "a の行を削除").click();
    await field(page, "d の物理名").fill("b");
    await page.keyboard.press("Enter");
    await expect.poll(() => rows(page)).toBe("+,c,b");
  });

  test("ほかの変更で、すぐ上のカラムが消えて戻っても、離れた所へは動かない", async ({ workspace, page }) => {
    test.slow();
    await begin(workspace);
    await writeFile(workspace.path, textOf(["a", "c", "d"]));
    await expect.poll(() => rows(page), { timeout: 15_000 }).toBe("a,+,c,d");
    await writeFile(workspace.path, textOf(["a", "b", "c", "d"]));
    // 戻ってきた b は、前の b と同じものだとは分からないので、1 つ上に残る
    await expect.poll(() => rows(page), { timeout: 15_000 }).toBe("a,+,b,c,d");
    await expect(blank(page, "物理名")).toBeFocused();
  });

  for (const [title, now, expected] of [
    ["上に 1 つ増えて、並びも変わった", ["x", "c", "a", "b", "d"], "x,c,a,b,+,d"],
    ["すぐ上のカラムが消えた", ["a", "y", "c", "d"], "a,+,y,c,d"],
    ["下のカラムが減った", ["a", "b"], "a,b,+"],
  ] as const) {
    test(`ほかの変更が反映され、${title}とき`, async ({ workspace, page }) => {
      test.slow();
      await begin(workspace);
      await writeFile(workspace.path, textOf(now));
      await expect.poll(() => rows(page), { timeout: 15_000 }).toBe(expected);
    });
  }

  test("編集を捨てて読み込み直したら、差し込む空の行は閉じる", async ({ workspace, page }) => {
    test.slow();
    await begin(workspace);
    await field(page, "d の論理名").fill("編集");
    await page.keyboard.press("Enter");
    await writeFile(workspace.path, textOf(["x", "a", "b", "c", "d"]));
    await button(page, "違いを見る…").click({ timeout: 15_000 });
    await button(page, "こちらの編集を捨てて、読み込み直す").click();
    await expect.poll(() => rows(page)).toBe("x,a,b,c,d");
  });
});

test.describe("差し込む空の行で、名前を打たずにコメントに打ったとき", () => {
  test("Tab で、次の空の行へ移り、続けて打てる", async ({ workspace, page }) => {
    await begin(workspace);
    await blank(page, "コメント").fill("説明");
    await page.keyboard.press("Tab");
    await expect(field(page, "column_1 の物理名")).toHaveCount(1);
    await expect.poll(() => rows(page)).toBe("a,b,column_1,+,c,d");
    await expect(blank(page, "物理名")).toBeFocused();
    // 移った先で元に戻しても、空の行に残る
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => rows(page)).toBe("a,b,+,c,d");
    await expect(blank(page, "物理名")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => rows(page)).toBe("a,b,column_1,+,c,d");
    await expect(blank(page, "物理名")).toBeFocused();
    await page.keyboard.type("next");
    await page.keyboard.press("Tab");
    expect(await savedNames(workspace)).toBe("a,b,column_1,next,c,d");
    expect(parseModel(await workspace.read()).tables[0]?.columns[2]?.comment).toBe("説明");
  });

  test("何も打っていなければ、Tab で「差し込みをやめる」へ移る", async ({ workspace, page }) => {
    await begin(workspace);
    await blank(page, "コメント").focus();
    await page.keyboard.press("Tab");
    await expect(cancel(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => rows(page)).toBe("a,b,c,d");
    await expect(field(page, "b の物理名")).toBeFocused();
  });
});
