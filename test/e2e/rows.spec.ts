// 行が増減しても、フォーカスと打った文字は、同じ項目に付いていく。
// 付いていかないと、続けて打った文字が隣の項目に入り、知らないうちに名前や値が変わる。
import { writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const names = (page: Page) =>
  page
    .locator("tr[data-column]")
    .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-column")).join());

const textOf = (columns: readonly string[]) =>
  serializeModel({
    ...parseModel(exampleText),
    tables: [{ name: "t", columns: columns.map((name) => ({ name, type: "text" })) }],
    relations: [],
    layout: { t: { x: 80, y: 80 } },
  });
const open = async (workspace: Workspace, columns = ["a", "b", "c", "d"]) => {
  await workspace.open(textOf(columns));
  await workspace.table("t").click({ position: { x: 40, y: 10 } });
  await expect.poll(() => names(workspace.page)).toBe(columns.join());
};
const savedTable = async (workspace: Workspace) => {
  // 何も変わっていなければ、保存は押せない
  if (await button(workspace.page, "保存").isEnabled()) await workspace.save();
  return parseModel(await workspace.read()).tables[0];
};
const UNDO = "ControlOrMeta+z";
const REDO = "ControlOrMeta+Shift+z";

test.describe("上の行が増減しても、続けて打った文字は、同じ行に入る", () => {
  /** 欄に入る操作と、そこに x を打ったあとのカラムの並び */
  const places: [string, (page: Page) => Promise<void>, (above: string) => string][] = [
    [
      "末尾の空の行",
      (page) => field(page, "新しいカラムの物理名").last().click(),
      (above) => `${above}b,c,d,x`,
    ],
    ["差し込む空の行", (page) => button(page, "b の行の下に差し込む").click(), (above) => `${above}b,x,c,d`],
    [
      "ふつうの行",
      async (page) => {
        await field(page, "c の物理名").click();
        await page.keyboard.press("End");
      },
      (above) => `${above}b,cx,d`,
    ],
  ];
  const type = async (page: Page) => {
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
  };
  for (const [title, enter, expected] of places) {
    test(`${title}で、元に戻して行が増える`, async ({ workspace, page }) => {
      await open(workspace);
      await button(page, "a の行を削除").click();
      await enter(page);
      await page.keyboard.press(UNDO);
      await expect.poll(() => names(page)).toBe("a,b,c,d");
      await type(page);
      expect((await savedTable(workspace))?.columns.map((c) => c.name).join()).toBe(expected("a,"));
    });

    test(`${title}で、やり直して行が減る`, async ({ workspace, page }) => {
      await open(workspace);
      await button(page, "a の行を削除").click();
      await button(page, "元に戻す").first().click();
      await expect.poll(() => names(page)).toBe("a,b,c,d");
      await enter(page);
      await page.keyboard.press(REDO);
      await expect.poll(() => names(page)).toBe("b,c,d");
      await type(page);
      expect((await savedTable(workspace))?.columns.map((c) => c.name).join()).toBe(expected(""));
    });

    test(`${title}で、ほかの変更を反映して行が減り、また増える`, async ({ workspace, page }) => {
      test.slow();
      await open(workspace);
      await enter(page);
      await writeFile(workspace.path, textOf(["b", "c", "d"]));
      await expect.poll(() => names(page), { timeout: 15_000 }).toBe("b,c,d");
      await writeFile(workspace.path, textOf(["z", "b", "c", "d"]));
      await expect.poll(() => names(page), { timeout: 15_000 }).toBe("z,b,c,d");
      await type(page);
      expect((await savedTable(workspace))?.columns.map((c) => c.name).join()).toBe(expected("z,"));
    });
  }
});

test.describe("フォーカスのある行が消えても、続けて打った文字は、ほかのカラムに入らない", () => {
  /** x を打って確定しても、a、b、c、d の名前と値は変わらない */
  const isHarmless = async (workspace: Workspace, left: string[]) => {
    const { page } = workspace;
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
    const columns = (await savedTable(workspace))?.columns ?? [];
    expect(columns.filter((c) => left.includes(c.name))).toEqual(
      left.map((name) => ({ name, type: "text" })),
    );
  };

  for (const cell of ["物理名", "論理名", "コメント"])
    test(`足したカラムの${cell}で、足したことを元に戻す`, async ({ workspace, page }) => {
      await open(workspace);
      await button(page, "b の行の下に差し込む").click();
      await page.keyboard.type("n");
      await page.keyboard.press("Enter");
      await expect.poll(() => names(page)).toBe("a,b,n,c,d");
      await field(page, `n の${cell}`).click();
      await page.keyboard.press(UNDO);
      await expect.poll(() => names(page)).toBe("a,b,c,d");
      await isHarmless(workspace, ["a", "b", "c", "d"]);
    });

  test("カラムの削除を、そのカラムの欄でやり直す", async ({ workspace, page }) => {
    await open(workspace);
    await button(page, "b の行を削除").click();
    await button(page, "元に戻す").first().click();
    await field(page, "b の論理名").click();
    await page.keyboard.press(REDO);
    await expect.poll(() => names(page)).toBe("a,c,d");
    await isHarmless(workspace, ["a", "c", "d"]);
  });

  test("そのカラムが、ほかの変更で消える", async ({ workspace, page }) => {
    test.slow();
    await open(workspace);
    await field(page, "b の論理名").click();
    await writeFile(workspace.path, textOf(["a", "c", "d"]));
    await expect.poll(() => names(page), { timeout: 15_000 }).toBe("a,c,d");
    await isHarmless(workspace, ["a", "c", "d"]);
  });
});

test.describe("行が動いても、続けて操作できる", () => {
  test("つまみで下へ動かす間に、つまみから横へ外れても、離すまで続く", async ({ workspace, page }) => {
    await open(workspace);
    const box = async (column: string) => {
      const found = await page.locator(`tr[data-column=${column}] .grip`).boundingBox();
      if (!found) throw new Error(`${column} のつまみがない`);
      return found;
    };
    const [a, b, c] = [await box("a"), await box("b"), await box("c")];
    await page.mouse.move(a.x + 4, a.y + 8);
    await page.mouse.down();
    // 行が 1 つ動いたあとは、表の中の、つまみのない所を通る
    await page.mouse.move(b.x + 4, b.y + b.height - 2, { steps: 5 });
    await expect.poll(() => names(page)).toBe("b,a,c,d");
    await page.mouse.move(c.x + 300, c.y + c.height - 2, { steps: 5 });
    await expect.poll(() => names(page)).toBe("b,c,a,d");
    await expect(page.locator("tr.dragging")).toHaveAttribute("data-column", "a");
    await page.mouse.up();
    await expect(page.locator("tr.dragging")).toHaveCount(0);
    await button(page, "元に戻す").click();
    await expect.poll(() => names(page)).toBe("a,b,c,d");
  });

  test("Alt+↓ で見えない所まで動かしても、その行が見えるように送る", async ({ workspace, page }) => {
    await open(
      workspace,
      [...Array(30)].map((_, i) => `c${i}`),
    );
    await field(page, "c0 の物理名").click();
    for (let i = 0; i < 25; i++) await page.keyboard.press("Alt+ArrowDown");
    await expect(field(page, "c0 の物理名")).toBeFocused();
    await expect(field(page, "c0 の物理名")).toBeInViewport();
  });

  test("「削除」を続けて押すと、同じ所に来た行が消える", async ({ workspace, page }) => {
    await open(workspace);
    await button(page, "b の行を削除").press("Enter");
    await expect(button(page, "c の行を削除")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => names(page)).toBe("a,d");
    await expect(button(page, "d の行を削除")).toBeFocused();
    // 最後の行を消したら、空の行へ移る
    await page.keyboard.press("Enter");
    await expect(field(page, "新しいカラムの物理名")).toBeFocused();
  });

  test("「↑」を続けて押すと、同じカラムが上がり続ける", async ({ workspace, page }) => {
    await open(workspace);
    await button(page, "d の行を上へ").press("Enter");
    await expect.poll(() => names(page)).toBe("a,b,d,c");
    await page.keyboard.press("Enter");
    await expect.poll(() => names(page)).toBe("a,d,b,c");
  });
});

test.describe("ほかの表でも、打った文字は同じ項目に入る", () => {
  const money = { type: "numeric(12,0)" };
  const begin = async (workspace: Workspace) => {
    await workspace.open(
      serializeModel({
        ...parseModel(exampleText),
        domains: ["d1", "d2", "d3"].map((name) => ({ name, ...money })),
        tables: [
          {
            name: "t",
            columns: [{ name: "a", type: "text" }],
            uniques: ["k1", "k2", "k3"].map((name) => ({ name, columns: ["a"] })),
            indexes: ["x1", "x2", "x3"].map((name) => ({ name, columns: [{ name: "a" }] })),
          },
        ],
        views: [{ name: "v", sql: ["SELECT 1"], columns: ["a", "b", "c"].map((name) => ({ name })) }],
        relations: [],
        layout: { t: { x: 80, y: 80 }, v: { x: 80, y: 400 } },
      }),
    );
  };
  const openKeys = async (workspace: Workspace) => {
    await begin(workspace);
    await workspace.table("t").click({ position: { x: 40, y: 10 } });
    await workspace.page.getByRole("tab", { name: "ユニーク制約・インデックス" }).click();
  };
  const openView = async (workspace: Workspace) => {
    await begin(workspace);
    await workspace.page.getByRole("navigation").getByRole("button", { name: "v", exact: true }).click();
  };
  const saved = async (workspace: Workspace) => {
    if (await button(workspace.page, "保存").isEnabled()) await workspace.save();
    const model = parseModel(await workspace.read());
    const join = (list: readonly { name: string }[] | undefined) => list?.map((x) => x.name).join();
    return {
      uniques: join(model.tables[0]?.uniques),
      indexes: join(model.tables[0]?.indexes),
      view: join(model.views[0]?.columns),
    };
  };
  const type = async (page: Page, text: string) => {
    await page.keyboard.press("End");
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
  };

  for (const [title, kind, names, expected] of [
    ["ユニーク制約", "uniques", ["k1", "k2", "k3"], "k1,k2x,k3"],
    ["インデックス", "indexes", ["x1", "x2", "x3"], "x1,x2x,x3"],
  ] as const) {
    test(`${title}: 上の行の削除を、別の行の欄で元に戻す`, async ({ workspace, page }) => {
      await openKeys(workspace);
      await button(page, `${names[0]} を削除`).click();
      await field(page, `${title} ${names[1]} の名前`).click();
      await page.keyboard.press(UNDO);
      await expect(field(page, `${title} ${names[0]} の名前`)).toBeVisible();
      await type(page, "x");
      expect((await saved(workspace))[kind]).toBe(expected);
    });

    test(`${title}: 行が消えたら、追加のボタンへ移る。「削除」は続けて押せる`, async ({
      workspace,
      page,
    }) => {
      await openKeys(workspace);
      await button(page, `${names[1]} を削除`).click();
      await button(page, "元に戻す").first().click();
      await field(page, `${title} ${names[1]} の名前`).click();
      await page.keyboard.press(REDO);
      await expect(field(page, `${title} ${names[1]} の名前`)).toHaveCount(0);
      await expect(button(page, `${title}を追加`)).toBeFocused();
      await button(page, `${names[0]} を削除`).press("Enter");
      await expect(button(page, `${names[2]} を削除`)).toBeFocused();
    });
  }

  test("ビューのカラム: 上の行の削除を、別の行と空の行の欄で元に戻す", async ({ workspace, page }) => {
    await openView(workspace);
    await button(page, "a の行を削除").click();
    await field(page, "b の物理名").click();
    await page.keyboard.press(UNDO);
    await expect.poll(() => names(page)).toBe("a,b,c");
    await type(page, "x");
    await expect.poll(() => names(page)).toBe("a,bx,c");
    await button(page, "a の行を削除").click();
    await field(page, "新しいカラムの物理名").click();
    await page.keyboard.press(UNDO);
    await expect.poll(() => names(page)).toBe("a,bx,c");
    await type(page, "n");
    await expect(field(page, "新しいカラムの物理名")).toBeFocused();
    expect((await saved(workspace)).view).toBe("a,bx,c,n");
  });

  test("ビューのカラム: 行が消えたら、空の行へ移る。「削除」は続けて押せる", async ({ workspace, page }) => {
    await openView(workspace);
    await button(page, "b の行を削除").click();
    await button(page, "元に戻す").first().click();
    await field(page, "b の論理名").click();
    await page.keyboard.press(REDO);
    await expect.poll(() => names(page)).toBe("a,c");
    await expect(field(page, "新しいカラムの物理名")).toBeFocused();
    await button(page, "a の行を削除").press("Enter");
    await expect(button(page, "c の行を削除")).toBeFocused();
  });

  test("型ドメイン: 「削除」を続けて押せる", async ({ workspace, page }) => {
    await begin(workspace);
    await button(page, "モデルの設定").click();
    await button(page, "型ドメイン d1 を削除").press("Enter");
    await expect(button(page, "型ドメイン d2 を削除")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button(page, "型ドメイン d3 を削除")).toBeFocused();
  });
});
