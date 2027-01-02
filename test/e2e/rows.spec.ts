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

/** フォーカスのある行。欄やボタンではなく、行そのものにある */
const focusedRow = (page: Page) =>
  page.evaluate(() => {
    const e = document.activeElement as HTMLElement;
    return e.matches("tr") ? (e.dataset.column ?? "空の行") : e.matches(".key-row") ? "制約の行" : e.tagName;
  });

test.describe("フォーカスのある行が消えたら、同じ所に来た行へ移り、続けて打っても何も変わらない", () => {
  /** 名前、Delete、Enter のどれを打っても、並びも値も変わらない。Tab で、その行の欄に入れる */
  const isHarmless = async (workspace: Workspace, row: string, left: string) => {
    const { page } = workspace;
    await expect.poll(() => focusedRow(page)).toBe(row);
    await page.keyboard.type("name v");
    for (const key of ["Delete", "Backspace", "Enter"]) await page.keyboard.press(key);
    expect(await names(page)).toBe(left);
    await page.keyboard.press("Tab");
    await expect(page.locator(`tr[data-column=${row}] [data-cell=primaryKey]`)).toBeFocused();
    const model = parseModel(await workspace.read());
    if (await button(page, "保存").isEnabled()) await workspace.save();
    const saved = parseModel(await workspace.read());
    expect(saved.tables.map((t) => t.name)).toEqual(model.tables.map((t) => t.name));
    expect(saved.tables[0]?.columns).toEqual(left.split(",").map((name) => ({ name, type: "text" })));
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
      // 続けて差し込めるよう、空の行が残っている
      await expect.poll(() => focusedRow(page)).toBe("空の行");
      await page.keyboard.type("name");
      await page.keyboard.press("Enter");
      expect(await names(page)).toBe("a,b,c,d");
    });

  test("カラムの削除を、そのカラムの欄でやり直す", async ({ workspace, page }) => {
    await open(workspace);
    await button(page, "b の行を削除").click();
    await button(page, "元に戻す").first().click();
    await field(page, "b の論理名").click();
    await page.keyboard.press(REDO);
    await isHarmless(workspace, "c", "a,c,d");
  });

  test("そのカラムが、ほかの変更で消える", async ({ workspace, page }) => {
    test.slow();
    await open(workspace);
    await field(page, "b の論理名").click();
    await writeFile(workspace.path, textOf(["a", "c", "d"]));
    await expect.poll(() => names(page), { timeout: 15_000 }).toBe("a,c,d");
    await isHarmless(workspace, "c", "a,c,d");
  });

  test("移った行が、そのあとに動いても、フォーカスは外れない", async ({ workspace, page }) => {
    await open(workspace);
    await button(page, "b の行を上へ").press("Enter");
    await expect.poll(() => focusedRow(page)).toBe("b");
    await page.keyboard.press(UNDO);
    await expect.poll(() => names(page)).toBe("a,b,c,d");
    await isHarmless(workspace, "b", "a,b,c,d");
  });

  test("移った行が、ほかの変更で動いても、フォーカスは外れない", async ({ workspace, page }) => {
    test.slow();
    await open(workspace);
    await field(page, "b の論理名").click();
    for (const order of [
      ["a", "c", "d"],
      ["d", "a", "c"],
      ["c", "d", "a"],
    ]) {
      await writeFile(workspace.path, textOf(order));
      await expect.poll(() => names(page), { timeout: 15_000 }).toBe(order.join());
      await expect.poll(() => focusedRow(page)).toBe("c");
    }
    await isHarmless(workspace, "c", "c,d,a");
  });

  test("移った行は枠で示し、窓を離れて戻っても、フォーカスは外れない", async ({ workspace, page }) => {
    await open(workspace);
    await button(page, "b の行を削除").click();
    await button(page, "元に戻す").first().click();
    await field(page, "b の論理名").click();
    await page.keyboard.press(REDO);
    await expect.poll(() => focusedRow(page)).toBe("c");
    const row = page.locator("tr[data-column=c]");
    await expect(row).toHaveCSS("outline-style", "solid");
    // 窓を離れると、移る先のない blur が届く。フォーカスは、戻ったときのために、その行に残る
    await row.evaluate((e) => {
      e.dispatchEvent(new FocusEvent("blur"));
      e.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await isHarmless(workspace, "c", "a,c,d");
  });

  test.describe("編集を捨てて読み込み直す", () => {
    test.beforeEach(() => test.slow());
    const reload = async (workspace: Workspace, label: string) => {
      const { page } = workspace;
      await open(workspace);
      await field(page, "d の論理名").fill("編集");
      await page.keyboard.press("Enter");
      await field(page, label).last().click();
      await writeFile(workspace.path, textOf(["a", "b", "c", "d", "e"]));
      await page.getByRole("button", { name: "違いを見る…" }).waitFor({ timeout: 15_000 });
      await page.keyboard.press("ControlOrMeta+s");
      await button(page, "こちらの編集を捨てて、読み込み直す").click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect.poll(() => names(page)).toBe("a,b,c,d,e");
    };
    test("ふつうの行にいたときは、同じ所の行へ移る", async ({ workspace }) => {
      await reload(workspace, "c の論理名");
      await isHarmless(workspace, "c", "a,b,c,d,e");
    });
    test("末尾の空の行にいたときは、そこに残る", async ({ workspace, page }) => {
      await reload(workspace, "新しいカラムの物理名");
      await expect(field(page, "新しいカラムの物理名")).toBeFocused();
      await page.keyboard.type("foo");
      await page.keyboard.press("Enter");
      expect(await names(page)).toBe("a,b,c,d,e,foo");
    });
  });

  for (const how of ["Escape", "Enter", "ボタン"])
    test(`差し込みをやめても、末尾の空の行に残った断られた文字は、カラムにならない: ${how}`, async ({
      workspace,
      page,
    }) => {
      await open(workspace);
      await field(page, "新しいカラムの物理名").fill("b");
      await page.keyboard.press("Enter");
      await button(page, "b の行を削除").click();
      await button(page, "a の行の下に差し込む").click();
      await expect(field(page, "新しいカラムの物理名").first()).toBeFocused();
      if (how === "ボタン") await button(page, "差し込みをやめる").click();
      else await page.keyboard.press(how);
      await expect(field(page, "a の物理名")).toBeFocused();
      expect(await names(page)).toBe("a,c,d");
      await expect(field(page, "新しいカラムの物理名")).toHaveValue("b");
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
    // 表の外で離しても、終わったことが分かる
    await page.mouse.move(c.x + 300, 200, { steps: 3 });
    await page.mouse.up();
    await expect(page.locator("tr.dragging")).toHaveCount(0);
    expect(await names(page)).toBe("b,c,a,d");
    await button(page, "元に戻す").click();
    await expect.poll(() => names(page)).toBe("a,b,c,d");
  });

  test("指でつまんでいる間は、別の指の動きで並びが変わらない", async ({ workspace, page }) => {
    await open(workspace);
    const box = async (column: string) => {
      const found = await page.locator(`tr[data-column=${column}] .grip`).boundingBox();
      if (!found) throw new Error(`${column} のつまみがない`);
      return { x: Math.round(found.x + 8), y: Math.round(found.y + found.height / 2) };
    };
    const [a, b, c, d] = [await box("a"), await box("b"), await box("c"), await box("d")];
    const cdp = await page.context().newCDPSession(page);
    type Finger = { x: number; y: number; id: number };
    /** touchEnd では、離す指だけを渡す */
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...touchPoints: Finger[]) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    const first = { ...a, id: 1 };
    const second = { ...d, id: 2 };
    const held = page.locator("tr.dragging");
    await touch("touchStart", first);
    await expect(held).toHaveAttribute("data-column", "a");
    // 2 本目の指で、別のつまみを押して、表をなぞる。c の行の、入れ替わる所まで動かす
    await touch("touchStart", first, second);
    await touch("touchMove", first, { ...second, y: d.y - 4 });
    await touch("touchMove", first, { ...second, y: c.y + 8 });
    await workspace.settled();
    await expect(held).toHaveAttribute("data-column", "a");
    expect(await names(page)).toBe("a,b,c,d");
    // 2 本目を離しても、1 本目ではつまんだまま
    await touch("touchEnd", { ...second, y: c.y + 8 });
    await workspace.settled();
    await expect(held).toHaveAttribute("data-column", "a");
    await touch("touchMove", { ...first, y: b.y + 8 });
    await expect.poll(() => names(page)).toBe("b,a,c,d");
    await touch("touchEnd", { ...first, y: b.y + 8 });
    await expect(held).toHaveCount(0);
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
    await page.keyboard.press("Enter");
    await expect.poll(() => focusedRow(page)).toBe("空の行");
  });

  test("「↑」を続けて押すと、同じカラムが上がり続ける", async ({ workspace, page }) => {
    await open(workspace);
    await button(page, "d の行を上へ").press("Enter");
    await expect.poll(() => names(page)).toBe("a,b,d,c");
    await page.keyboard.press("Enter");
    await expect.poll(() => names(page)).toBe("a,d,b,c");
    // 端まで来るとボタンを押せなくなる。その行に残り、続けて押しても何も起きない
    await page.keyboard.press("Enter");
    await expect.poll(() => names(page)).toBe("d,a,b,c");
    await expect.poll(() => focusedRow(page)).toBe("d");
    await page.keyboard.press("Enter");
    expect(await names(page)).toBe("d,a,b,c");
    await button(page, "b の行を下へ").press("Enter");
    await expect.poll(() => names(page)).toBe("d,a,c,b");
    await expect.poll(() => focusedRow(page)).toBe("b");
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

    test(`${title}: 行が消えたら、同じ所の行へ移る。「削除」は続けて押せる`, async ({ workspace, page }) => {
      await openKeys(workspace);
      await button(page, `${names[1]} を削除`).click();
      await button(page, "元に戻す").first().click();
      await field(page, `${title} ${names[1]} の名前`).click();
      await page.keyboard.press(REDO);
      await expect(field(page, `${title} ${names[1]} の名前`)).toHaveCount(0);
      await expect.poll(() => focusedRow(page)).toBe("制約の行");
      await page.keyboard.type("uq t");
      await page.keyboard.press("Enter");
      expect((await saved(workspace))[kind]).toBe(`${names[0]},${names[2]}`);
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

  test("ビューのカラム: 行が消えたら、同じ所の行へ移る。「削除」は続けて押せる", async ({
    workspace,
    page,
  }) => {
    await openView(workspace);
    await button(page, "b の行を削除").click();
    await button(page, "元に戻す").first().click();
    await field(page, "b の論理名").click();
    await page.keyboard.press(REDO);
    await expect.poll(() => names(page)).toBe("a,c");
    await expect.poll(() => focusedRow(page)).toBe("c");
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

  test("型ドメイン: 上の行の削除を元に戻しても、打った文字は同じ型ドメインに入り、行が消えても隣に入らない", async ({
    workspace,
    page,
  }) => {
    await begin(workspace);
    const domains = async () => {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      if (await button(page, "保存").isEnabled()) await workspace.save();
      await button(page, "モデルの設定").click();
      return parseModel(await workspace.read())
        .domains.map((d) => d.name)
        .join();
    };
    await button(page, "モデルの設定").click();
    await button(page, "型ドメイン d1 を削除").click();
    await field(page, "型ドメイン d2 の名前").click();
    await page.keyboard.press(UNDO);
    await expect(field(page, "型ドメイン d1 の名前")).toBeVisible();
    await type(page, "x");
    expect(await domains()).toBe("d1,d2x,d3");
    await button(page, "型ドメイン d1 を削除").click();
    await page.keyboard.press(UNDO);
    await field(page, "型ドメイン d1 の名前").click();
    await page.keyboard.press(REDO);
    await expect(field(page, "型ドメイン d1 の名前")).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TR");
    await type(page, "y");
    expect(await domains()).toBe("d2x,d3");
  });
});
