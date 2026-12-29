// 開いているファイルが、ほかで変わったとき。人の入力と、保存していない編集を失わないことを中心に確かめる。
import { rename, rm, writeFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { deleteItem, renameTable } from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model, Table } from "../../src/core/model.ts";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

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
async function writeOutside(workspace: Workspace, page: Page, content: string): Promise<void> {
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
  await writeFile(workspace.path, exampleText);
  await expect(workspace.table("customers")).toContainText("メールアドレス");
  await expect(workspace.table("orders")).toBeFocused();
  expect(await viewport(page)).toBe(before[0]);

  // 知らせは、時間では消えない。閉じると消え、次の変更でまた出る
  await page.waitForTimeout(3000);
  await button(bar(page), "閉じる").click();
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
  await expect(page.locator(".canvas .react-flow")).toBeFocused();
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
  await expect(button(bar(page), "変わった所を見る")).toHaveCount(0);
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
    await openOrders(workspace, page);
    await field(page, "テーブルの論理名").fill("受注");
    await page.keyboard.press("Enter");
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let count = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/revision")) count++;
    });
    await page.route("**/api/models/*/model", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      // ファイルは書き終えたが、答えがまだ届いていない
      const response = await route.fetch();
      await waiting;
      await route.fulfill({ response });
    });
    await page.keyboard.press("Control+s");
    await expect.poll(() => workspace.read()).toContain("受注");
    await expect(status(page)).toHaveText("保存中…");
    count = 0;
    await page.waitForTimeout(2500);
    expect(count).toBeLessThanOrEqual(1);
    await expect(bar(page)).toHaveCount(0);
    answer();
    await expect(status(page)).toHaveText("保存済み");
    await asked(page, 2);
    await expect(bar(page)).toHaveCount(0);
    await button(page, "元に戻す").click();
    await expect(field(page, "テーブルの論理名")).toHaveValue("注文");
  });

  /** ほかの変更を読む答えを、返した関数を呼ぶまで届かないようにする */
  const holdReading = async (page: Page): Promise<() => void> => {
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let first = true;
    await page.route("**/api/models/*/model", async (route) => {
      if (route.request().method() !== "GET" || !first) return route.fallback();
      first = false;
      const response = await route.fetch();
      await waiting;
      await route.fulfill({ response });
    });
    return answer;
  };

  test("読んでいる間に始めた編集", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    const answer = await holdReading(page);
    const reading = page.waitForRequest((r) => r.url().endsWith("/model"), PATIENT);
    await writeFile(workspace.path, CHANGED);
    await reading;
    const name = field(page, "テーブルの論理名");
    await name.fill("こちらの編集");
    await page.keyboard.press("Enter");
    answer();
    await expect(bar(page)).toContainText("保存していない編集があるので");
    await expect(name).toHaveValue("こちらの編集");
    await expect(workspace.table("customers")).toContainText("メールアドレス");
  });

  test("読んでいる間にした保存", async ({ workspace, page }) => {
    await openOrders(workspace, page);
    const answer = await holdReading(page);
    const reading = page.waitForRequest((r) => r.url().endsWith("/model"), PATIENT);
    await writeFile(workspace.path, CHANGED);
    await reading;
    await field(page, "テーブルの論理名").fill("こちらの編集");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+s");
    await expect(conflict(page).getByRole("option")).toHaveCount(2);
    await button(page, "こちらの内容で上書きする").click();
    await expect(status(page)).toHaveText("保存済み");
    // 上書きする前の内容が、今になって届く
    answer();
    await asked(page, 2);
    await expect(field(page, "テーブルの論理名")).toHaveValue("こちらの編集");
    await expect(bar(page)).toHaveCount(0);
    expect(await workspace.read()).toContain("こちらの編集");
  });
});

test.describe("保存していない編集があるとき", () => {
  test("反映せずに知らせ、違いを見て選べる。元に戻せば反映する", async ({ workspace, page }) => {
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
    await page.keyboard.press("Control+s");
    await expect(conflict(page)).toBeVisible();
    await page.keyboard.press("Escape");

    await button(page, "元に戻す").click();
    await expect(workspace.table("orders")).toContainText("受注");
    await expect(status(page)).toHaveText("保存済み");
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
