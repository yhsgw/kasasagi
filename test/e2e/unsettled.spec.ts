// 打ちかけの文字と、断られた文字の扱い。保存、ほかの変更の反映、「元に戻す」が、どの欄の何を見て決まるかを確かめる。
// 欄がなくなったあとに判断だけが残ると、保存も反映もできないままになる。
import { writeFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { translator } from "../../src/i18n/message.ts";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const status = (page: Page) => page.getByTestId("status");
const notice = (page: Page) => page.locator(".notice");
const bar = (page: Page) => page.getByRole("region", { name: "ファイルの変更" });
const rejected = (page: Page) => page.locator("[data-rejected]");
const save = (page: Page) => page.keyboard.press("ControlOrMeta+s");

async function select(workspace: Workspace, name: string): Promise<void> {
  await workspace.table(name).click({ position: { x: 40, y: 10 } });
  await expect(field(workspace.page, "テーブルの物理名")).toHaveValue(name);
}
/** 使えない文字を打って、欄を離れる */
async function reject(page: Page, label: string, value: string): Promise<void> {
  const count = await rejected(page).count();
  await field(page, label).fill(value);
  await page.keyboard.press("Tab");
  await expect(rejected(page)).toHaveCount(count + 1);
}
/** 保存でき、そのあとにほかで変わったファイルも反映される。canRedo なら、反映を選べば、待たされずに反映される */
async function savesAndReflects(workspace: Workspace, page: Page, canRedo = false): Promise<void> {
  await expect(rejected(page)).toHaveCount(0);
  await save(page);
  await expect(notice(page)).toContainText("保存しました");
  await expect(status(page)).toHaveText("保存済み");
  await writeFile(workspace.path, (await workspace.read()).replace("合計金額", "ほかの人の金額"));
  if (canRedo) {
    await bar(page).getByRole("button", { name: "図に反映する" }).click({ timeout: 15_000 });
    // 断られた文字が残っていれば、ここで「入力や操作が終わると、図に反映します」に変わり、反映されない
    await expect(bar(page)).toContainText("図に反映しました");
  }
  await expect(workspace.table("orders")).toContainText("ほかの人の金額", { timeout: 15_000 });
  await expect(status(page)).toHaveText("保存済み");
}

test.describe("断られた文字の欄がなくなったら、保存でき、ほかの変更も反映する", () => {
  // 画面がたずねる間隔を待つので、混んだ環境では時間がかかる
  test.beforeEach(() => test.slow());

  const ways: [string, (workspace: Workspace, page: Page) => Promise<void>][] = [
    ["別のテーブルを選ぶ", (workspace) => select(workspace, "orders")],
    ["行を削除する", async (_, page) => button(page, "email の行を削除").click()],
    ["テーブルを削除する", async (_, page) => button(page, "テーブルを削除").click()],
    ["編集欄を閉じる", async (_, page) => button(page, "編集欄を閉じる").click()],
  ];
  for (const [title, leave] of ways) {
    test(title, async ({ workspace, page }) => {
      await workspace.open(exampleText);
      await select(workspace, "customers");
      await reject(page, "email の物理名", "id");
      await save(page);
      await expect(notice(page)).toContainText("保存していません。カラム「id」は、すでにあります");
      await leave(workspace, page);
      await savesAndReflects(workspace, page);
    });
  }

  test("モデルの設定を閉じる", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await button(page, "モデルの設定").click();
    await reject(page, "型ドメイン 金額 の名前", "");
    await save(page);
    await expect(notice(page)).toContainText("保存していません。");
    await page.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
    await savesAndReflects(workspace, page);
  });

  test("DB の種類が変わったファイルを開き直す", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    await reject(page, "email の物理名", "id");
    const other = exampleText
      .replace('"formatVersion": 1', '"formatVersion": 2')
      .replace('"postgresql"', '"mysql"')
      .replace(/^ {2}"schema".*\n/m, "")
      .replaceAll("timestamptz", "datetime")
      .replace(', "default": "now()"', "")
      .replaceAll(', "identity": "always"', "");
    await writeFile(workspace.path, other);
    await bar(page).getByRole("button", { name: "開き直す" }).click({ timeout: 15_000 });
    await expect(page.locator(".toolbar .database")).toHaveText("MySQL");
    await savesAndReflects(workspace, page);
  });

  test("元に戻して値が変わり、打った文字が捨てられる", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    await field(page, "email の物理名").fill("mail");
    await page.keyboard.press("Enter");
    await reject(page, "mail の物理名", "id");
    await button(page, "元に戻す").click();
    await expect(field(page, "email の物理名")).toHaveValue("email");
    await savesAndReflects(workspace, page, true);
  });
});

for (const [title, order] of [
  ["上の欄から", ["id", "email"]],
  ["下の欄から", ["email", "id"]],
] as const) {
  test(`断られた欄が 2 つあれば、保存で、画面の並びで先の欄に戻る: ${title}断られたとき`, async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    for (const name of order) await reject(page, `${name} の物理名`, name === "id" ? "email" : "id");
    await save(page);
    await expect(notice(page)).toContainText("保存していません。カラム「email」は、すでにあります");
    await expect(field(page, "id の物理名")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(rejected(page)).toHaveCount(1);
    await save(page);
    await expect(notice(page)).toContainText("保存していません。カラム「id」は、すでにあります");
    await expect(field(page, "email の物理名")).toBeFocused();
    expect(await workspace.read()).toBe(exampleText);
    await page.keyboard.press("Escape");
    await expect(rejected(page)).toHaveCount(0);
    await save(page);
    await expect(notice(page)).toContainText("保存しました");
  });
}

test.describe("断られた文字は、打った項目だけに残る", () => {
  const TYPE = "型を入力してください";
  const grid = (page: Page) => page.locator("tr[data-column]");
  const names = (page: Page) =>
    grid(page).evaluateAll((rows) => rows.map((r) => r.getAttribute("data-column")));
  /** 断られた欄の名前と、そこに見えている文字 */
  const left = (page: Page) =>
    rejected(page).evaluateAll((all) =>
      all.map((e) => [e.getAttribute("aria-label"), (e as HTMLInputElement).value]),
    );

  test("行を削除しても、次の行に移らない。元に戻しても、捨てた文字は戻らない", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    // 次の行の customer_id も、同じ bigint
    await reject(page, "id の型", "");
    await button(page, "id の行を削除").click();
    await expect(field(page, "customer_id の型")).toHaveValue("bigint");
    expect(await left(page)).toEqual([]);
    await button(page, "元に戻す").first().click();
    await expect(field(page, "id の型")).toHaveValue("bigint");
    expect(await left(page)).toEqual([]);
    await save(page);
    await expect(notice(page)).toContainText("保存しました");
  });

  test("上の行を削除しても、行を入れ替えても、差し込んでも、その項目に残る", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await reject(page, "customer_id の型", "");
    const kept = [["customer_id の型", ""]];
    await button(page, "customer_id の行を上へ").click();
    await expect.poll(() => names(page)).toEqual(["customer_id", "id", "total", "ordered_at"]);
    expect(await left(page)).toEqual(kept);
    await button(page, "customer_id の行を下へ").click();
    await button(page, "id の行の下に差し込む").click();
    await page.keyboard.type("memo");
    await page.keyboard.press("Enter");
    await expect.poll(() => names(page)).toEqual(["id", "memo", "customer_id", "total", "ordered_at"]);
    expect(await left(page)).toEqual(kept);
    await button(page, "id の行を削除").click();
    await expect.poll(() => names(page)).toEqual(["memo", "customer_id", "total", "ordered_at"]);
    expect(await left(page)).toEqual(kept);
    await save(page);
    await expect(notice(page)).toContainText(`保存していません。${TYPE}`);
    await expect(field(page, "customer_id の型")).toBeFocused();
    await page.keyboard.type("text");
    await save(page);
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toMatch(/"name": "customer_id", "logicalName": "顧客ID", "type": "text"/);
  });

  test("カラムとテーブルの名前を変えても、その項目に残り、続けて次の欄へ移れる", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await reject(page, "customer_id の型", "");
    await field(page, "customer_id の物理名").fill("buyer_id");
    await page.keyboard.press("Tab");
    await expect(field(page, "buyer_id の論理名")).toBeFocused();
    expect(await left(page)).toEqual([["buyer_id の型", ""]]);
    await field(page, "buyer_id の物理名").fill("client_id");
    await page.keyboard.press("Enter");
    await expect(field(page, "total の物理名")).toBeFocused();
    expect(await left(page)).toEqual([["client_id の型", ""]]);
    await field(page, "テーブルの物理名").fill("purchases");
    await page.keyboard.press("Tab");
    await expect(field(page, "テーブルの論理名")).toBeFocused();
    await expect(field(page, "テーブルの物理名")).toHaveValue("purchases");
    expect(await left(page)).toEqual([["client_id の型", ""]]);
  });

  test("末尾の空の行に打った文字は、上の行を削除しても残る", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    await reject(page, "新しいカラムの物理名", "id");
    await button(page, "email の行を削除").click();
    await expect.poll(() => names(page)).toEqual(["id"]);
    expect(await left(page)).toEqual([["新しいカラムの物理名", "id"]]);
    await save(page);
    await expect(field(page, "新しいカラムの物理名")).toBeFocused();
    await page.keyboard.press("Escape");
    await save(page);
    await expect(notice(page)).toContainText("保存しました");
  });

  test("空の行で断られた文字は、その行がカラムになっても、次の空の行に移らない", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    await reject(page, "新しいカラムの物理名", "id");
    await field(page, "新しいカラムの論理名").fill("備考");
    await page.keyboard.press("Tab");
    await expect(grid(page)).toHaveCount(3);
    await expect(field(page, "新しいカラムの物理名")).toHaveValue("");
    await expect(
      grid(page)
        .nth(2)
        .getByLabel(/の論理名$/),
    ).toHaveValue("備考");
  });

  test("空の行に残った文字は、ほかの欄でその行がカラムになったら、そのカラムに残る", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    for (const [name, inserts] of [
      ["memo", false],
      ["note", true],
    ] as const) {
      if (inserts) await button(page, "id の行の下に差し込む").click();
      const logical = field(page, "新しいカラムの論理名").first();
      // 前後の空白は使えない
      await logical.fill("備考 ");
      await page.keyboard.press("Tab");
      await field(page, "新しいカラムの物理名").first().fill(name);
      await page.keyboard.press("Enter");
      await expect(field(page, `${name} の論理名`)).toHaveValue("備考 ");
      expect(await left(page)).toEqual([[`${name} の論理名`, "備考 "]]);
      await field(page, `${name} の論理名`).fill("備考");
      await page.keyboard.press("Tab");
      await expect(rejected(page)).toHaveCount(0);
    }
    await expect.poll(() => names(page)).toEqual(["id", "note", "email", "memo"]);
  });

  for (const [typed, other] of [
    ["差し込んだ行", "末尾の行"],
    ["末尾の行", "差し込んだ行"],
  ] as const) {
    test(`空の行が 2 つあるとき、${typed}に残った文字は、${other}がカラムになっても消えない`, async ({
      workspace,
      page,
    }) => {
      await workspace.open(exampleText);
      await select(workspace, "orders");
      const blanks = field(page, "新しいカラムの物理名");
      const inserts = typed === "差し込んだ行";
      if (inserts) await button(page, "id の行の下に差し込む").click();
      await blanks.first().fill("total");
      await page.keyboard.press("Tab");
      await expect(rejected(page)).toHaveCount(1);
      if (!inserts) await button(page, "id の行の下に差し込む").click();
      await expect(blanks).toHaveCount(2);
      await blanks.nth(inserts ? 1 : 0).fill("memo");
      await page.keyboard.press("Enter");
      await expect.poll(() => names(page)).toContain("memo");
      expect(await left(page)).toEqual([["新しいカラムの物理名", "total"]]);
      await expect(blanks.nth(inserts ? 0 : 1)).toHaveValue("total");
      await save(page);
      await expect(notice(page)).toContainText("保存していません。カラム「total」は、すでにあります");
      expect(await workspace.read()).toBe(exampleText);
    });
  }

  test("差し込んだ行に残った文字は、下の行を削除して末尾に来ても消えない", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await button(page, "total の行の下に差し込む").click();
    const blank = field(page, "新しいカラムの物理名").first();
    await blank.fill("id");
    await page.keyboard.press("Tab");
    await expect(rejected(page)).toHaveCount(1);
    await button(page, "ordered_at の行を削除").click();
    await expect.poll(() => names(page)).toEqual(["id", "customer_id", "total"]);
    expect(await left(page)).toEqual([["新しいカラムの物理名", "id"]]);
    await save(page);
    await expect(notice(page)).toContainText("保存していません。カラム「id」は、すでにあります");
    await blank.fill("memo");
    await save(page);
    await expect(notice(page)).toContainText("保存しました");
    await expect.poll(() => names(page)).toEqual(["id", "customer_id", "total", "memo"]);
  });

  test("差し込んだ行があって下の行が 2 つ以上減っても、末尾の空の行に続けて打った文字は、同じカラムに入る", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    const logicals = () =>
      grid(page)
        .getByLabel(/の論理名$/)
        .evaluateAll((all) => all.map((e) => (e as HTMLInputElement).value));
    /** 末尾の空の行に、名前と論理名を続けて打つ */
    const add = async () => {
      await field(page, "新しいカラムの物理名").last().fill("memo");
      await page.keyboard.press("Tab");
      await page.keyboard.type("備考");
      await page.keyboard.press("Enter");
    };
    await button(page, "total の行の下に差し込む").click();
    await button(page, "ordered_at の行を削除").click();
    await button(page, "total の行を削除").click();
    await add();
    await expect.poll(() => names(page)).toEqual(["id", "customer_id", "memo"]);
    expect(await logicals()).toEqual(["注文ID", "顧客ID", "備考"]);

    // 続けて差し込んだ行を、元に戻したとき
    for (let i = 0; i < 4; i++) await button(page, "元に戻す").click();
    await expect.poll(() => names(page)).toEqual(["id", "customer_id", "total", "ordered_at"]);
    await button(page, "total の行の下に差し込む").click();
    for (const name of ["a", "b", "c"]) {
      await page.keyboard.type(name);
      await page.keyboard.press("Enter");
    }
    await expect.poll(() => names(page)).toEqual(["id", "customer_id", "total", "a", "b", "c", "ordered_at"]);
    for (let i = 0; i < 3; i++) await button(page, "元に戻す").click();
    await add();
    await expect.poll(() => names(page)).toEqual(["id", "customer_id", "total", "ordered_at", "memo"]);
    expect((await logicals()).at(-1)).toBe("備考");
  });

  test("差し込んだ行が末尾に来ても、最後のカラムで Alt+↓ を押したとき、空の行へ移らない", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await button(page, "total の行の下に差し込む").click();
    await button(page, "ordered_at の行を削除").click();
    await field(page, "total の論理名").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(field(page, "total の論理名")).toBeFocused();
    expect(await names(page)).toEqual(["id", "customer_id", "total"]);
  });

  test("空の行で断られた名前と型は、ほかの欄でカラムになっても、そのカラムに残り、保存しない", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await reject(page, "新しいカラムの物理名", "id");
    await reject(page, "新しいカラムの型", "a;b");
    await field(page, "新しいカラムの論理名").fill("備考");
    await save(page);
    await expect(notice(page)).toContainText("保存していません。カラム「id」は、すでにあります");
    expect(await workspace.read()).toBe(exampleText);
    const row = grid(page).nth(4);
    await expect(row.getByLabel(/の物理名$/)).toHaveValue("id");
    await expect(row.getByLabel(/の物理名$/)).toBeFocused();
    await expect(row.getByLabel(/の型$/)).toHaveValue("a;b");
    expect((await left(page)).length).toBe(2);
    await expect(field(page, "新しいカラムの物理名")).toHaveValue("");
    await row.getByLabel(/の物理名$/).fill("memo");
    await page.keyboard.press("Tab");
    await field(page, "memo の型").fill("text");
    await save(page);
    await expect(notice(page)).toContainText("保存しました");
    expect(await workspace.read()).toMatch(/"name": "memo", "logicalName": "備考", "type": "text"/);
  });

  test("カラムの名前の変更を元に戻しても、やり直しても、そのカラムのほかの欄に残る", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await field(page, "customer_id の物理名").fill("buyer_id");
    await page.keyboard.press("Tab");
    await reject(page, "buyer_id の型", "");
    await button(page, "元に戻す").click();
    await expect.poll(() => left(page)).toEqual([["customer_id の型", ""]]);
    await button(page, "やり直す").click();
    await expect.poll(() => left(page)).toEqual([["buyer_id の型", ""]]);
  });

  test("ほかの変更で行がずれても、続けて打った文字と日本語の変換が、同じ項目に入る", async ({
    workspace,
    page,
  }) => {
    test.slow();
    await workspace.open(exampleText);
    await select(workspace, "orders");
    const logical = field(page, "total の論理名");
    await logical.focus();
    const model = parseModel(exampleText);
    const added = {
      ...model,
      tables: model.tables.map((t) =>
        t.name === "orders" ? { ...t, columns: [{ name: "first", type: "text" }, ...t.columns] } : t,
      ),
    };
    await writeFile(workspace.path, serializeModel(added));
    await expect.poll(() => names(page), { timeout: 15_000 }).toContain("first");
    await expect(logical).toBeFocused();
    const cdp = await page.context().newCDPSession(page);
    await logical.fill("");
    await cdp.send("Input.imeSetComposition", { text: "ごうけい", selectionStart: 4, selectionEnd: 4 });
    await expect(logical).toHaveValue("ごうけい");
    await cdp.send("Input.insertText", { text: "合計" });
    await page.keyboard.press("Enter");
    await expect(logical).toHaveValue("合計");
    await expect(field(page, "ordered_at の論理名")).toBeFocused();
    await expect(field(page, "customer_id の論理名")).toHaveValue("顧客ID");
  });

  test("元に戻して捨てた文字は、やり直しても戻らない", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    await field(page, "email の物理名").fill("mail");
    await page.keyboard.press("Enter");
    await reject(page, "mail の物理名", "id");
    await button(page, "元に戻す").click();
    await expect(field(page, "email の物理名")).toHaveValue("email");
    await button(page, "やり直す").click();
    await expect(field(page, "mail の物理名")).toHaveValue("mail");
    expect(await left(page)).toEqual([]);
    await save(page);
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toContain('"mail"');
  });

  test("ビューのカラム、制約、インデックス、型ドメインでも、上の行を削除して、次の行に移らない", async ({
    workspace,
    page,
  }) => {
    const model = parseModel(exampleText);
    const [customers, ...rest] = model.tables;
    if (!customers) throw new Error("例のモデルが変わった");
    const money = { type: "numeric(12,0)" };
    await workspace.open(
      serializeModel({
        ...model,
        domains: [
          { name: "a", ...money },
          { name: "b", ...money },
          { name: "c", ...money },
        ],
        tables: [
          {
            ...customers,
            uniques: ["k1", "k2", "k3"].map((name) => ({ name, columns: ["email"] })),
            indexes: ["x1", "x2", "x3"].map((name) => ({ name, columns: [{ name: "email" }] })),
          },
          ...rest.map((t) => ({
            ...t,
            columns: t.columns.map(({ domain, ...c }) => (domain ? { ...c, ...money } : c)),
          })),
        ],
        views: [
          {
            name: "v",
            sql: ["SELECT 1 AS a, 2 AS b, 3 AS c"],
            columns: ["a", "b", "c"].map((name) => ({ name, type: "integer" })),
          },
        ],
        layout: { ...model.layout, v: { x: 80, y: 400 } },
      }),
    );
    /** 真ん中の行で断られ、その上の行、その行の順に削除する */
    const check = async (label: string, value: string, above: string, own: string, next: string) => {
      await reject(page, label, value);
      await button(page, above).click();
      await expect.poll(() => left(page)).toEqual([[label, value]]);
      await button(page, own).click();
      await expect(field(page, next)).toBeVisible();
      await expect.poll(() => left(page)).toEqual([]);
    };
    await select(workspace, "customers");
    await page.getByRole("tab", { name: "ユニーク制約・インデックス" }).click();
    await check("ユニーク制約 k2 の名前", "", "k1 を削除", "k2 を削除", "ユニーク制約 k3 の名前");
    await check("インデックス x2 の名前", "", "x1 を削除", "x2 を削除", "インデックス x3 の名前");
    await page.getByRole("navigation").getByRole("button", { name: "v", exact: true }).click();
    await check("b の物理名", "", "a の行を削除", "b の行を削除", "c の物理名");
    await button(page, "モデルの設定").click();
    await check("型ドメイン b の型", "", "型ドメイン a を削除", "型ドメイン b を削除", "型ドメイン c の型");
    // 型ドメインの名前を変えても、その項目に残る
    await reject(page, "型ドメイン c の型", "");
    await field(page, "型ドメイン c の名前").fill("d");
    await page.keyboard.press("Enter");
    await expect.poll(() => left(page)).toEqual([["型ドメイン d の型", ""]]);
  });
});

test("断られた文字が残っているときは、衝突の画面からも別名で保存せず、その欄に戻る", async ({
  workspace,
  page,
}) => {
  test.slow();
  await workspace.open(exampleText);
  await select(workspace, "orders");
  await field(page, "テーブルの論理名").fill("受注");
  await page.keyboard.press("Enter");
  await select(workspace, "customers");
  await reject(page, "email の物理名", "id");
  await writeFile(workspace.path, exampleText.replace("合計金額", "ほかの人の金額"));
  await bar(page).getByRole("button", { name: "違いを見る…" }).click({ timeout: 15_000 });
  await button(page, "こちらの内容を別名で保存する…").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(notice(page)).toContainText("保存していません。カラム「id」は、すでにあります");
  await expect(field(page, "email の物理名")).toBeFocused();
  await expect(field(page, "email の物理名")).toHaveValue("id");
});

test.describe("行が動いても、ほかの行に残っている文字を、勝手に確定しない", () => {
  const abc = serializeModel({
    ...parseModel(exampleText),
    tables: [{ name: "t", columns: ["a", "b", "c"].map((name) => ({ name, type: "text" })) }],
    relations: [],
    layout: { t: { x: 80, y: 80 } },
  });
  const names = (page: Page) =>
    page
      .locator("tr[data-column]")
      .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-column")).join());
  const name = (page: Page, column: string) => field(page, `${column} の物理名`);
  const rename = async (page: Page, from: string, to: string) => {
    await name(page, from).fill(to);
    await page.keyboard.press("Tab");
  };
  /** a に断られた c を残し、そのあとで c が使えるようになった所。カラムは a、b、d */
  const begin = async (workspace: Workspace) => {
    const { page } = workspace;
    await workspace.open(abc);
    await select(workspace, "t");
    await rename(page, "a", "c");
    await rename(page, "c", "d");
    await expect.poll(() => names(page)).toBe("a,b,d");
    await expect(name(page, "a")).toHaveValue("c");
  };
  /** 並びが変わっても、a は a のままで、文字は残る。自分で入って離れれば、確定する */
  const keeps = async (page: Page, order: string) => {
    await expect.poll(() => names(page)).toBe(order);
    await expect(name(page, "a")).toHaveValue("c");
    await expect(rejected(page)).toHaveCount(1);
    await field(page, "テーブルのコメント").focus();
    expect(await names(page)).toBe(order);
    await name(page, "a").focus();
    await page.keyboard.press("Tab");
    await expect.poll(() => names(page)).toBe(order.replace("a", "c"));
    await expect(rejected(page)).toHaveCount(0);
  };

  test("Alt+↑ で行を動かす", async ({ workspace, page }) => {
    await begin(workspace);
    await name(page, "b").focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect(name(page, "b")).toBeFocused();
    await keeps(page, "b,a,d");
  });

  test("Alt+↓ で行を動かす", async ({ workspace, page }) => {
    await begin(workspace);
    await button(page, "b の行を上へ").click();
    await name(page, "b").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(name(page, "b")).toBeFocused();
    await keeps(page, "a,b,d");
  });

  test("並べ替えを元に戻し、やり直しても、フォーカスは同じカラムに残る", async ({ workspace, page }) => {
    await begin(workspace);
    await button(page, "b の行を上へ").click();
    await expect.poll(() => names(page)).toBe("b,a,d");
    await name(page, "b").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => names(page)).toBe("a,b,d");
    await expect(name(page, "b")).toBeFocused();
    await expect(name(page, "a")).toHaveValue("c");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => names(page)).toBe("b,a,d");
    await expect(name(page, "b")).toBeFocused();
    await keeps(page, "b,a,d");
  });

  for (const leave of ["Enter", "Tab"]) {
    test(`元に戻したあとで、断られた文字の欄を押して ${leave} を押すと、確定する`, async ({
      workspace,
      page,
    }) => {
      await begin(workspace);
      await button(page, "b の行を上へ").click();
      await name(page, "b").focus();
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => names(page)).toBe("a,b,d");
      await expect(name(page, "b")).toBeFocused();
      await name(page, "a").click();
      await page.keyboard.press(leave);
      await expect.poll(() => names(page)).toBe("c,b,d");
      await expect(rejected(page)).toHaveCount(0);
    });
  }

  test("元に戻したあとで、別の窓に移って戻る", async ({ workspace, page }) => {
    await begin(workspace);
    await button(page, "b の行を上へ").click();
    await name(page, "b").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => names(page)).toBe("a,b,d");
    // 窓を離れて戻ると、フォーカスのある欄は変わらないまま、離れたことと入ったことが届く
    await name(page, "b").evaluate((e) => {
      if (document.activeElement !== e) throw new Error("フォーカスが b にない");
      for (const type of ["focusout", "focusin"]) e.dispatchEvent(new FocusEvent(type, { bubbles: true }));
    });
    await page.keyboard.press("Tab");
    await keeps(page, "a,b,d");
  });

  test("元に戻したあとで保存する", async ({ workspace, page }) => {
    await begin(workspace);
    await button(page, "b の行を上へ").click();
    await name(page, "b").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => names(page)).toBe("a,b,d");
    await save(page);
    await expect(notice(page)).toContainText("保存していません。");
    expect(await names(page)).toBe("a,b,d");
    expect(await workspace.read()).toBe(abc);
  });

  for (const close of ["Escape", "Enter"]) {
    test(`上に差し込んだ空の行を、${close} で閉じる`, async ({ workspace, page }) => {
      await begin(workspace);
      await button(page, "b の行を上へ").click();
      await button(page, "b の行の下に差し込む").click();
      await expect(field(page, "新しいカラムの物理名").first()).toBeFocused();
      await page.keyboard.press(close);
      await expect(name(page, "b")).toBeFocused();
      await keeps(page, "b,a,d");
    });
  }

  test("差し込んだ行に打ってから、下の行の欄を押す", async ({ workspace, page }) => {
    await begin(workspace);
    await button(page, "b の行を上へ").click();
    await button(page, "b の行の下に差し込む").click();
    await page.keyboard.type("memo");
    await name(page, "d").click();
    await expect.poll(() => names(page)).toBe("b,memo,a,d");
    await expect(name(page, "d")).toBeFocused();
    await page.keyboard.press("Tab");
    await keeps(page, "b,memo,a,d");
  });

  test("断られた文字の残る空の行を、別の位置へ移す", async ({ workspace, page }) => {
    await workspace.open(abc);
    await select(workspace, "t");
    await button(page, "a の行の下に差し込む").click();
    await page.keyboard.type("c");
    await page.keyboard.press("Tab");
    await expect(rejected(page)).toHaveCount(1);
    await rename(page, "c", "d");
    await expect.poll(() => names(page)).toBe("a,b,d");
    // 空の行が b の下へ移る
    await name(page, "b").focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(field(page, "新しいカラムの物理名").first()).toBeFocused();
    expect(await names(page)).toBe("a,b,d");
    await expect(field(page, "新しいカラムの物理名").first()).toHaveValue("c");
    // 自分で移った欄なので、そのまま確定できる
    await page.keyboard.press("Enter");
    await expect.poll(() => names(page)).toBe("a,b,c,d");
  });
});

test.describe("差し込んだ行に打ってから、ほかの行を押しても、押した行のものに効く", () => {
  const start = async (workspace: Workspace) => {
    const { page } = workspace;
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await button(page, "id の行の下に差し込む").click();
    await page.keyboard.type("memo");
  };
  const names = (page: Page) =>
    page
      .locator("tr[data-column]")
      .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-column")).join());

  test("削除のボタン", async ({ workspace, page }) => {
    await start(workspace);
    await button(page, "ordered_at の行を削除").click();
    await expect.poll(() => names(page)).toBe("id,memo,customer_id,total");
  });

  test("主キーのチェック", async ({ workspace, page }) => {
    await start(workspace);
    await field(page, "ordered_at の主キー").click();
    await expect.poll(() => names(page)).toBe("id,memo,customer_id,total,ordered_at");
    await expect(field(page, "ordered_at の主キー")).toBeChecked();
    await expect(field(page, "total の主キー")).not.toBeChecked();
  });

  test("文字の欄", async ({ workspace, page }) => {
    await start(workspace);
    await field(page, "customer_id の論理名").click();
    await page.keyboard.type("の番号");
    await page.keyboard.press("Tab");
    await expect(field(page, "customer_id の論理名")).toHaveValue(/の番号/);
    expect(await names(page)).toBe("id,memo,customer_id,total,ordered_at");
  });

  test("同じ行の中で移ったときは、続けて差し込める", async ({ workspace, page }) => {
    await start(workspace);
    await page.keyboard.press("Tab");
    await page.keyboard.type("メモ");
    await page.keyboard.press("Enter");
    await expect(field(page, "新しいカラムの物理名").first()).toBeFocused();
    await page.keyboard.type("note");
    await page.keyboard.press("Enter");
    await expect.poll(() => names(page)).toBe("id,memo,note,customer_id,total,ordered_at");
  });
});

test("型ドメインの断られた文字は、ほかの変更を元に戻して別の型ドメインになったら、そこに移らない", async ({
  workspace,
  page,
}) => {
  test.slow();
  const withDomain = (name: string) =>
    serializeModel({
      ...parseModel(exampleText),
      domains: [{ name, type: "text" }],
      tables: [{ name: "t", columns: [{ name: "id", type: "bigint" }] }],
      relations: [],
      layout: { t: { x: 80, y: 80 } },
    });
  await workspace.open(withDomain("da"));
  await expect(workspace.table("t")).toBeVisible();
  await writeFile(workspace.path, withDomain("db"));
  await expect(bar(page)).toContainText("図に反映しました。", { timeout: 15_000 });
  await button(page, "モデルの設定").click();
  await reject(page, "型ドメイン db の型", "");
  await field(page, "モデルの名前").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field(page, "型ドメイン da の型")).toHaveValue("text");
  await expect(rejected(page)).toHaveCount(0);
});

test("型ドメインの断られた文字は、名前の変更を、画面を開き直して元に戻しても残る", async ({
  workspace,
  page,
}) => {
  await workspace.open(exampleText);
  await button(page, "モデルの設定").click();
  await field(page, "型ドメイン 金額 の名前").fill("価格");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await button(page, "モデルの設定").click();
  await reject(page, "型ドメイン 価格 の型", "");
  await field(page, "モデルの名前").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field(page, "型ドメイン 金額 の型")).toHaveValue("");
  await expect(rejected(page)).toHaveCount(1);
});

test.describe("押せなくなった型の欄に、断られた文字を残さない", () => {
  const saved = async (page: Page) => {
    await expect(rejected(page)).toHaveCount(0);
    await save(page);
    await expect(notice(page)).toContainText("保存しました");
  };

  test("カラムと、空の行だったカラムで、同じ型の型ドメインを選ぶ", async ({ workspace, page }) => {
    await workspace.open(
      exampleText
        .replace('"domain": "金額"', '"type": "numeric(12,0)"')
        .replace('"type": "numeric(12,0)" }', '"type": "text" }'),
    );
    const domain = (column: string) => page.locator(`tr[data-column="${column}"] select`).first();
    await select(workspace, "orders");
    // 空の行のカラムは、型が text になる
    await reject(page, "新しいカラムの型", "a;b");
    await field(page, "新しいカラムの物理名").fill("memo");
    await page.keyboard.press("Tab");
    await expect(field(page, "memo の型")).toHaveValue("a;b");
    await domain("memo").selectOption("金額");
    await expect(field(page, "memo の型")).toHaveValue("text");
    await saved(page);
    await domain("memo").selectOption("");
    await expect(field(page, "memo の型")).toHaveValue("text");
    await reject(page, "memo の型", "");
    await domain("memo").selectOption("金額");
    await saved(page);
  });

  test("型ドメインを外したのを、元に戻す", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    const domain = page.locator('tr[data-column="total"] select').first();
    await domain.selectOption("");
    await reject(page, "total の型", "");
    await button(page, "元に戻す").click();
    await expect(field(page, "total の型")).toBeDisabled();
    await expect(field(page, "total の型")).toHaveValue("numeric(12,0)");
    await expect(rejected(page)).toHaveCount(0);
    await button(page, "やり直す").click();
    await saved(page);
  });
});

test("差し込んだ行があっても、Alt+↑ と Alt+↓ で、フォーカスは動かしたカラムに付いていく", async ({
  workspace,
  page,
}) => {
  await workspace.open(exampleText);
  await select(workspace, "orders");
  const names = () =>
    page
      .locator("tr[data-column]")
      .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-column")).join());
  const total = field(page, "total の論理名");
  // 途中にあるとき
  await button(page, "customer_id の行の下に差し込む").click();
  await total.focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(names).toBe("id,total,customer_id,ordered_at");
  await expect(total).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(names).toBe("id,customer_id,total,ordered_at");
  await expect(total).toBeFocused();
  // 先頭に来たとき
  await button(page, "id の行の下に差し込む").click();
  for (const column of ["id", "customer_id", "total", "ordered_at"])
    await button(page, `${column} の行を削除`).click();
  await field(page, "新しいカラムの物理名").last().fill("only");
  await page.keyboard.press("Tab");
  await expect.poll(names).toBe("only");
  const only = field(page, "only の論理名");
  await only.focus();
  for (const key of ["Alt+ArrowUp", "Alt+ArrowDown"]) {
    await page.keyboard.press(key);
    await expect(only).toBeFocused();
  }
  await page.keyboard.type("備考");
  await page.keyboard.press("Tab");
  await expect(only).toHaveValue("備考");
  expect(await names()).toBe("only");
});

for (const [title, press] of [
  ["上書きのボタン", (page: Page) => button(page, "こちらの内容で上書きする").click()],
  ["Ctrl+S", save],
] as const) {
  test(`断られた文字が残っているとき、衝突の画面で${title}を押すと、上書きせずに、画面を閉じてその欄に戻る`, async ({
    workspace,
    page,
  }) => {
    test.slow();
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await field(page, "テーブルの論理名").fill("受注");
    await page.keyboard.press("Enter");
    await reject(page, "id の物理名", "total");
    const theirs = exampleText.replace("メールアドレス", "ほかの人の変更");
    await writeFile(workspace.path, theirs);
    await bar(page).getByRole("button", { name: "違いを見る…" }).click({ timeout: 15_000 });
    await expect(button(page, "こちらの内容で上書きする")).toBeEnabled();
    await press(page);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(notice(page)).toContainText("保存していません。カラム「total」は、すでにあります");
    await expect(field(page, "id の物理名")).toBeFocused();
    await expect(field(page, "id の物理名")).toHaveValue("total");
    expect(await workspace.read()).toBe(theirs);
    // 直せば、上書きできる
    await page.keyboard.press("Escape");
    await expect(rejected(page)).toHaveCount(0);
    await bar(page).getByRole("button", { name: "違いを見る…" }).click();
    await button(page, "こちらの内容で上書きする").click();
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toContain("受注");
  });
}

test("こちらの編集を捨てて読み込み直したら、断られた文字はどの欄にも残らず、次の変更も反映する", async ({
  workspace,
  page,
}) => {
  test.slow();
  await workspace.open(exampleText);
  await select(workspace, "customers");
  await field(page, "テーブルの論理名").fill("取引先");
  await page.keyboard.press("Tab");
  await reject(page, "テーブルの物理名", "orders");
  await reject(page, "テーブルの論理名", "前後に空白 ");
  await reject(page, "新しいカラムの物理名", "id");
  await reject(page, "email の物理名", "id");
  await button(page, "id の行の下に差し込む").click();
  await page.keyboard.type("email");
  await page.keyboard.press("Tab");
  await expect(rejected(page)).toHaveCount(5);
  const theirs = exampleText.replace("メールアドレス", "連絡先");
  await writeFile(workspace.path, theirs);
  await bar(page).getByRole("button", { name: "違いを見る…" }).click({ timeout: 15_000 });
  await button(page, "こちらの編集を捨てて、読み込み直す").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(field(page, "email の論理名")).toHaveValue("連絡先");
  await expect(rejected(page)).toHaveCount(0);
  await expect(field(page, "テーブルの物理名")).toHaveValue("customers");
  await expect(field(page, "テーブルの論理名")).toHaveValue("顧客");
  await writeFile(workspace.path, theirs.replace("連絡先", "次の変更"));
  await expect(field(page, "email の論理名")).toHaveValue("次の変更", { timeout: 15_000 });
  await field(page, "テーブルのコメント").fill("説明");
  await save(page);
  await expect(status(page)).toHaveText("保存済み");
});

test("断られた文字が残っているときは、別の DB の下書きも保存せず、その欄に戻る", async ({
  workspace,
  page,
}) => {
  await workspace.open(exampleText);
  await select(workspace, "customers");
  await reject(page, "email の物理名", "id");
  await button(page, "モデルの設定").click();
  await button(page, "別の DB の下書きを作る…").click();
  await page.getByRole("button", { name: /の下書きを保存して開く…$/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(notice(page)).toContainText("保存していません。カラム「id」は、すでにあります");
  await expect(field(page, "email の物理名")).toBeFocused();
});

test("断られた理由は、保存したときに選んでいる言語で出る", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await select(workspace, "customers");
  await reject(page, "email の物理名", "id");
  await page.getByRole("combobox", { name: "Language / 言語" }).selectOption("en");
  const email = field(page, translator("en")("columns.of.physicalName", { column: "email" }));
  await expect(email).toHaveValue("id");
  const reason = (await rejected(page).getAttribute("data-rejected")) ?? "";
  expect(reason).not.toMatch(/[ぁ-ん]/);
  await save(page);
  await expect(notice(page)).toContainText(`Not saved. ${reason}`);
  await expect(email).toBeFocused();
});

test.describe("Ctrl+Z が、欄の文字とモデルのどちらに効くか", () => {
  const undo = (page: Page) => page.keyboard.press("ControlOrMeta+z");
  /** 注文の論理名を変える */
  async function edit(workspace: Workspace, page: Page): Promise<void> {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await field(page, "テーブルの論理名").fill("受注");
    await page.keyboard.press("Enter");
    await expect(workspace.table("orders")).toContainText("受注");
  }

  test("断られた文字の欄では、文字だけに効く", async ({ workspace, page }) => {
    await edit(workspace, page);
    const name = field(page, "total の物理名");
    await name.click();
    await name.press("End");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("id");
    await page.keyboard.press("Enter");
    await expect(rejected(page)).toHaveCount(1);
    await expect(name).toBeFocused();
    await undo(page);
    await expect(name).not.toHaveValue("id");
    await expect(workspace.table("orders")).toContainText("受注");
  });

  test("検索の欄では、文字があれば文字だけに、なければモデルに効く", async ({ workspace, page }) => {
    await edit(workspace, page);
    const find = field(page, "テーブルを探す");
    await find.click();
    await page.keyboard.insertText("ord");
    await undo(page);
    await expect(find).toHaveValue("");
    await expect(workspace.table("orders")).toContainText("受注");
    await undo(page);
    await expect(workspace.table("orders")).toContainText("注文");
    await expect(status(page)).toHaveText("保存済み");
  });

  test("読み取ったカラムの名前の欄では、文字だけに効く", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await button(page, "ビューを追加").click();
    await field(page, "SELECT 文").fill("SELECT 1 AS a");
    await page.keyboard.press("ControlOrMeta+Enter");
    await button(page, "SELECT 文から読み取る").click();
    const name = page.getByRole("dialog").getByRole("textbox").first();
    await name.click();
    await name.press("End");
    await page.keyboard.type("x");
    await expect(name).toHaveValue("ax");
    await undo(page);
    await expect(name).toHaveValue("a");
    await undo(page);
    await expect(name).toHaveValue("a");
    await button(page, "この内容にする").click();
    await expect(field(page, "a の物理名")).toHaveValue("a");
    await expect(field(page, "SELECT 文")).toHaveValue("SELECT 1 AS a");
  });

  test("DB を選ぶ画面では、選んだものが変わらない", async ({ workspace, page }) => {
    await workspace.open(undefined, {}, []);
    const mysql = page.getByRole("radio", { name: "MySQL" });
    await mysql.check();
    await undo(page);
    await expect(mysql).toBeChecked();
    await expect(mysql).toBeFocused();
    await button(page, "始める").click();
    await expect(page.locator(".toolbar .database")).toHaveText("MySQL");
  });
});

test("検索の欄に文字が残っていても、保存でき、ほかの変更も反映する", async ({ workspace, page }) => {
  test.slow();
  await workspace.open(exampleText);
  await select(workspace, "orders");
  const find = field(page, "テーブルを探す");
  await find.fill("ord");
  await savesAndReflects(workspace, page);
  await expect(find).toHaveValue("ord");
  await expect(find).toBeFocused();
});

test.describe("断られた文字の知らせは、その文字がなくなったら消える", () => {
  const told = (page: Page, name: string) =>
    expect(notice(page)).toContainText(`保存していません。カラム「${name}」は、すでにあります`);

  for (const [title, settle] of [
    ["Esc で取り消す", (page: Page) => page.keyboard.press("Escape")],
    ["打ち直す", (page: Page) => page.keyboard.type("mail")],
    ["編集欄を閉じる", (page: Page) => button(page, "編集欄を閉じる").click()],
  ] as const) {
    test(title, async ({ workspace, page }) => {
      await workspace.open(exampleText);
      await select(workspace, "customers");
      await reject(page, "email の物理名", "id");
      await save(page);
      await told(page, "id");
      // ほかの欄へ移っても、断られた文字があれば残る
      await field(page, "email の論理名").focus();
      await told(page, "id");
      await field(page, "email の物理名").focus();
      await settle(page);
      await expect(notice(page)).toHaveCount(0);
    });
  }

  test("ほかの欄の断られた文字だけを取り消しても、残る。知らせた欄の文字がなくなれば、ほかに残っていても消える", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await select(workspace, "customers");
    await reject(page, "id の物理名", "email");
    await reject(page, "email の物理名", "id");
    await save(page);
    await told(page, "email");
    await field(page, "email の物理名").focus();
    await page.keyboard.press("Escape");
    await expect(rejected(page)).toHaveCount(1);
    await told(page, "email");
    await reject(page, "email の物理名", "id");
    await field(page, "id の物理名").focus();
    await page.keyboard.press("Escape");
    await expect(rejected(page)).toHaveCount(1);
    await expect(notice(page)).toHaveCount(0);
  });
});

test.describe("断られる文字を打ったまま、下の行を押しても、押した所に効く", () => {
  const required = (page: Page) => page.getByRole("checkbox", { name: "ordered_at の必須" });
  const actions: [string, (page: Page) => Locator, (page: Page) => Promise<void>][] = [
    [
      "行の削除",
      (page) => button(page, "ordered_at の行を削除"),
      (page) => expect(field(page, "ordered_at の物理名")).toHaveCount(0),
    ],
    [
      "差し込む",
      (page) => button(page, "customer_id の行の下に差し込む"),
      async (page) => {
        await expect(field(page, "新しいカラムの物理名").first()).toBeFocused();
        await page.keyboard.type("added");
        await page.keyboard.press("Enter");
        await expect(field(page, "added の物理名")).toBeVisible();
      },
    ],
    ["必須", required, (page) => expect(required(page)).not.toBeChecked()],
  ];
  for (const [title, place, worked] of actions)
    for (const value of ["customer_id", ""]) {
      test(`${title}: ${value === "" ? "空の名前" : "重なる名前"}`, async ({ workspace, page }) => {
        await workspace.open(exampleText);
        await select(workspace, "orders");
        await field(page, "id の物理名").fill(value);
        await place(page).click();
        await worked(page);
        // 断られた理由は、押し終えたら出る
        await expect(rejected(page)).toHaveCount(1);
        await expect(page.locator(".field-problem")).toBeVisible();
      });
    }

  test("押している間は行がずれず、離すと理由が出る", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await field(page, "id の物理名").fill("customer_id");
    const box = await required(page).boundingBox();
    if (!box) throw new Error("見えていません");
    await page.mouse.move(box.x + 3, box.y + 3);
    await page.mouse.down();
    await expect(rejected(page)).toHaveCount(1);
    // 押したまま手がぶれても、離したことにはしない
    await page.mouse.move(box.x + 5, box.y + 4);
    await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
    expect(await required(page).boundingBox()).toEqual(box);
    await expect(page.locator(".field-problem")).toHaveCount(0);
    // 押したまま外へ動かして離しても、理由は出る
    await page.mouse.move(box.x + 3, box.y - 200);
    await page.mouse.up();
    await expect(page.locator(".field-problem")).toBeVisible();
    await expect(required(page)).toBeChecked();
  });

  test("離したことが届かなくても、ボタンを押していない動きで、理由が出る", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await select(workspace, "orders");
    await field(page, "id の物理名").fill("customer_id");
    await required(page).dispatchEvent("pointerdown", { bubbles: true, buttons: 1 });
    await field(page, "id の論理名").focus();
    await expect(rejected(page)).toHaveCount(1);
    await expect(page.locator(".field-problem")).toHaveCount(0);
    await page.mouse.move(300, 300);
    await expect(page.locator(".field-problem")).toBeVisible();
  });

  test.describe("タッチ画面", () => {
    test.use({ hasTouch: true });
    test("下の行の必須を押す", async ({ workspace, page }) => {
      await workspace.open(exampleText);
      await select(workspace, "orders");
      await field(page, "id の物理名").fill("customer_id");
      await required(page).tap();
      await expect(required(page)).not.toBeChecked();
      await expect(page.locator(".field-problem")).toBeVisible();
    });
  });
});
