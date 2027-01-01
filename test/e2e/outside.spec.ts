// 開いているファイルが、ほかで変わったとき。人の入力と、保存していない編集を失わないことを中心に確かめる。
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { deleteItem, renameTable } from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model, Table } from "../../src/core/model.ts";
import { API, exampleText, expect, holdLater, test, type Workspace } from "./fixture.ts";

const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const status = (page: Page) => page.getByTestId("status");
const bar = (page: Page) => page.getByRole("region", { name: "ファイルの変更" });
const conflict = (page: Page) => page.getByRole("dialog", { name: "ファイルが他で変更されています" });

// どのテストも、画面がたずねる間隔を何度か待つので、混んだ環境では時間がかかる
test.beforeEach(() => test.slow());

const shop = parseModel(exampleText);
const patch = (m: Model, name: string, fields: Partial<Table>): Model => ({
  ...m,
  tables: m.tables.map((t) => (t.name === name ? { ...t, ...fields } : t)),
});
const text = (change: (m: Model) => Model) => serializeModel(change(shop));
/** 注文の論理名と、顧客のメールアドレスの論理名を変えたもの */
const CHANGED = text((m) =>
  patch(patch(m, "orders", { logicalName: "受注" }), "customers", {
    columns: (m.tables[0]?.columns ?? []).map((c) =>
      c.name === "email" ? { ...c, logicalName: "連絡先" } : c,
    ),
  }),
);
const viewport = (page: Page) =>
  page.locator(".react-flow__viewport").evaluate((e) => getComputedStyle(e).transform);

/** 画面は、続けて遅いときには 5 秒まで間を空けてたずねる。それより長く待つ */
const PATIENT = { timeout: 15_000 };
/** 画面が、あと times 回、版をたずねて答えを受け取るまで待つ */
async function asked(page: Page, times: number): Promise<void> {
  for (let i = 0; i < times; i++) await page.waitForResponse(/\/revision$/, PATIENT);
}
/** 外から書き、画面がそれを読むまで待つ。読んだあとも、反映できるだけの間を空ける */
async function writeOutside(workspace: Workspace, page: Page, content: string | Uint8Array): Promise<void> {
  const read = page.waitForResponse(
    (r) => r.url().endsWith("/model") && r.request().method() === "GET",
    PATIENT,
  );
  await writeFile(workspace.path, content);
  await read;
  await asked(page, 2);
}
async function openOrders(workspace: Workspace, page: Page): Promise<void> {
  await workspace.open(exampleText);
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await expect(field(page, "テーブルの論理名")).toHaveValue("注文");
}

test("ほかの変更を反映しても、見えている範囲、選択、フォーカスは動かない", async ({ workspace, page }) => {
  await openOrders(workspace, page);
  await button(page, "Zoom In").click();
  const customer = field(page, "customer_id の論理名");
  await customer.focus();
  const before = [await viewport(page), await workspace.table("orders").boundingBox()];

  await writeFile(workspace.path, CHANGED);
  await expect(workspace.table("customers")).toContainText("連絡先");
  await expect(field(page, "テーブルの論理名")).toHaveValue("受注");
  await expect(status(page)).toHaveText("保存済み");
  expect([await viewport(page), await workspace.table("orders").boundingBox()]).toEqual(before);
  await expect(customer).toBeFocused();
  await expect(page.locator(".table-node.selected")).toHaveCount(1);
  await expect(bar(page)).toContainText("ファイルがほかで変更されたので、図に反映しました。");
  await expect(bar(page).getByRole("listitem")).toHaveText(["変更: 顧客、受注"]);

  // 図にフォーカスがあるときも同じ
  await workspace.table("orders").focus();
  await writeFile(workspace.path, CHANGED.replace("連絡先", "メール"));
  await expect(workspace.table("customers")).toContainText("メール");
  await expect(workspace.table("orders")).toBeFocused();
  expect(await viewport(page)).toBe(before[0]);

  // 知らせは、時間では消えない。確認すると消え、次の変更でまた出る
  await page.waitForTimeout(3000);
  await button(bar(page), "確認した").click();
  await expect(bar(page)).toHaveCount(0);
  await writeFile(workspace.path, CHANGED);
  await expect(bar(page)).toBeVisible();
});

test("行がずれても、使っている欄は同じカラムのまま。カラムが消えたら図に移る", async ({
  workspace,
  page,
}) => {
  await openOrders(workspace, page);
  // Tab で入った欄は、全体が選ばれている
  await field(page, "customer_id の物理名").focus();
  await page.keyboard.press("Tab");
  await expect(field(page, "customer_id の論理名")).toBeFocused();
  const columns = shop.tables[1]?.columns ?? [];
  const withColumns = (next: typeof columns) =>
    serializeModel({
      ...patch(shop, "orders", { columns: next, indexes: [] }),
      relations: next.some((c) => c.name === "customer_id") ? shop.relations : [],
    });
  await writeFile(workspace.path, withColumns([{ name: "shop_id", type: "bigint" }, ...columns]));
  await expect(field(page, "shop_id の論理名")).toBeVisible();
  await expect(field(page, "customer_id の論理名")).toBeFocused();
  await page.keyboard.type("購入者");
  await page.keyboard.press("Enter");
  await expect(field(page, "customer_id の論理名")).toHaveValue("購入者");
  await workspace.save();

  await field(page, "customer_id の論理名").focus();
  await writeFile(workspace.path, withColumns(columns.filter((c) => c.name !== "customer_id")));
  await expect(field(page, "customer_id の論理名")).toHaveCount(0);
  // 図へ移ると、続けて打った文字が、テーブルを足すなどの図のキーになる
  await expect(page.locator("tr[data-column]:focus")).toHaveCount(1);
});

test("選んでいたテーブルが消えても、次に選んだテーブルを編集できる", async ({ workspace, page }) => {
  await openOrders(workspace, page);
  await writeFile(
    workspace.path,
    text((m) => deleteItem(m, "orders")),
  );
  await expect(workspace.table("orders")).toHaveCount(0);
  await expect(page.locator(".editor")).toHaveCount(0);
  await expect(bar(page).getByRole("listitem")).toHaveText(["削除: 注文", "リレーション 1 本"]);
  await workspace.table("customers").click({ position: { x: 40, y: 10 } });
  await expect(field(page, "テーブルの論理名")).toHaveValue("顧客");
});

test("続けて何度も書かれたら、最後の内容になり、1 回で元に戻せる", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await expect(workspace.table("orders")).toBeVisible();
  for (const name of ["受注 1", "受注 2", "受注 3"]) {
    // 別名で書いてから置き換える保存のしかた
    await writeFile(`${workspace.path}.new`, exampleText.replace('"注文"', `"${name}"`));
    await rename(`${workspace.path}.new`, workspace.path);
    await expect(workspace.table("orders")).toContainText(name);
  }
  await button(bar(page), "元に戻す").click();
  await expect(workspace.table("orders")).toContainText("注文");
  await expect(workspace.table("orders")).not.toContainText("受注");
  await expect(status(page)).toHaveText("未保存の変更あり");
  await expect(page.getByText(/ファイルには、まだ残っています/)).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await expect(button(page, "元に戻す")).toBeDisabled();
  expect(await workspace.read()).toContain("受注 3");

  await button(page, "やり直す").click();
  await expect(workspace.table("orders")).toContainText("受注 3");
  await expect(status(page)).toHaveText("保存済み");
  await button(page, "元に戻す").click();
  await workspace.save();
  expect(await workspace.read()).toBe(exampleText);
  await asked(page, 2);
  await expect(bar(page)).toHaveCount(0);

  // 元に戻して保存したあとは、ファイルにはもう残っていない
  await button(page, "やり直す").click();
  await expect(workspace.table("orders")).toContainText("受注 3");
  await button(page, "元に戻す").click();
  await expect(page.getByText(/^元に戻しました: ほかで行われた変更$/)).toBeVisible();
});

/** 確認していない変更の一覧 */
const review = (page: Page) => page.getByRole("complementary", { name: "確認していない変更" });
const row = (page: Page, name: string | RegExp) => review(page).getByRole("option", { name });
const markOf = (workspace: Workspace, name: string) => workspace.table(name).locator(".differing");
const marked = (page: Page) => page.locator(".table-node.differs");
async function choose(page: Page, name: string | RegExp): Promise<void> {
  await row(page, name).locator(".check").click();
  await expect(row(page, name)).toBeChecked();
}
const fileOf = async (workspace: Workspace) => parseModel(await workspace.read());

test.describe("確認していない変更", () => {
  test("印と知らせは、時間、保存、別の編集、続けての反映では消えず、確認したで消える", async ({
    workspace,
    page,
  }) => {
    await openOrders(workspace, page);
    await expect(marked(page)).toHaveCount(0);
    await writeFile(workspace.path, CHANGED);
    // 色だけに頼らず、文字で示す
    await expect(markOf(workspace, "orders")).toHaveText("違い 1");
    await expect(markOf(workspace, "customers")).toHaveText("違い 1");
    const stays = async () => {
      await expect(markOf(workspace, "customers")).toHaveText("違い 1");
      await expect(bar(page)).toContainText("図に反映しました。");
      await expect(bar(page).getByRole("listitem")).toHaveText(["変更: 顧客、受注"]);
    };
    await page.waitForTimeout(3500);
    await stays();

    await field(page, "id の論理名").fill("番号");
    await page.keyboard.press("Enter");
    await expect(markOf(workspace, "orders")).toHaveText("違い 2");
    await stays();
    await workspace.save();
    await page.waitForTimeout(1000);
    await stays();

    // もとにする内容は、続けて反映しても変わらない
    const saved = await workspace.read();
    await writeFile(workspace.path, saved.replace('"合計金額"', '"金額の合計"'));
    await expect(workspace.table("orders")).toContainText("金額の合計");
    await expect(markOf(workspace, "orders")).toHaveText("違い 3");
    await stays();
    // 選び直しても、並べ替えても残る
    await workspace.table("customers").click({ position: { x: 40, y: 10 } });
    await workspace.drag("customers", 0, 40);
    await stays();
    await workspace.save();

    const before = await workspace.read();
    await button(bar(page), "確認した").click();
    await expect(marked(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toBe(before);
    // 確認する前の内容へ「元に戻す」で移っても、確認したことは変わらない
    await button(page, "元に戻す").click();
    await expect(status(page)).toHaveText("未保存の変更あり");
    await button(page, "元に戻す").click();
    await page.waitForTimeout(600);
    await expect(marked(page)).toHaveCount(0);
    await button(page, "やり直す").click();
    await button(page, "やり直す").click();
    await expect(status(page)).toHaveText("保存済み");
    // 次の変更では、確認した内容をもとにする
    await writeFile(workspace.path, before.replace('"連絡先"', '"メール"'));
    await expect(markOf(workspace, "customers")).toHaveText("違い 1");
    await expect(marked(page)).toHaveCount(1);
  });

  test("画面を読み直すと、印は消える", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    await writeFile(workspace.path, CHANGED);
    await expect(marked(page)).toHaveCount(2);
    await page.reload();
    await expect(workspace.table("orders")).toContainText("受注");
    await asked(page, 2);
    await expect(marked(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
  });

  test("元に戻すと印が消え、やり直すとまた付く。別の編集を続けても、古い知らせは出ない", async ({
    workspace,
    page,
  }) => {
    await openOrders(workspace, page);
    await writeFile(workspace.path, CHANGED);
    await expect(marked(page)).toHaveCount(2);
    const undo = button(page.getByRole("banner"), "元に戻す");
    await undo.click();
    await expect(marked(page)).toHaveCount(0);
    await button(page, "やり直す").click();
    await expect(marked(page)).toHaveCount(2);
    await expect(bar(page)).toContainText("変更: 顧客、受注");
    await undo.click();
    await field(page, "テーブルの論理名").fill("こちらの編集");
    await page.keyboard.press("Enter");
    await expect(status(page)).toHaveText("未保存の変更あり");
    await page.waitForTimeout(600);
    await expect(marked(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
  });

  test("一覧を閉じても、比べる画面を使っても、印に戻る", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    await button(page, "比べる").click();
    await page.getByRole("dialog").getByRole("button", { name: "比べる" }).click();
    const compared = page.getByRole("complementary", { name: "比べた結果" });
    await expect(compared).toContainText("変えたところはありません。");
    await writeFile(workspace.path, CHANGED);
    await button(bar(page), "変わった所を見る").click();
    // 同じことを、知らせと一覧の両方に出さない
    await expect(review(page).getByRole("option")).toHaveCount(2);
    await expect(bar(page)).toHaveCount(0);
    await expect(compared).toBeHidden();
    await expect(marked(page)).toHaveCount(2);
    await button(page, "確認していない変更の一覧を閉じる").click();
    await expect(compared).toBeVisible();
    await expect(bar(page)).toContainText("変更: 顧客、受注");
    await button(page, "比べた結果を閉じる").click();
    await expect(marked(page)).toHaveCount(2);

    await button(bar(page), "変わった所を見る").click();
    await button(review(page), "確認した").click();
    await expect(review(page)).toHaveCount(0);
    await expect(marked(page)).toHaveCount(0);
    await expect(page.locator(".canvas .react-flow")).toBeFocused();
    expect(await workspace.read()).toBe(CHANGED);
  });
});

test.describe("選んで戻す", () => {
  test("2 つのカラムの片方だけを戻す。あとの編集は残り、1 回で取り消せ、保存するまでファイルは変わらない", async ({
    workspace,
    page,
  }) => {
    await openOrders(workspace, page);
    const outside = exampleText.replace('"合計金額"', '"金額"').replace('"注文日時"', '"日時"');
    await writeFile(workspace.path, outside);
    await expect(workspace.table("orders")).not.toContainText("注文日時");
    await field(page, "id の論理名").fill("番号");
    await page.keyboard.press("Enter");

    await button(bar(page), "変わった所を見る").click();
    await expect(row(page, /orders\.id/)).toBeVisible();
    // 初めは何も選ばない
    await expect(review(page).getByRole("option", { checked: true })).toHaveCount(0);
    await expect(review(page)).toContainText("戻すものを選んでください。");
    await choose(page, /orders\.total/);
    await button(review(page), "選んだ 1 件を戻す").click();
    await expect(workspace.table("orders")).toContainText("合計金額");
    await expect(page.getByText("1 件を戻しました。保存すると、ファイルにも反映します")).toBeVisible();
    const node = workspace.table("orders");
    for (const text of ["番号", "日時"]) await expect(node).toContainText(text);
    await expect(node).not.toContainText("注文日時");
    await expect(row(page, /orders\.total/)).toHaveCount(0);
    await expect(row(page, /orders\.ordered_at/)).toBeVisible();
    await expect(status(page)).toHaveText("未保存の変更あり");
    expect(await workspace.read()).toBe(outside);

    // 取り消しも 1 回
    await button(page.getByRole("banner"), "元に戻す").click();
    await expect(node).not.toContainText("合計金額");
    await expect(node).toContainText("番号");
    await expect(row(page, /orders\.total/)).toBeVisible();
    await button(page, "やり直す").click();
    await expect(node).toContainText("合計金額");
    await workspace.save();
    const saved = (await fileOf(workspace)).tables[1]?.columns.map((c) => c.logicalName);
    expect(saved).toEqual(["番号", "顧客ID", "合計金額", "日時"]);
  });

  test("同じ行に自分の編集があっても、ほかで変わった項目だけを戻す", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    await writeFile(workspace.path, exampleText.replace('"注文"', '"受注"'));
    await expect(markOf(workspace, "orders")).toHaveText("違い 1");
    await field(page, "テーブルのコメント").fill("自分のコメント");
    await page.keyboard.press("Tab");
    await expect(status(page)).toHaveText("未保存の変更あり");

    await button(bar(page), "変わった所を見る").click();
    // 前の内容にも、自分の編集が入る。残るものが、戻す前に分かる
    await choose(page, /前 注文\\n自分のコメント、今 受注\\n自分のコメント/);
    await button(review(page), "選んだ 1 件を戻す").click();
    await expect(workspace.table("orders")).toContainText("注文");
    // 残っているのは自分の編集だけなので、印と知らせも消える
    await expect(review(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    await expect(marked(page)).toHaveCount(0);
    await workspace.save();
    expect(await fileOf(workspace)).toEqual(patch(shop, "orders", { comment: "自分のコメント" }));
  });

  test("ほかで主キーが変わったとき、主キーを戻すと、それを参照するリレーションも戻り、自分の編集は残る", async ({
    workspace,
    page,
  }) => {
    await openOrders(workspace, page);
    const outside = text((m) => ({
      ...patch(m, "customers", { primaryKey: { columns: ["email"] } }),
      relations: [],
    }));
    await writeFile(workspace.path, outside);
    await expect(bar(page)).toBeVisible();
    await field(page, "テーブルのコメント").fill("自分のコメント");
    await page.keyboard.press("Tab");
    await button(bar(page), "変わった所を見る").click();
    // リレーションの参照先に要る主キーだけが、一緒に選ばれる
    await choose(page, /リレーション/);
    await expect(review(page)).toContainText(/一緒に選びました: 「customers 主キー」/);
    await button(review(page), "選んだ 2 件を戻す").click();
    await workspace.save();
    expect(await fileOf(workspace)).toEqual(patch(shop, "orders", { comment: "自分のコメント" }));
  });

  test("消えたテーブルを、前の位置に戻す。違いがなくなれば、印も一覧も消える", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    await writeFile(
      workspace.path,
      text((m) => deleteItem(m, "orders")),
    );
    await expect(workspace.table("orders")).toHaveCount(0);
    await button(bar(page), "変わった所を見る").click();
    await expect(review(page)).toContainText("orders");
    // リレーションを選ぶと、つなぐ先のテーブルも一緒に選ぶ
    await choose(page, /orders_customer_id_fkey/);
    await button(review(page), "選んだ 2 件を戻す").click();
    await expect(workspace.table("orders")).toBeVisible();
    await expect(review(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    await expect(marked(page)).toHaveCount(0);
    await workspace.save();
    expect(await workspace.read()).toBe(exampleText);
    // すべて戻したあとの自分の編集を、確認していない変更として出さない
    await workspace.table("customers").click({ position: { x: 40, y: 10 } });
    await field(page, "テーブルの論理名").fill("お客様");
    await page.keyboard.press("Enter");
    await expect(status(page)).toHaveText("未保存の変更あり");
    await page.waitForTimeout(600);
    await expect(marked(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
  });

  test("ほかの変更をすべて戻すと、自分の編集が残っていても、印と知らせと一覧が消える", async ({
    workspace,
    page,
  }) => {
    await openOrders(workspace, page);
    await writeFile(workspace.path, exampleText.replace('"顧客"', '"お客様"'));
    await expect(markOf(workspace, "customers")).toHaveText("違い 1");
    await field(page, "テーブルの論理名").fill("受注");
    await page.keyboard.press("Enter");
    await expect(markOf(workspace, "orders")).toHaveText("違い 1");
    await button(bar(page), "変わった所を見る").click();
    await choose(page, /customers|お客様/);
    await button(review(page), "選んだ 1 件を戻す").click();
    await expect(workspace.table("customers")).toContainText("顧客");
    await expect(review(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    await expect(marked(page)).toHaveCount(0);
    await expect(workspace.table("orders")).toContainText("受注");
    // 取り消すと、ほかの変更が戻るので、また知らせる
    await button(page.getByRole("banner"), "元に戻す").click();
    await expect(bar(page).getByRole("listitem")).toHaveText(["変更: お客様"]);
    await expect(marked(page)).toHaveCount(2);
  });

  test("ほかで増えたテーブルを自分が改名しても、印と知らせは残り、今の名前で知らせる", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    const coupons = { name: "coupons", columns: [{ name: "id", type: "bigint" }] };
    await writeFile(
      workspace.path,
      text((m) => ({ ...m, tables: [...m.tables, coupons] })),
    );
    await expect(bar(page).getByRole("listitem")).toHaveText(["追加: coupons"]);
    await workspace.table("coupons").click({ position: { x: 40, y: 10 } });
    await field(page, "テーブルの物理名").fill("vouchers");
    await page.keyboard.press("Enter");
    await expect(markOf(workspace, "vouchers")).toHaveText("追加");
    await expect(bar(page).getByRole("listitem")).toHaveText(["追加: vouchers"]);
    await button(bar(page), "変わった所を見る").click();
    await choose(page, /vouchers/);
    await button(review(page), "選んだ 1 件を戻す").click();
    await button(page.getByRole("dialog", { name: "戻す前の確認" }), "戻す").click();
    await expect(workspace.table("vouchers")).toHaveCount(0);
    await expect(review(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
  });

  test("改名は決めつけず、選んで元の名前に戻せる", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    await writeFile(
      workspace.path,
      text((m) => renameTable(m, "orders", "purchases")),
    );
    await expect(workspace.table("purchases")).toBeVisible();
    await button(bar(page), "変わった所を見る").click();
    await expect(row(page, /改名かもしれない/)).toHaveCount(1);
    await expect(review(page)).toContainText("改名かどうかを決めるまで戻せません");
    await row(page, /改名かもしれない/).click();
    await button(review(page), "改名として扱う").click();
    await choose(page, /名前を orders から purchases に変えました/);
    await button(review(page), "選んだ 1 件を戻す").click();
    await expect(workspace.table("orders")).toBeVisible();
    await workspace.save();
    expect(await workspace.read()).toBe(exampleText);
  });

  test("改名として扱うと、あとで書いたコメントは残り、名前と一緒に、図の位置も戻る", async ({
    workspace,
    page,
  }) => {
    await openOrders(workspace, page);
    // 位置を書かずに、名前と論理名を変える
    const renamed = renameTable(patch(shop, "orders", { logicalName: "購入" }), "orders", "purchases");
    const { purchases: _, ...layout } = renamed.layout;
    await writeFile(workspace.path, serializeModel({ ...renamed, layout }));
    await workspace.table("purchases").click({ position: { x: 40, y: 10 } });
    await field(page, "テーブルのコメント").fill("自分のコメント");
    await page.keyboard.press("Tab");
    await expect(status(page)).toHaveText("未保存の変更あり");

    await button(bar(page), "変わった所を見る").click();
    await button(page, "編集欄を閉じる").click();
    await row(page, /改名かもしれない/).click();
    await button(review(page), "改名として扱う").click();
    // やめると、消えて増えたものに戻る。もう一度、改名として扱う
    await row(page, /名前を orders から purchases に変えました/).click();
    await button(review(page), "改名をやめる").click();
    await row(page, /改名かもしれない/).click();
    await button(review(page), "改名として扱う").click();
    // 前の内容にも、自分のコメントが入る
    await choose(page, /前 注文\\n自分のコメント、今 購入\\n自分のコメント/);
    await choose(page, /名前を orders から purchases に変えました/);
    await button(review(page), "選んだ 2 件を戻す").click();
    await expect(workspace.table("orders")).toContainText("注文");
    await expect(review(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);

    // 取り消してもやり直しても、知らせと内容が合う
    await button(page.getByRole("banner"), "元に戻す").click();
    await expect(workspace.table("purchases")).toContainText("購入");
    await expect(bar(page).getByRole("listitem")).toHaveText([
      "削除: 注文",
      "追加: 購入",
      "リレーション 2 本",
    ]);
    await button(page, "やり直す").click();
    await expect(workspace.table("orders")).toContainText("注文");
    await expect(bar(page)).toHaveCount(0);
    await workspace.save();
    expect(await fileOf(workspace)).toEqual(patch(shop, "orders", { comment: "自分のコメント" }));
  });

  test("ほかで消えて、別の位置に作り直されたテーブルも、位置の変化を知らせる", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    await writeFile(
      workspace.path,
      text((m) => deleteItem(m, "orders")),
    );
    await expect(workspace.table("orders")).toHaveCount(0);
    await writeFile(
      workspace.path,
      text((m) => ({ ...m, layout: { ...m.layout, orders: { x: 520, y: 300 } } })),
    );
    await expect(bar(page).getByRole("listitem")).toHaveText(["図の位置: 1 テーブル"]);
    await button(bar(page), "変わった所を見る").click();
    await button(review(page), "位置を戻す").click();
    await expect(bar(page)).toHaveCount(0);
    await workspace.save();
    expect(await workspace.read()).toBe(exampleText);
  });

  test("型ドメインを戻すと、使うカラムにも効く", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    await writeFile(workspace.path, exampleText.replace("numeric(12,0)", "numeric(20,2)"));
    await expect(bar(page).getByRole("listitem")).toHaveText(["型ドメイン"]);
    await button(bar(page), "変わった所を見る").click();
    await choose(page, /金額/);
    await button(review(page), "選んだ 1 件を戻す").click();
    await expect(review(page)).toHaveCount(0);
    await workspace.save();
    expect(await workspace.read()).toBe(exampleText);
  });

  test("図の位置は、まとめて戻す。あとで自分が動かしたものは、そのままにする", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    const moved = { ...shop, layout: { customers: { x: 80, y: 300 }, orders: { x: 520, y: 200 } } };
    await writeFile(workspace.path, serializeModel(moved));
    await expect(bar(page).getByRole("listitem")).toHaveText(["図の位置: 2 テーブル"]);
    await workspace.drag("customers", 0, 60);
    await expect(bar(page).getByRole("listitem")).toHaveText(["図の位置: 1 テーブル"]);
    await button(bar(page), "変わった所を見る").click();
    await expect(review(page)).toContainText("図の位置: 1 テーブル");
    await button(review(page), "位置を戻す").click();
    await expect(review(page)).toHaveCount(0);
    await workspace.save();
    const { layout } = await fileOf(workspace);
    expect(layout.orders).toEqual(shop.layout.orders);
    expect(layout.customers).not.toEqual(shop.layout.customers);
    expect(layout.customers).not.toEqual(moved.layout.customers);
  });

  test("選んだあとや確認の途中にほかで変わっても、見ていない内容は戻さない", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    const added = {
      ...shop,
      tables: [...shop.tables, { name: "coupons", columns: [{ name: "id", type: "bigint" }] }],
    };
    await writeFile(workspace.path, serializeModel(added));
    await expect(markOf(workspace, "coupons")).toHaveText("追加");
    await button(bar(page), "変わった所を見る").click();
    await choose(page, /coupons/);
    // 選んだものの内容が変わったら、選択から外す
    const again = { name: "coupons", columns: [{ name: "id", type: "text" }] };
    await writeFile(workspace.path, serializeModel({ ...added, tables: [...shop.tables, again] }));
    await expect(review(page)).toContainText("選んだあとで内容が変わった 1 件は、外しました。");
    await choose(page, /coupons/);
    await button(review(page), "選んだ 1 件を戻す").click();
    const confirm = page.getByRole("dialog", { name: "戻す前の確認" });
    await expect(confirm).toContainText("モデルから消えるもの");
    await writeOutside(workspace, page, CHANGED);
    await expect(workspace.table("orders")).not.toContainText("受注");
    await button(confirm, "戻す").click();
    await expect(workspace.table("coupons")).toHaveCount(0);
    // 戻した内容は、まだ保存していない。ほかの変更は混ぜずに知らせる
    await expect(bar(page)).toContainText("保存していない編集があるので");
    expect(await workspace.read()).toBe(CHANGED);
  });
});

test("変わった所を見るを押したときだけ、図が動く", async ({ workspace, page }) => {
  const far = { ...shop, layout: { ...shop.layout, orders: { x: 6000, y: 80 } } };
  await workspace.open(serializeModel(far));
  await expect(workspace.table("customers")).toBeVisible();
  const before = await viewport(page);
  await writeFile(workspace.path, serializeModel(patch(far, "orders", { logicalName: "受注" })));
  await expect(bar(page)).toContainText("変更: 受注");
  expect(await viewport(page)).toBe(before);
  await button(bar(page), "変わった所を見る").click();
  await expect(workspace.table("orders")).toBeInViewport();
  await expect(page.locator(".table-node.selected")).toHaveCount(1);
});

test.describe("入力や操作の途中では反映せず、終わってから反映する", () => {
  /** 途中の間は図が変わらないことを確かめる。知らせは出る */
  const held = async (workspace: Workspace, page: Page) => {
    await expect(workspace.table("customers")).toContainText("メールアドレス");
    await expect(bar(page)).toContainText("入力や操作が終わると、図に反映します。");
  };
  const reflected = async (workspace: Workspace, page: Page) => {
    await expect(workspace.table("customers")).toContainText("連絡先");
    await expect(bar(page)).toContainText("図に反映しました。");
    await expect(bar(page)).not.toContainText("入力や操作が終わると");
  };

  test("打ちかけの文字", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    const name = field(page, "テーブルの論理名");
    await name.fill("書きかけ");
    await writeOutside(workspace, page, CHANGED);
    await expect(name).toHaveValue("書きかけ");
    await expect(name).toBeFocused();
    await held(workspace, page);
    // 続けて打てる。取り消すと、ほかの変更が反映される
    await page.keyboard.type("の名前");
    await expect(name).toHaveValue("書きかけの名前");
    await page.keyboard.press("Escape");
    await reflected(workspace, page);
    await expect(name).toHaveValue("受注");
  });

  test("打ちかけの文字を確定したら、保存していない編集として残る", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    const name = field(page, "テーブルの論理名");
    await name.fill("書きかけ");
    await writeOutside(workspace, page, CHANGED);
    await page.keyboard.press("Enter");
    await expect(bar(page)).toContainText("保存していない編集があるので、図には反映していません。");
    await expect(name).toHaveValue("書きかけ");
    await expect(workspace.table("customers")).toContainText("メールアドレス");
    expect(await workspace.read()).toBe(CHANGED);
  });

  test("断られた値が残っている欄", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    const name = field(page, "テーブルの物理名");
    await name.fill("customers");
    await page.keyboard.press("Tab");
    await expect(page.locator("[data-rejected]")).toHaveCount(1);
    await writeOutside(workspace, page, CHANGED);
    await expect(name).toHaveValue("customers");
    await expect(page.locator("[data-rejected]")).toHaveCount(1);
    await held(workspace, page);
    await name.focus();
    await page.keyboard.press("Escape");
    await reflected(workspace, page);
  });

  test("日本語の変換中", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    const name = field(page, "テーブルの論理名");
    await name.focus();
    // 変換を始めただけで、まだ欄の値が変わっていないとき
    await name.evaluate((e) => e.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    await writeOutside(workspace, page, CHANGED);
    await expect(name).toHaveValue("注文");
    await held(workspace, page);
    await name.evaluate((e) => e.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
    await reflected(workspace, page);

    await name.fill("");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "ばんごう", selectionStart: 4, selectionEnd: 4 });
    await writeOutside(workspace, page, exampleText);
    await expect(name).toHaveValue("ばんごう");
    await cdp.send("Input.insertText", { text: "番号" });
    await page.keyboard.press("Enter");
    await expect(name).toHaveValue("番号");
    await expect(workspace.table("customers")).toContainText("連絡先");
  });

  test("開いているダイアログ", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await button(page, "モデルの設定").click();
    const dialog = page.getByRole("dialog");
    const typed = dialog.getByRole("textbox").last();
    await typed.fill("書きかけ");
    await writeOutside(workspace, page, CHANGED);
    await expect(typed).toHaveValue("書きかけ");
    await held(workspace, page);
    await typed.fill("");
    await writeOutside(workspace, page, CHANGED.replace("受注", "受注 2"));
    await expect(workspace.table("customers")).toContainText("メールアドレス");
    await page.keyboard.press("Escape");
    await reflected(workspace, page);
    await expect(workspace.table("orders")).toContainText("受注 2");
  });

  test("つかんでいるテーブル", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    const start = await workspace.table("orders").boundingBox();
    if (!start) throw new Error("orders が見えない");
    await page.mouse.move(start.x + 30, start.y + 12);
    await page.mouse.down();
    await page.mouse.move(start.x + 90, start.y + 92, { steps: 4 });
    const grabbed = await workspace.table("orders").boundingBox();
    expect(grabbed?.y).toBeGreaterThan(start.y + 40);
    // つかんでいるテーブルを、ほかで消す
    await writeOutside(
      workspace,
      page,
      text((m) => deleteItem(m, "orders")),
    );
    expect(await workspace.table("orders").boundingBox()).toEqual(grabbed);
    await expect(bar(page)).toContainText("入力や操作が終わると、図に反映します。");
    await writeOutside(workspace, page, CHANGED);
    await page.mouse.move(start.x + 130, start.y + 112, { steps: 4 });
    await page.mouse.up();
    const dropped = await workspace.table("orders").boundingBox();
    expect(dropped?.x).toBeGreaterThan((grabbed?.x ?? 0) + 20);
    // 動かした先は残り、ほかの変更も入る
    await reflected(workspace, page);
    await expect(workspace.table("orders")).toContainText("受注");
    expect(await workspace.table("orders").boundingBox()).toEqual(dropped);
    await expect(status(page)).toHaveText("未保存の変更あり");
  });

  test("引いている途中の線", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    const from = await workspace.table("customers").locator(".link-handle").boundingBox();
    const to = await workspace.table("orders").boundingBox();
    if (!from || !to) throw new Error("テーブルが見えない");
    await page.mouse.move(from.x + 5, from.y + 5);
    await page.mouse.down();
    await page.mouse.move(to.x - 30, to.y + 40, { steps: 6 });
    await expect(page.locator(".react-flow__connection")).toHaveCount(1);
    await writeOutside(workspace, page, CHANGED);
    await held(workspace, page);
    await page.mouse.move(to.x + 60, to.y + 20, { steps: 4 });
    await page.mouse.up();
    // 線をつないで開いたダイアログも、閉じるまで待つ
    await expect(page.getByRole("dialog")).toBeVisible();
    await asked(page, 3);
    await held(workspace, page);
    await page.keyboard.press("Escape");
    await reflected(workspace, page);
  });

  test("つかんでいるカラムの行", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    const grip = await page.locator('tr[data-column="id"] .grip').boundingBox();
    const target = await page.locator('tr[data-column="total"]').boundingBox();
    if (!grip || !target) throw new Error("行が見えない");
    await page.mouse.move(grip.x + 5, grip.y + 8);
    await page.mouse.down();
    await writeOutside(workspace, page, CHANGED);
    await held(workspace, page);
    await page.mouse.move(grip.x + 5, target.y + target.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect(page.locator(".editor tr[data-column]").nth(2)).toHaveAttribute("data-column", "id");
    await expect(bar(page)).toContainText("保存していない編集があるので");
  });

  test("保存している間は、自分の保存をほかの変更と取り違えない", async ({ workspace, page }) => {
    const saving = await holdLater(workspace, "PUT", API.model);
    await openOrders(workspace, page);
    await field(page, "テーブルの論理名").fill("受注");
    await page.keyboard.press("Enter");
    let count = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/revision")) count++;
    });
    saving.start("answer");
    await page.keyboard.press("ControlOrMeta+s");
    await saving.caught();
    await expect.poll(() => workspace.read()).toContain("受注");
    await expect(status(page)).toHaveText("保存中…");
    count = 0;
    await page.waitForTimeout(2500);
    expect(count).toBeLessThanOrEqual(1);
    await expect(bar(page)).toHaveCount(0);
    await saving.release();
    await expect(status(page)).toHaveText("保存済み");
    await asked(page, 2);
    await expect(bar(page)).toHaveCount(0);
    await button(page, "元に戻す").click();
    await expect(field(page, "テーブルの論理名")).toHaveValue("注文");
  });

  test("読んでいる間に始めた編集", async ({ workspace, page }) => {
    const reading = await holdLater(workspace, "GET", API.model);
    await openOrders(workspace, page);
    reading.start("answer");
    await writeFile(workspace.path, CHANGED);
    await reading.caught(PATIENT);
    const name = field(page, "テーブルの論理名");
    await name.fill("こちらの編集");
    await page.keyboard.press("Enter");
    await reading.release();
    await expect(bar(page)).toContainText("保存していない編集があるので");
    await expect(name).toHaveValue("こちらの編集");
    await expect(workspace.table("customers")).toContainText("メールアドレス");
  });

  test("読んでいる間にした保存", async ({ workspace, page }) => {
    const reading = await holdLater(workspace, "GET", API.model);
    await openOrders(workspace, page);
    reading.start("answer");
    await writeFile(workspace.path, CHANGED);
    await reading.caught(PATIENT);
    await field(page, "テーブルの論理名").fill("こちらの編集");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page).getByRole("option")).toHaveCount(2);
    await button(page, "こちらの内容で上書きする").click();
    await expect(status(page)).toHaveText("保存済み");
    // 上書きする前の内容が、今になって届く
    await reading.release();
    await asked(page, 2);
    await expect(field(page, "テーブルの論理名")).toHaveValue("こちらの編集");
    await expect(bar(page)).toHaveCount(0);
    expect(await workspace.read()).toContain("こちらの編集");
  });
});

test.describe("保存していない編集があるとき", () => {
  test("反映せずに知らせ、違いを見て選べる。元に戻しても、やり直せる間は反映しない", async ({
    workspace,
    page,
  }) => {
    await openOrders(workspace, page);
    await field(page, "テーブルの論理名").fill("こちらの編集");
    await page.keyboard.press("Enter");
    await writeOutside(workspace, page, CHANGED);
    await expect(workspace.table("orders")).toContainText("こちらの編集");
    await expect(workspace.table("customers")).toContainText("メールアドレス");
    await expect(status(page)).toHaveText("未保存の変更あり");
    expect(await workspace.read()).toBe(CHANGED);

    await button(bar(page), "違いを見る…").click();
    await expect(conflict(page).getByRole("option")).toHaveCount(2);
    await page.keyboard.press("Escape");
    // 見ただけでは、何も変わらず、知らせも残る
    await expect(bar(page)).toContainText("保存していない編集があるので");
    await expect(workspace.table("orders")).toContainText("こちらの編集");
    await page.keyboard.press("ControlOrMeta+s");
    await expect(conflict(page)).toBeVisible();
    await page.keyboard.press("Escape");

    await button(page, "元に戻す").click();
    await expect(bar(page)).toContainText("反映すると「やり直す」が使えなくなる");
    await expect(status(page)).toHaveText("保存済み");
    await asked(page, 2);
    await expect(workspace.table("orders")).toContainText("注文");
    await expect(workspace.table("customers")).toContainText("メールアドレス");
    await button(page, "やり直す").click();
    await expect(workspace.table("orders")).toContainText("こちらの編集");
    await expect(bar(page)).toContainText("保存していない編集があるので");

    // 戻して反映を選べば、ほかの変更が入り、そこからは、選ばなくても反映する
    await button(page, "元に戻す").click();
    await button(bar(page), "図に反映する").click();
    await expect(workspace.table("orders")).toContainText("受注");
    await expect(workspace.table("customers")).toContainText("連絡先");
    await expect(button(page, "やり直す")).toBeDisabled();
    await expect(status(page)).toHaveText("保存済み");
    await writeFile(workspace.path, CHANGED.replace("連絡先", "次の変更"));
    await expect(workspace.table("customers")).toContainText("次の変更", PATIENT);
  });

  test("読み込み直すか上書きすると、知らせは消える", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    const edit = async () => {
      await field(page, "テーブルの論理名").fill("こちらの編集");
      await page.keyboard.press("Enter");
    };
    // 前に反映した変更の知らせと並んでも、どちらのことかが分かる
    await writeFile(workspace.path, exampleText.replace('"メールアドレス"', '"メール"'));
    await expect(bar(page)).toContainText("図に反映しました。");
    await edit();
    await writeOutside(workspace, page, CHANGED);
    await expect(bar(page)).toContainText("その前の変更は、図に反映してあります。");
    await expect(bar(page)).not.toContainText("図に反映しました。");
    await button(bar(page), "違いを見る…").click();
    await button(page, "こちらの編集を捨てて、読み込み直す").click();
    await expect(workspace.table("customers")).toContainText("連絡先");
    await expect(bar(page)).toHaveCount(0);

    await edit();
    await writeOutside(workspace, page, exampleText);
    await button(bar(page), "違いを見る…").click();
    await button(page, "こちらの内容で上書きする").click();
    await expect(status(page)).toHaveText("保存済み");
    await expect(bar(page)).toHaveCount(0);
    expect(await workspace.read()).toContain("こちらの編集");
  });

  test("図の配置だけなら、動かした位置を残して反映する", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await workspace.drag("orders", 80, 60);
    const moved = await workspace.table("orders").boundingBox();
    await writeFile(workspace.path, CHANGED);
    await expect(workspace.table("orders")).toContainText("受注");
    expect(await workspace.table("orders").boundingBox()).toEqual(moved);
    await expect(status(page)).toHaveText("未保存の変更あり");
    await workspace.save();
    const [mine, theirs] = [await workspace.read(), CHANGED].map((t) => t.split("\n"));
    expect(mine?.filter((l, i) => l !== theirs?.[i])).toEqual([
      expect.stringMatching(/^ {4}"orders": \{ "x": \d+, "y": \d+ \}$/),
    ]);
  });
});

test.describe("反映できないファイル", () => {
  test("書きかけでは何も変えず、続くときだけ理由を知らせ、直れば反映する", async ({ workspace, page }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    for (const part of [0, 0.3, 0.9]) {
      await writeFile(workspace.path, CHANGED.slice(0, CHANGED.length * part));
      await asked(page, 1);
      await writeFile(workspace.path, exampleText);
      await asked(page, 2);
      await expect(bar(page)).toHaveCount(0);
    }
    await writeFile(workspace.path, exampleText.replace('"table": "customers"', '"table": "customer"'));
    await expect(bar(page)).toContainText(
      "図は前のままです: ファイルの内容に誤りがあります(リレーション orders_customer_id_fkey: テーブル「customer」がありません)",
    );
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
    await expect(status(page)).toHaveText("保存済み");
    await writeFile(workspace.path, CHANGED);
    await expect(workspace.table("orders")).toContainText("受注");
    await expect(bar(page)).not.toContainText("図は前のままです");
  });

  /** 読むと、内容の一部が黙って消えるもの */
  const LOSSY = [
    {
      title: "同じ項目の重複",
      content: Buffer.from(CHANGED.replace('"name": "orders"', '"name": "orders", "name": "orders"')),
      reason: /同じ項目が 2 回以上.*tables\[1\]\(orders\)\.name: \d+ 行目の \d+ 文字目に/,
    },
    {
      title: "UTF-8 ではない文字",
      content: Buffer.from(CHANGED.replace('"受注"', '"\u0001"')).map((b) => (b === 1 ? 0xff : b)),
      reason: /UTF-8 ではない文字があるので、読めません\(\d+ 行目の \d+ 文字目\)/,
    },
  ];
  for (const { title, content, reason } of LOSSY) {
    const expectKept = async (workspace: Workspace) =>
      expect((await readFile(workspace.path)).equals(content)).toBe(true);

    test(`${title}: 反映も上書きもせず、直れば反映する`, async ({ workspace, page }) => {
      await openOrders(workspace, page);
      await writeOutside(workspace, page, content);
      await expect(bar(page)).toContainText("図は前のままです");
      await expect(bar(page)).toContainText(reason);
      await expect(workspace.table("orders")).toContainText("注文");
      await expect(status(page)).toHaveText("保存済み");

      await page.keyboard.press("ControlOrMeta+s");
      await expect(conflict(page).getByRole("alert")).toContainText(reason);
      await button(page, "こちらの内容で上書きする").click();
      await expect(page.getByText(/^保存できませんでした: /)).toBeVisible();
      await expectKept(workspace);
      await page.keyboard.press("Escape");

      await writeFile(workspace.path, CHANGED);
      await expect(workspace.table("orders")).toContainText("受注", PATIENT);
      await expect(bar(page)).not.toContainText("図は前のままです");
    });

    test(`${title}: 保存していない編集は、保存、読み込み直し、上書きのどれでも残る`, async ({
      workspace,
      page,
    }) => {
      await openOrders(workspace, page);
      await field(page, "テーブルの論理名").fill("こちらの編集");
      await page.keyboard.press("Enter");
      await writeOutside(workspace, page, content);
      await expect(bar(page)).toContainText(reason);
      const expectEdits = async () => {
        await expect(workspace.table("orders")).toContainText("こちらの編集");
        await expect(status(page)).toHaveText("未保存の変更あり");
        await expectKept(workspace);
      };
      await expectEdits();

      await page.keyboard.press("ControlOrMeta+s");
      await expect(conflict(page).getByRole("alert")).toContainText(reason);
      await button(page, "こちらの編集を捨てて、読み込み直す").click();
      await expect(page.getByText(/^ファイルを開けませんでした。/)).toContainText(
        "編集は、このタブに残っています",
      );
      await expectEdits();
      await button(page, "こちらの内容で上書きする").click();
      await expect(page.getByText(/^保存できませんでした: /)).toContainText("編集は、このタブに残っています");
      await expectEdits();

      // 違いを見ている間に読めなくなっても、同じに残る
      await page.keyboard.press("Escape");
      await button(page.getByText(/^保存できませんでした: /), "閉じる").click();
      await writeFile(workspace.path, CHANGED);
      await expect(bar(page)).toContainText("保存していない編集があるので", PATIENT);
      await button(bar(page), "違いを見る…").click();
      await expect(conflict(page).getByRole("option")).toHaveCount(2);
      await writeFile(workspace.path, content);
      await button(page, "こちらの編集を捨てて、読み込み直す").click();
      await expect(conflict(page).getByRole("alert")).toContainText(reason);
      await expectEdits();

      await writeFile(workspace.path, CHANGED);
      await button(page, "こちらの編集を捨てて、読み込み直す").click();
      await expect(workspace.table("orders")).toContainText("受注");
      await expect(status(page)).toHaveText("保存済み");
    });
  }

  test("ファイルがなくなったら、図を残して知らせる。すぐに作り直したときは知らせない", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    await rm(workspace.path);
    await asked(page, 1);
    await writeFile(workspace.path, CHANGED);
    await expect(workspace.table("orders")).toContainText("受注");
    await expect(bar(page)).not.toContainText("なくなりました");

    await rm(workspace.path);
    await expect(bar(page)).toContainText("ファイルがなくなりました。この画面の内容は残っています。");
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
    await button(bar(page), "残し方を選ぶ…").click();
    await expect(conflict(page)).toContainText("ファイルがなくなっています");
    await button(page, "こちらの内容で上書きする").click();
    await expect(conflict(page)).toHaveCount(0);
    expect(await workspace.read()).toBe(CHANGED);
    await expect(bar(page)).not.toContainText("なくなりました");
  });

  test("DB の種類が変わったら、自動では反映せず、選んで開き直す", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    const other = text((m) => renameTable(m, "orders", "purchases"))
      .replace('"formatVersion": 1', '"formatVersion": 2')
      .replace('"postgresql"', '"mysql"')
      .replace(/^ {2}"schema".*\n/m, "")
      .replaceAll("timestamptz", "datetime")
      .replace(', "default": "now()"', "")
      .replace(', "identity": "always"', "")
      .replace(', "identity": "always"', "");
    await writeOutside(workspace, page, other);
    await expect(bar(page)).toContainText("ファイルの DB の種類が変わりました。");
    await expect(workspace.table("orders")).toBeVisible();
    await button(bar(page), "開き直す").click();
    await expect(workspace.table("purchases")).toBeVisible();
    await expect(page.locator(".toolbar .database")).toHaveText("MySQL");
    await expect(bar(page)).toHaveCount(0);
  });
});

test("まだないファイルを開いて待っていると、できたときに開く", async ({ workspace, page }) => {
  // DB の種類を選ぶ画面が出ていても、選ぶ前にできたファイルを開く
  await workspace.open(undefined, {}, []);
  await expect(page.getByRole("dialog")).toBeVisible();
  await writeFile(workspace.path, exampleText);
  await expect(workspace.table("orders")).toBeInViewport();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(status(page)).toHaveText("保存済み");
  await expect(button(page, "元に戻す")).toBeDisabled();
});

test("新しいモデルを編集していたら、ほかで作られたファイルに置き換えない", async ({ workspace, page }) => {
  await workspace.open(undefined);
  await button(page, "テーブルを追加").click();
  await field(page, "テーブルの物理名").fill("mine");
  await page.keyboard.press("Enter");
  await writeOutside(workspace, page, exampleText);
  await expect(bar(page)).toContainText("保存していない編集があるので");
  await expect(workspace.table("mine")).toBeVisible();
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
});

test("サーバーを起動し直したら、保存するまで何も送らず、保存したあとはまた反映する", async ({
  workspace,
  page,
  context,
}) => {
  await openOrders(workspace, page);
  await asked(page, 1);
  const url = await workspace.restart();
  // 前の token は断られる
  await page.waitForResponse((r) => r.url().endsWith("/revision") && r.status() === 403, PATIENT);
  const sent: string[] = [];
  page.on("request", (r) => sent.push(r.url()));
  const fresh = await context.newPage();
  await fresh.goto(url);
  await expect(fresh.locator('.react-flow__node[data-id="orders"]')).toBeVisible();
  await page.waitForTimeout(3000);
  expect(sent).toEqual([]);
  await expect(bar(page)).toHaveCount(0);

  await page.bringToFront();
  await field(page, "テーブルの論理名").fill("受注");
  await page.keyboard.press("Enter");
  await workspace.save();
  await writeFile(workspace.path, CHANGED.replace("受注", "受注 2"));
  await expect(workspace.table("orders")).toContainText("受注 2");
});

test("隠れている間はたずねず、見えたときにすぐ反映する", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await asked(page, 1);
  const turn = (state: "hidden" | "visible") =>
    page.evaluate((s) => {
      Object.defineProperty(document, "visibilityState", { value: s, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  await turn("hidden");
  await page.waitForTimeout(500);
  let count = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/revision")) count++;
  });
  await writeFile(workspace.path, CHANGED);
  await page.waitForTimeout(2500);
  expect(count).toBe(0);
  await turn("visible");
  await expect(workspace.table("orders")).toContainText("受注");
});

test("同じモデルの別のタブで保存すると、こちらにも反映する", async ({ workspace, page, context }) => {
  await openOrders(workspace, page);
  const other = await context.newPage();
  await other.goto(page.url());
  const there = other.locator('.react-flow__node[data-id="orders"]');
  await expect(there).toBeVisible();
  await field(page, "テーブルの論理名").fill("受注");
  await page.keyboard.press("Enter");
  await workspace.save();
  await other.bringToFront();
  await expect(there).toContainText("受注");
  await expect(status(other)).toHaveText("保存済み");
  await asked(page, 1);
  await expect(bar(page)).toHaveCount(0);
});

test("英語の画面では、英語で知らせる", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await page.getByLabel("言語").selectOption("en");
  const region = page.getByRole("region", { name: "File changes" });
  await writeFile(
    workspace.path,
    text((m) => deleteItem(m, "orders")),
  );
  await expect(region).toContainText(
    "The file was changed elsewhere, and the diagram now shows the changes.",
  );
  await expect(region.getByRole("listitem").first()).toHaveText("Deleted: 注文");
  await region.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(/They're still in the file/)).toBeVisible();
});

test.describe("配置の書かれていないテーブル", () => {
  /** 図の座標での位置。見えている範囲によらない */
  const spot = (workspace: Workspace, name: string) =>
    workspace.table(name).evaluate((e) => (e.closest(".react-flow__node") as HTMLElement).style.transform);
  const LINE = {
    name: "order_items",
    columns: [
      { name: "id", type: "bigint" },
      { name: "order_id", type: "bigint" },
    ],
  };
  /** 注文を参照するテーブル、つながりのないテーブル、ビューを、配置を書かずに足したもの */
  const added = (m: Model): Model => ({
    ...m,
    tables: [...m.tables, LINE, { name: "settings", columns: [{ name: "id", type: "bigint" }] }],
    views: [{ name: "order_list", sql: ["SELECT id FROM orders"], columns: [{ name: "id" }] }],
    relations: [
      ...m.relations,
      {
        name: "order_items_order_id_fkey",
        parent: { table: "orders", columns: ["id"] },
        child: { table: "order_items", columns: ["order_id"] },
        childCardinality: "0..n",
      },
    ],
  });
  const NEW = ["order_items", "settings", "order_list"];
  const spots = (workspace: Workspace, names: readonly string[]) =>
    Promise.all(names.map((name) => spot(workspace, name)));

  test("反映したときも、開き直したときも同じ場所に置く。開いただけでは、未保存にもファイルの変更にもならない", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    const old = await spots(workspace, ["customers", "orders"]);
    await writeFile(workspace.path, text(added));
    await expect(bar(page)).toContainText("追加: order_items、settings、order_list");
    const placed = await spots(workspace, NEW);
    expect(new Set(placed).size).toBe(3);
    await expect(status(page)).toHaveText("保存済み");

    // あとで足したものがあっても、先に足したものは動かない
    const more = (m: Model): Model => ({
      ...added(m),
      tables: [...added(m).tables, { name: "tags", columns: [{ name: "id", type: "bigint" }] }],
    });
    await writeFile(workspace.path, text(more));
    await expect(bar(page)).toContainText("tags");
    // 見えていないテーブルは描かれない
    await button(page, "全体を表示").click();
    await expect(workspace.table("tags")).toBeVisible();
    expect(await spots(workspace, NEW)).toEqual(placed);
    const last = await spot(workspace, "tags");

    await page.reload();
    await expect(workspace.table("tags")).toBeVisible();
    expect(await spots(workspace, [...NEW, "tags"])).toEqual([...placed, last]);
    expect(await spots(workspace, ["customers", "orders"])).toEqual(old);
    await asked(page, 2);
    await expect(status(page)).toHaveText("保存済み");
    expect(await workspace.read()).toBe(text(more));
  });

  test("消えたテーブルを戻すとき、前の位置が新しいテーブルでふさがっていれば、重ねずに近くへ置く", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    const columns = ["id", "customer_id"].map((name) => ({ name, type: "bigint" }));
    const swapped = (m: Model): Model => ({
      ...deleteItem(m, "orders"),
      tables: [...deleteItem(m, "orders").tables, { name: "purchases", columns }],
      relations: [
        {
          name: "purchases_customer_id_fkey",
          parent: { table: "customers", columns: ["id"] },
          child: { table: "purchases", columns: ["customer_id"] },
          childCardinality: "0..n",
        },
      ],
    });
    await writeFile(workspace.path, text(swapped));
    await expect(workspace.table("purchases")).toBeVisible();
    await expect(workspace.table("orders")).toHaveCount(0);
    const others = await spots(workspace, ["customers", "purchases"]);

    await button(bar(page), "変わった所を見る").click();
    await choose(page, /orders_customer_id_fkey/);
    await button(review(page), "選んだ 2 件を戻す").click();
    await button(page, "全体を表示").click();
    await expect(workspace.table("orders")).toBeVisible();
    expect(await spots(workspace, ["customers", "purchases"])).toEqual(others);
    const boxes = await Promise.all(["orders", "purchases"].map((n) => workspace.table(n).boundingBox()));
    const [a, b] = boxes as { x: number; y: number; width: number; height: number }[];
    const apart = (p: typeof a, q: typeof a) => p && q && (p.x + p.width <= q.x || p.y + p.height <= q.y);
    expect(apart(a, b) || apart(b, a), JSON.stringify(boxes)).toBe(true);

    // 取り消しは 1 回
    await button(page.getByRole("banner"), "元に戻す").click();
    await expect(workspace.table("orders")).toHaveCount(0);
    expect(await spots(workspace, ["customers", "purchases"])).toEqual(others);
    expect(await workspace.read()).toBe(text(swapped));
  });

  test("外で足す、反映、選んで戻す、確認する、保存、開き直すまでの一連の流れ", async ({
    workspace,
    page,
  }) => {
    await workspace.open(exampleText);
    await expect(workspace.table("orders")).toBeVisible();
    const written = text((m) => patch(added(m), "customers", { logicalName: "お客様" }));
    await writeFile(workspace.path, written);
    await expect(bar(page)).toContainText("追加: order_items、settings、order_list");
    await expect(bar(page)).toContainText("変更: お客様");
    await expect(markOf(workspace, "order_items")).toHaveText("追加");
    const placed = await spots(workspace, NEW);

    await button(bar(page), "変わった所を見る").click();
    await choose(page, /お客様/);
    await button(review(page), "選んだ 1 件を戻す").click();
    await expect(workspace.table("customers")).toContainText("顧客");
    await expect(markOf(workspace, "customers")).toHaveCount(0);
    await expect(markOf(workspace, "order_items")).toHaveText("追加");
    await expect(status(page)).toHaveText("未保存の変更あり");
    await button(review(page), "確認した").click();
    await expect(marked(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    expect(await spots(workspace, NEW)).toEqual(placed);
    // ここまでは、ファイルを変えていない
    expect(await workspace.read()).toBe(written);

    await workspace.save();
    const saved = await fileOf(workspace);
    expect(Object.keys(saved.layout).sort()).toEqual(["customers", "orders", ...NEW].sort());
    expect(saved.layout).toMatchObject(shop.layout);
    expect(serializeModel({ ...saved, layout: shop.layout })).toBe(text(added));

    await page.reload();
    await expect(workspace.table("order_items")).toBeVisible();
    expect(await spots(workspace, NEW)).toEqual(placed);
    await asked(page, 2);
    await expect(status(page)).toHaveText("保存済み");
    await expect(marked(page)).toHaveCount(0);
  });
});
