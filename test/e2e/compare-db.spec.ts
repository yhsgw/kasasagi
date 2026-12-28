// 本物の DB と、画面で比べる。
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { run } from "../../src/cli/command.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { HOSTS as MYSQL_HOSTS, withDatabase as withMysql } from "../db/mysql/server.ts";
import { HOSTS, withDatabase } from "../db/server.ts";
import { expect, test } from "./fixture.ts";

const host = HOSTS[0] as string;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const panel = (page: Page) => page.getByRole("complementary", { name: "比べた結果" });
const rows = (page: Page) => page.getByRole("listbox", { name: "違いの一覧" }).getByRole("option");
const secret = () => `secret${Math.random().toString(36).slice(2)}`;

async function connect(page: Page, fields: Record<string, string>): Promise<void> {
  await button(page, "比べる").click();
  const dialog = page.getByRole("dialog", { name: "比べる" });
  await dialog.getByRole("radio", { name: /^DB/ }).check();
  for (const [label, value] of Object.entries(fields)) await dialog.getByLabel(label).fill(value);
  await dialog.getByRole("button", { name: "比べる" }).click();
}

test("PostgreSQL と比べる。読み直し、確認済み、コピーができ、接続情報はどこにも残らない", async ({
  workspace,
  page,
  context,
}) => {
  // DB の用意と、何度もの読み直しがあるので、混んだ環境では時間がかかる
  test.slow();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const text = await readFile("examples/library-views.kasasagi.json", "utf8");
  const model = parseModel(text);
  await withDatabase(host, async (db, database) => {
    await db.query(generateDdl(model));
    await db.query("alter table books add check (id > 0)");
    await workspace.open(text);
    const password = secret();
    await connect(page, { ホスト: host, データベース: database, ユーザー: "postgres", パスワード: password });
    const views = model.views.length;
    await expect(panel(page)).toContainText(`違い 0`);
    await expect(panel(page)).toContainText(`要確認 ${views}`);
    await expect(panel(page)).toContainText("比べていない 1");
    await expect(panel(page)).toContainText("確かな違いはありません。");
    await expect(panel(page)).not.toContainText("違いはありません。違い");
    await expect(panel(page)).toContainText("所有者と権限、データは、比べる対象ではありません");

    // 画面とコマンドの結果が一致する
    const copied = async () => {
      await button(page, "コピー").click();
      await expect(panel(page)).toContainText("コピーしました");
      return page.evaluate(() => navigator.clipboard.readText());
    };
    const command = async () => {
      Object.assign(process.env, { PGHOST: host, PGUSER: "postgres", PGDATABASE: database });
      let out = "";
      const stdout = (t: string) => {
        out += t;
      };
      const code = await run(
        ["compare", workspace.path, "--db", "--format", "markdown", "--ignore", "order"],
        { stdout, stderr: () => {} },
      );
      return { code, out };
    };
    const before = await command();
    expect(before.code).toBe(3);
    expect(await copied()).toBe(before.out);

    // 全部を 1 件ずつ確認済みにすると、コマンドも 0 になる
    await rows(page).first().click();
    for (let left = views + 1; left > 0; left--) {
      await expect(rows(page)).toHaveCount(left);
      await button(page, "確認済みにする").click();
    }
    await expect(panel(page)).toContainText(`ほかに、確認済みのものが ${views + 1} 件あります。`);
    expect((await command()).code).toBe(0);

    await db.query("alter table books add extra int; alter table books drop constraint books_id_check");
    await button(page, "読み直す").click();
    await expect(rows(page)).toHaveText([/extra カラム: DB だけにある integer/]);
    await expect(workspace.table("books").locator(".differing")).toHaveText("違い 1");
    const after = await command();
    expect(await copied()).toBe(after.out);
    // 使わなくなった記録は、知らせるだけで消さない
    await expect(panel(page)).toContainText("使っていない記録 1");

    const reviewed = await readFile(join(dirname(workspace.path), "shop.kasasagi-reviewed.json"), "utf8");
    const stored = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]),
    );
    const shown = await panel(page).innerText();
    for (const place of [reviewed, after.out, workspace.output, stored, page.url(), shown]) {
      for (const word of [password, host, database]) expect(place).not.toContain(word);
      expect(place).not.toMatch(/\bpostgres\b/);
    }
    expect(await workspace.read()).toBe(text);
    expect((await readdir(dirname(workspace.path))).sort()).toEqual([
      "shop.kasasagi-reviewed.json",
      "shop.kasasagi.json",
    ]);
    // 開き直しても、入力欄に残っていない
    await button(page, "比べる").click();
    await page.getByRole("radio", { name: /^DB/ }).check();
    for (const label of ["パスワード", "ホスト", "ユーザー"])
      await expect(page.getByLabel(label)).toHaveValue("");
  });
});

test("つながらない理由に、接続先も利用者の名前も出さない。空の相手とは比べない", async ({
  workspace,
  page,
}) => {
  await workspace.open(serializeModel({ ...emptyModel("x"), tables: [{ name: "t", columns: [] }] }));
  const [user, password] = ["dare_no_user", secret()];
  const alert = page.getByRole("dialog").getByRole("alert");
  await connect(page, { ホスト: host, ユーザー: user, パスワード: password });
  await expect(alert).not.toBeEmpty();
  const text = await alert.innerText();
  for (const word of [host, user, password]) expect(text).not.toContain(word);

  await withDatabase(host, async (_, database) => {
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("ユーザー").fill("postgres");
    await dialog.getByLabel("データベース").fill(database);
    await dialog.getByRole("button", { name: "比べる" }).click();
    await expect(alert).toContainText("見えるテーブルが 1 つもありません");
  });
  await expect(panel(page)).toHaveCount(0);
});

test("MySQL で権限が足りないときは、「モデルだけにある」とも「違いはありません」とも書かない", async ({
  workspace,
  page,
}) => {
  const mysql = MYSQL_HOSTS[0] as string;
  const model: Model = {
    ...emptyModel("x", "mysql"),
    tables: ["seen", "unseen"].map((name) => ({ name, columns: [{ name: "id", type: "int" }] })),
  };
  await withMysql(mysql, async (db, database) => {
    await db.query(generateDdl(model));
    const [user, password] = [`screen_${process.pid}`, secret()];
    try {
      await db.query(
        `CREATE USER ${user} IDENTIFIED BY '${password}'; GRANT SELECT ON ${database}.seen TO ${user}`,
      );
      await workspace.open(serializeModel(model));
      await connect(page, { ホスト: mysql, データベース: database, ユーザー: user, パスワード: password });
      await expect(panel(page)).toContainText("比べられない 1");
      await expect(panel(page)).toContainText("見えていないものがあるかもしれません。");
      await expect(rows(page)).toHaveText([/DB で見つかりません/]);
      await expect(workspace.table("unseen").locator(".differing")).toHaveText("比べられない");
      await rows(page).first().click();
      await expect(panel(page)).toContainText("確認済みにできません");
      await expect(button(page, "確認済みにする")).toHaveCount(0);
      // 見えないだけのテーブルを、手元から消せない
      await expect(panel(page)).toContainText("見えていないだけかもしれないので、取り入れられません");
      await button(page, "すべて選ぶ").click();
      await expect(rows(page).first()).not.toHaveAttribute("aria-checked");
      await expect(page.getByRole("button", { name: /件を取り入れる$/ })).toHaveCount(0);
      for (const word of [user, password, mysql]) await expect(panel(page)).not.toContainText(word);
    } finally {
      await db.query(`DROP USER IF EXISTS ${user}`);
    }
  });
});
