// 本物の DB と比べて、選んだ違いを取り入れる。
import { readdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Page } from "@playwright/test";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel } from "../../src/core/file.ts";
import { HOSTS, withDatabase } from "../db/server.ts";
import { expect, interceptLater, test } from "./fixture.ts";

const host = HOSTS[0] as string;
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const panel = (page: Page) => page.getByRole("complementary", { name: "比べた結果" });
const row = (page: Page, name: RegExp) =>
  page.getByRole("listbox", { name: "違いの一覧" }).getByRole("option", { name });

test("取り込みの画面から比べて取り入れ、書き出した DDL を空の DB に流せる", async ({ workspace, page }) => {
  // DB の用意と、2 つの DB への書き込みがあるので、混んだ環境では時間がかかる
  test.slow();
  const text = await readFile("examples/library-views.kasasagi.json", "utf8");
  const model = parseModel(text);
  await withDatabase(host, async (db, database) => {
    await db.query(generateDdl(model));
    await db.query(`
      alter table books add extra int, add check (id > 0);
      create table reservations (id bigint primary key, book_id bigint not null references books (id));
      comment on table reservations is '予約';
      drop view overdue_loans;
    `);
    const reading = await interceptLater(page, "POST", /\/api\/import$/);
    await workspace.open(text);
    await button(page, "DB から取り込む").click();
    await button(page, "今のモデルと比べて取り入れる").click();
    const dialog = page.getByRole("dialog", { name: "比べる" });
    const password = `secret${Math.random().toString(36).slice(2)}`;
    for (const [label, value] of [
      ["ホスト", host],
      ["データベース", database],
      ["ユーザー", "postgres"],
      ["パスワード", password],
    ] as const)
      await dialog.getByLabel(label).fill(value);
    await dialog.getByRole("button", { name: "比べる" }).click();

    await expect(panel(page)).toContainText("図にできない定義 1 件は、取り入れられません。");
    await expect(row(page, /^違い: books\.extra カラム/)).toHaveAttribute("aria-checked", "true");
    await expect(row(page, /^違い: reservations テーブル/)).toHaveAttribute("aria-checked", "true");
    // DB だけでは意味の違いを決められない SELECT 文と、手元だけにあるビューは、選んでいない
    await expect(row(page, /^違い: overdue_loans ビュー/)).toHaveAttribute("aria-checked", "false");
    for (const r of await row(page, /^要確認/).all())
      await expect(r).toHaveAttribute("aria-checked", "false");

    // 読み直して一覧が変わったら、変わったものは選び直してもらう。読んでいる間は取り入れられない
    await row(page, /^違い: books\.extra/)
      .locator(".check")
      .dblclick();
    await expect(row(page, /^違い: books\.extra/)).toHaveAttribute("aria-checked", "true");
    await db.query("alter table books alter extra type bigint");
    let finish = () => {};
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    reading.start(async (route) => {
      await held;
      await route.continue();
    });
    const adopt = button(page, /^選んだ \d+ 件を取り入れる$/);
    await button(page, "読み直す").click();
    await reading.caught();
    await expect(adopt).toBeDisabled();
    finish();
    await expect(row(page, /^違い: books\.extra.*bigint/)).toHaveAttribute("aria-checked", "false");
    await expect(panel(page)).toContainText("選んだあとで内容が変わった 1 件は、外しました");
    await row(page, /^違い: books\.extra/)
      .locator(".check")
      .click();

    const count = Number((await adopt.innerText()).replace(/\D/g, ""));
    await adopt.click();
    const confirmation = page.getByRole("dialog", { name: "取り入れる前の確認" });
    const notice = page.getByText(`DB から ${count} 件を取り入れました`);
    await expect(confirmation.or(notice).first()).toBeVisible();
    if (await confirmation.isVisible())
      await confirmation.getByRole("button", { name: "取り入れる", exact: true }).click();
    await expect(notice).toBeVisible();
    await expect(row(page, /^違い: (books|reservations)/)).toHaveCount(0);
    await expect(row(page, /^違い: overdue_loans ビュー/)).toHaveAttribute("aria-checked", "false");
    expect(await workspace.read()).toBe(text);

    await page.keyboard.press("Control+z");
    await expect(page.getByText(`元に戻しました: DB から ${count} 件を取り入れ`)).toBeVisible();
    await expect(page.getByTestId("status")).toHaveText("保存済み");
    await expect(row(page, /^違い: reservations テーブル/)).toHaveAttribute("aria-checked", "true");
    await button(page, "やり直す").click();
    await workspace.save();

    const saved = parseModel(await workspace.read());
    expect(saved.layout).toMatchObject(model.layout);
    expect(saved.domains).toEqual(model.domains);
    expect(saved.views).toEqual(model.views);
    expect(saved.tables.find((t) => t.name === "reservations")?.logicalName).toBe("予約");
    expect(saved.tables.filter((t) => t.name !== "books" && t.name !== "reservations")).toEqual(
      model.tables.filter((t) => t.name !== "books"),
    );
    await withDatabase(host, (empty) => empty.query(generateDdl(saved)));
    // DB には、何も書いていない
    expect((await db.query("select to_regclass('overdue_loans') as found")).rows).toEqual([{ found: null }]);
    const shown = await panel(page).innerText();
    for (const place of [await workspace.read(), workspace.output, shown])
      for (const word of [password, host, database]) expect(place).not.toContain(word);
    expect(await readdir(dirname(workspace.path))).toEqual(["shop.kasasagi.json"]);
  });
});
