// 取り消しと、入力の誤り。見えているものが、保存されるものと一致することを確かめる。
import type { Page } from "@playwright/test";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const notice = (page: Page) => page.locator(".notice");

interface Shown {
  name: string;
  logicalName: string;
  notNull: boolean;
  default: string;
  domain: string;
}

/** 編集欄に見えているカラム */
const shown = (page: Page) =>
  page.locator("tr[data-column]").evaluateAll((rows) =>
    rows.map((row): Shown => {
      const get = (label: string) => {
        const e = [...row.querySelectorAll("input, select")].find((x) =>
          x.getAttribute("aria-label")?.endsWith(` の${label}`),
        );
        return e as HTMLInputElement;
      };
      return {
        name: get("物理名").value,
        logicalName: get("論理名").value,
        notNull: get("必須").checked,
        default: get("デフォルト").value,
        domain: get("型ドメイン").value,
      };
    }),
  );

async function saved(workspace: Workspace, table: string): Promise<Shown[]> {
  const found = JSON.parse(await workspace.read()).tables.find((t: { name: string }) => t.name === table);
  return found.columns.map((c: Partial<Shown>) => ({
    name: c.name,
    logicalName: c.logicalName ?? "",
    notNull: c.notNull ?? false,
    default: c.default ?? "",
    domain: c.domain ?? "",
  }));
}

async function openCustomers(workspace: Workspace): Promise<void> {
  await workspace.open(exampleText);
  await workspace.table("customers").click({ position: { x: 40, y: 10 } });
}

async function addMemo(page: Page): Promise<void> {
  await button(page, "カラムを追加").click();
  await page.keyboard.type("memo");
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("備考");
  await page.keyboard.press("Tab");
  await expect(field(page, "memo の論理名")).toHaveValue("備考");
}

const operations: [string, (page: Page) => Promise<void>][] = [
  ["チェック欄", async (page) => field(page, "memo の必須").click()],
  [
    "選択欄",
    async (page) => {
      await field(page, "memo の型ドメイン").focus();
      await field(page, "memo の型ドメイン").selectOption("金額");
    },
  ],
  [
    "文字の欄",
    async (page) => {
      await field(page, "memo のデフォルト").fill("'なし'");
      await page.keyboard.press("Tab");
    },
  ],
  [
    "文字の欄(入力したあと、同じ欄に戻る)",
    async (page) => {
      await field(page, "memo のデフォルト").fill("'なし'");
      await page.keyboard.press("Tab");
      await field(page, "memo のデフォルト").focus();
    },
  ],
];
for (const [title, operate] of operations) {
  test(`直後の Ctrl+Z は、その操作だけを戻す: ${title}`, async ({ workspace, page }) => {
    await openCustomers(workspace);
    await addMemo(page);
    const before = await shown(page);
    await operate(page);
    await expect.poll(() => shown(page)).not.toEqual(before);
    await page.keyboard.press("Control+z");
    await expect.poll(() => shown(page)).toEqual(before);

    // さらに戻しても、画面と保存した内容は食い違わない
    await page.keyboard.press("Control+z");
    await workspace.save();
    expect(await saved(workspace, "customers")).toEqual(await shown(page));
    expect((await shown(page)).at(-1)).toMatchObject({ name: "memo", logicalName: "" });
    await page.keyboard.press("Control+z");
    await expect(page.locator('tr[data-column="memo"]')).toHaveCount(0);
  });
}

test("打ちかけの欄では、Ctrl+Z はその欄の中だけに効く", async ({ workspace, page }) => {
  await openCustomers(workspace);
  await addMemo(page);
  await field(page, "memo のデフォルト").click();
  await page.keyboard.type("abc");
  await page.keyboard.press("Control+z");
  await expect(field(page, "memo のデフォルト")).toHaveValue("");
  await expect(field(page, "memo の論理名")).toHaveValue("備考");
  await expect(field(page, "memo のデフォルト")).toBeFocused();
});

test("でたらめな編集と取り消しを混ぜても、画面と保存した内容が一致する", async ({ workspace, page }) => {
  test.setTimeout(120_000);
  await openCustomers(workspace);
  let seed = 7;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const rows = page.locator("tr[data-column]");
  const inRow = async (label: string) => {
    const name = await rows.nth(random(await rows.count())).getAttribute("data-column");
    return field(page, `${name} の${label}`);
  };
  for (let i = 1; i <= 300; i++) {
    const kind = random(10);
    if (kind === 0 && (await rows.count()) < 8) {
      await button(page, "カラムを追加").click();
      await page.keyboard.type(`n${i}`);
      if (random(2)) await page.keyboard.press("Enter");
    } else if (kind === 1) await (await inRow("論理名")).fill(`名前${i}`);
    else if (kind === 2) await (await inRow("物理名")).fill(`c${i}`);
    else if (kind === 3) await (await inRow("必須")).click({ force: true });
    else if (kind === 4) await (await inRow("型ドメイン")).selectOption({ index: random(2) });
    else if (kind === 5) await (await inRow("デフォルト")).fill(String(i));
    else if (kind === 6) await page.keyboard.press("Tab");
    else if (kind === 7) await page.keyboard.press("Control+Shift+z");
    else await page.keyboard.press("Control+z");
    if (!(await rows.count())) await workspace.table("customers").click({ position: { x: 40, y: 10 } });
    if (i % 10 === 0) {
      await page.keyboard.press("Control+s");
      await expect(page.getByTestId("status")).toHaveText("保存済み");
      expect(await shown(page), `${i} 回目`).toEqual(await saved(workspace, "customers"));
    }
  }
});

test("離れた場所の変更を戻すと、そのテーブルを見せて、名前を知らせる", async ({ workspace, page }) => {
  const model = JSON.parse(exampleText);
  model.layout.orders = { x: 9000, y: 9000 };
  await workspace.open(JSON.stringify(model));
  await workspace.table("customers").click({ position: { x: 40, y: 10 } });
  await field(page, "email の必須").click();
  await page.getByRole("navigation").getByRole("button", { name: /^注文/ }).click();
  await expect(workspace.table("orders")).toBeInViewport();
  await button(page, "元に戻す").click();
  await expect(workspace.table("customers")).toBeInViewport();
  await expect(notice(page)).toContainText("元に戻しました: 顧客");
  await expect(field(page, "テーブルの物理名")).toHaveValue("customers");
  await expect(field(page, "email の必須")).toBeChecked();
});

test("カラムの削除で一緒に消えたものを知らせ、そこから戻せる", async ({ workspace, page }) => {
  await openCustomers(workspace);
  await button(page, "id の行を削除").click();
  await expect(notice(page)).toContainText("customers.id を削除しました。リレーション 1 本も消えました");
  await notice(page).getByRole("button", { name: "元に戻す" }).click();
  await expect(page.locator("[data-relation]")).toHaveCount(1);
  await expect(page.getByTestId("status")).toHaveText("保存済み");

  // ほかに影響しない削除では、知らせない
  await button(page, "元に戻す").isDisabled();
  await addMemo(page);
  await expect(notice(page)).toHaveCount(0);
  await button(page, "memo の行を削除").click();
  await expect(notice(page)).toHaveCount(0);
});

test("テーブルの削除で消えたリレーションも知らせる", async ({ workspace, page }) => {
  await openCustomers(workspace);
  await button(page, "テーブルを削除").click();
  await expect(notice(page)).toContainText("customers を削除しました。リレーション 1 本も消えました");
  await notice(page).getByRole("button", { name: "元に戻す" }).click();
  await expect(workspace.table("customers")).toBeVisible();
});

test("使えない値は、打った文字を残して理由を示し、直すまで保存しない", async ({ workspace, page }) => {
  await openCustomers(workspace);
  const name = field(page, "email の物理名");
  await name.fill("id");
  await field(page, "email のデフォルト").focus();
  await expect(name).toHaveValue("id");
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toHaveAccessibleDescription("カラム「id」は、すでにあります");
  await expect(page.getByTestId("status")).toHaveText("保存済み");

  await page.keyboard.press("Control+s");
  await expect(name).toBeFocused();
  await expect(notice(page)).toContainText("カラム「id」は、すでにあります");
  expect(await workspace.read()).toBe(exampleText);

  await page.keyboard.press("Escape");
  await expect(name).toHaveValue("email");
  await expect(name).not.toHaveAttribute("aria-invalid", "true");

  // ほかのテーブルへ移ると、打ちかけの値は持ち越さない
  await name.fill("id");
  await page.keyboard.press("Tab");
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await expect(page.locator("[aria-invalid=true]")).toHaveCount(0);
});

test("括弧の閉じていない型は、その場と DDL の画面で、誤りとして示す", async ({ workspace, page }) => {
  await openCustomers(workspace);
  const type = field(page, "email の型");
  await type.fill("varchar(300");
  await page.keyboard.press("Tab");
  await expect(type).toHaveAttribute("aria-invalid", "true");
  await expect(type).toHaveAccessibleDescription(/括弧/);
  await button(page, "DDL を作る").click();
  await expect(page.getByText("エラー 1 件、注意 0 件")).toBeVisible();
});
