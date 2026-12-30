// 「比べる」。前の自分、別のファイル、ほかで保存された内容との違いの一覧。DB との比較は compare-db.spec.ts で確かめる。
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { run } from "../../src/cli/command.ts";
import { renameColumn, renameTable, updateTable } from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { autoLayout } from "../../src/core/layout.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { generateModel } from "../generate.ts";
import { exampleText, expect, interceptLater, test, type Workspace } from "./fixture.ts";

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const panel = (page: Page) => page.getByRole("complementary", { name: "比べた結果" });
const rows = (page: Page) => page.getByRole("listbox", { name: "違いの一覧" }).getByRole("option");
const detail = (page: Page) => page.getByRole("region", { name: "選んだ違い" });
const mark = (workspace: Workspace, table: string) => workspace.table(table).locator(".differing");

async function compareWithPast(page: Page, kind: "開いたとき" | "最後に保存"): Promise<void> {
  await button(page, "比べる").click();
  const dialog = page.getByRole("dialog", { name: "比べる" });
  await dialog.getByRole("radio", { name: new RegExp(`^${kind}`) }).check();
  await dialog.getByRole("button", { name: "比べる" }).click();
  await expect(panel(page)).toBeVisible();
}
async function compareWithFile(
  page: Page,
  workspace: Workspace,
  name: string,
  content: string,
  open: { timeout?: number } = {},
) {
  const path = join(dirname(workspace.path), name);
  await writeFile(path, content);
  await button(page, "比べる").click(open);
  const dialog = page.getByRole("dialog", { name: "比べる" });
  await dialog.getByRole("radio", { name: /^ファイル/ }).check();
  await dialog.getByLabel("読むファイル").setInputFiles(path);
  await dialog.getByRole("button", { name: "比べる" }).click();
  return path;
}
async function rename(page: Page, workspace: Workspace, from: string, to: string): Promise<void> {
  await workspace.table(from).click({ position: { x: 40, y: 10 } });
  await page.getByLabel("テーブルの物理名").fill(to);
  await page.getByLabel("テーブルの物理名").press("Enter");
}
const changed = (change: (m: Model) => Model) => serializeModel(change(parseModel(exampleText)));

test("開いてからの改名は、保存や元に戻す操作をはさんでも、改名と出る", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await compareWithPast(page, "開いたとき");
  await expect(panel(page)).toContainText("変えたところはありません。");

  await rename(page, workspace, "customers", "clients");
  await expect(rows(page)).toHaveText([/名前を customers から clients に変えました/]);
  await expect(mark(workspace, "clients")).toHaveText("違い 1");
  await workspace.save();
  await page.getByLabel("clients の物理名").or(page.getByLabel("email の物理名")).first().fill("mail");
  await page.keyboard.press("Tab");
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(1)).toContainText("名前を email から mail に変えました");

  // 保存したあとの改名だけが出る
  await compareWithPast(page, "最後に保存");
  await expect(rows(page)).toHaveText([/名前を email から mail に変えました/]);
  await button(page, "元に戻す").click();
  await expect(panel(page)).toContainText("変えたところはありません。");
  await button(page, "元に戻す").click();
  await expect(rows(page)).toHaveText([/名前を clients から customers に変えました/]);
  await button(page, "やり直す").click();
  await button(page, "やり直す").click();
  await expect(rows(page)).toHaveText([/名前を email から mail に変えました/]);

  // 閉じると、図の印も消える
  await expect(mark(workspace, "clients")).toBeVisible();
  await button(page, "比べた結果を閉じる").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator(".differing")).toHaveCount(0);
});

test("追加は +、削除は − で示す", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await workspace.table("orders").click({ position: { x: 40, y: 10 } });
  await page.keyboard.press("Delete");
  await expect(workspace.table("orders")).toHaveCount(0);
  await page.getByRole("button", { name: "テーブルを追加" }).click();
  await compareWithPast(page, "開いたとき");
  const text = await rows(page).allInnerTexts();
  expect(text.filter((t) => /テーブル/.test(t)).map((t) => t.replace(/\s+/g, " "))).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/^− ?テーブル: 削除しました/),
      expect.stringMatching(/^\+ ?テーブル: 追加しました/),
    ]),
  );
});

test("何千件あっても、見えるところだけを描き、端まで動ける", async ({ workspace, page }) => {
  // 200 テーブルを開いた直後は描画が重く、ほかの検査と重なって混むと、押すだけで 5 秒を超えることがある
  test.slow();
  const model = generateModel(200);
  await workspace.open(serializeModel(model));
  const other = {
    ...model,
    tables: model.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c) => ({ ...c, logicalName: "別の名前" })),
    })),
  };
  await compareWithFile(page, workspace, "b.kasasagi.json", serializeModel(other), { timeout: 15_000 });
  // 何千件も比べるので、混むと、一覧が出るまでに 7 秒を超えることがある
  await expect(rows(page).first()).toHaveAttribute("aria-setsize", /^\d{4}$/, { timeout: 15_000 });
  const total = await rows(page).first().getAttribute("aria-setsize");
  await expect(rows(page).first()).toHaveAttribute("aria-posinset", "1");
  await page.keyboard.press("End");
  const chosen = page.getByRole("listbox", { name: "違いの一覧" }).locator('[aria-selected="true"]');
  await expect(chosen).toHaveAttribute("aria-posinset", total ?? "");
  await expect(chosen).toBeInViewport();
  await expect(chosen).toHaveAccessibleName(/^違い: \S+ 論理名とコメント: .*別の名前/);
  expect(await rows(page).count()).toBeLessThan(80);
  await page.keyboard.press("PageUp");
  await expect(chosen).not.toHaveAttribute("aria-posinset", total ?? "");
});

/** 見えている札と名前を、実際にいちばん上に描かれているかで調べる */
async function inspectMarks(page: Page) {
  return page.evaluate(() => {
    const view = document.querySelector(".react-flow__viewport") as Element;
    const zoom = new DOMMatrixReadOnly(getComputedStyle(view).transform).a;
    const area = (document.querySelector(".canvas .react-flow") as Element).getBoundingClientRect();
    /** その点の、いちばん上のもの。拡大のボタンと小さな図は、いつも手前にあるので除く */
    const top = (x: number, y: number) =>
      document.elementsFromPoint(x, y).find((e) => !e.closest(".react-flow__panel"));
    /** 名前の最後の文字の位置 */
    const endOf = (node: Element) => {
      const range = document.createRange();
      range.selectNodeContents(node.querySelector(".table-title") as Element);
      return [...range.getClientRects()].at(-1) as DOMRect;
    };
    const inside = (r: DOMRect) =>
      r.left >= area.left && r.right <= area.right && r.top >= area.top && r.bottom <= area.bottom;
    const marks = [...document.querySelectorAll<HTMLElement>(".differing")]
      .filter((e) => inside(e.getBoundingClientRect()))
      .map((e) => {
        const node = e.closest(".react-flow__node") as HTMLElement;
        const [r, n] = [e.getBoundingClientRect(), node.getBoundingClientRect()];
        const points = [0.1, 0.5, 0.9].flatMap((x) =>
          [0.15, 0.5, 0.85].map((y) => top(r.left + r.width * x, r.top + r.height * y)),
        );
        return {
          id: node.dataset.id,
          text: e.textContent,
          px: Number.parseFloat(getComputedStyle(e).fontSize) * zoom,
          hidden: points.some((p) => p?.closest(".differing") !== e),
          cut: e.scrollWidth > e.clientWidth + 1,
          name: node.querySelector(".table-title")?.textContent,
          nameCut:
            endOf(node).bottom >
            (node.querySelector(".table-title") as Element).getBoundingClientRect().bottom + 1,
          outside:
            r.top < n.top - 1 || r.bottom > n.bottom + 1 || r.left < n.left - 1 || r.right > n.right + 1,
        };
      });
    /** 違いのあるテーブルに隠された、ほかのテーブルの名前 */
    const covered = [...document.querySelectorAll(".table-node:not(.differs) .table-title")].flatMap((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      const over = [...range.getClientRects()].some((r) =>
        [0.1, 0.5, 0.9].some((x) =>
          top(r.left + r.width * x, r.top + r.height / 2)?.closest(".react-flow__node:has(.differing)"),
        ),
      );
      return over ? [e.textContent] : [];
    });
    return { zoom, marks, covered };
  });
}

test("縮小しても、違いの札が隠れず、隣のテーブルの名前も隠さない", async ({ workspace, page }) => {
  const model = generateModel(60);
  model.layout = autoLayout(model);
  await workspace.open(serializeModel(model));
  // 変更、片方だけにあるもの、要確認にあたる長い札を混ぜる
  const other = {
    ...model,
    relations: [],
    layout: {},
    tables: model.tables.flatMap((t, i) => (i % 7 === 3 ? [] : i % 2 === 0 ? [{ ...t, comment: "x" }] : [t])),
  };
  await compareWithFile(page, workspace, "b.kasasagi.json", serializeModel(other));
  await expect(rows(page).first()).toBeVisible();
  await button(page, "全体を表示").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(60);
  await expect(page.locator(".differing.overview")).not.toHaveCount(0);
  const whole = await inspectMarks(page);
  expect(whole.zoom).toBeLessThan(0.35);
  expect(whole.marks.length).toBeGreaterThan(25);
  expect(whole.marks.filter((m) => m.hidden || m.cut || m.outside || m.px < 8)).toEqual([]);
  expect(whole.covered).toEqual([]);
  // 札を入れても、自分の名前は最後まで読める
  expect(whole.marks.filter((m) => m.nameCut).map((m) => m.name)).toEqual([]);

  // 文字が読めないほど縮小しても、違いのあるテーブルは見分けられる
  await page.locator(".react-flow__pane").hover({ position: { x: 5, y: 5 } });
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 400);
  const colorOf = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((e) => getComputedStyle(e).backgroundColor);
  await expect
    .poll(() => colorOf(".table-node.differs .table-title"))
    .not.toBe(await colorOf(".table-node:not(.differs) .table-title"));
});

test("SQLite では、DB への接続を選択肢に出さず、書き出した定義と比べる", async ({ workspace, page }) => {
  const model: Model = {
    ...emptyModel("x", "sqlite"),
    tables: [{ name: "t", columns: [{ name: "id", type: "INTEGER" }] }],
  };
  await workspace.open(serializeModel(model));
  await compareWithFile(page, workspace, "b.sql", "CREATE TABLE t (id INTEGER, memo TEXT);");
  await expect(rows(page)).toHaveText([/^\+memo カラム: .*だけにある text$/]);
  await button(page, "読み直す(ファイルを選ぶ)").click();
  await expect(page.getByRole("dialog").getByRole("radio", { name: /^DB/ })).toHaveCount(0);
  await expect(page.getByRole("dialog").getByRole("radio", { name: /^ファイル/ })).toBeChecked();
});

test("キーボードだけで、比べて、一覧を動き、図へ移れる", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await rename(page, workspace, "orders", "purchases");
  await button(page, "比べる").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("radio", { name: /^開いたとき/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const list = page.getByRole("listbox", { name: "違いの一覧" });
  await expect(list).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows(page).first()).toHaveAttribute("aria-selected", "true");
  await expect(list).toHaveAttribute("aria-activedescendant", /.+/);
  await expect(detail(page)).toContainText("orders");
  await expect(workspace.table("purchases").locator(".table-node")).toHaveClass(/selected/);
  // 一覧で押した Delete で、図のテーブルを消さない
  await page.keyboard.press("Delete");
  await expect(workspace.table("purchases")).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(workspace.table("purchases")).toBeFocused();
  await list.focus();
  await page.keyboard.press("Escape");
  await expect(list).not.toBeFocused();
  await expect(panel(page)).toBeVisible();
});

test("別のファイルとの結果が、コマンドと同じになる", async ({ workspace, page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const evil = "\u202e::error::<img src=x onerror=alert(1)>";
  const other = changed((m) => {
    const next = updateTable(renameColumn(m, "customers", "email", "mail"), "orders", { comment: evil });
    return {
      ...next,
      tables: [...next.tables, { name: "logs`<b>", columns: [{ name: "id", type: "bigint" }] }],
    };
  });
  await workspace.open(exampleText);
  const path = await compareWithFile(page, workspace, "other.kasasagi.json", other);
  await expect(rows(page).first()).toBeVisible();
  await expect(panel(page)).toContainText("改名かもしれない 1");

  const copied = async () => {
    await button(page, "コピー").click();
    await expect(panel(page)).toContainText("コピーしました");
    return page.evaluate(() => navigator.clipboard.readText());
  };
  const command = async (...args: string[]) => {
    let out = "";
    const stdout = (text: string) => {
      out += text;
    };
    const code = await run(["compare", workspace.path, "--with", path, "--format", "markdown", ...args], {
      stdout,
      stderr: () => {},
    });
    return { code, out };
  };
  // はじめは、カラムの順番だけの違いを隠している
  const first = await command("--ignore", "order");
  expect(await copied()).toBe(first.out);
  expect(first.code).toBe(1);
  await page.getByRole("checkbox", { name: /^カラムの順/ }).check();
  await page.getByRole("checkbox", { name: /^説明/ }).uncheck();
  expect(await copied()).toBe((await command("--ignore", "description")).out);
  await page.getByRole("checkbox", { name: /^説明/ }).check();

  // 改名と決めても、同じ
  await rows(page).filter({ hasText: "同じカラムかもしれません" }).click();
  await expect(detail(page)).toContainText("位置が同じ");
  await button(page, "改名として扱う").click();
  await expect(panel(page)).toContainText("改名かもしれない 0");
  const renamed = await command("--rename", "customers.email=customers.mail");
  expect(await copied()).toBe(renamed.out);

  // ファイルから来た文は、文字としてだけ出る
  await expect(panel(page).locator("img, b b")).toHaveCount(0);
  await expect(panel(page)).toContainText("\\u202e");
  expect(await panel(page).textContent()).not.toContain("\u202e");
  // 比べただけでは、モデルは変わらない
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  expect(await workspace.read()).toBe(exampleText);
});

test("改名は、手でも組にでき、外せる。別のものとした候補は出さない", async ({ workspace, page }) => {
  const other = changed((m) => ({
    ...renameTable(m, "customers", "zzz"),
    tables: renameTable(m, "customers", "zzz").tables.map((t) =>
      t.name === "zzz"
        ? { ...t, columns: [{ name: "q", type: "text" }], primaryKey: undefined, uniques: [] }
        : t,
    ),
    relations: [],
  }));
  await workspace.open(exampleText);
  await compareWithFile(page, workspace, "b.kasasagi.json", other);
  await expect(panel(page)).toContainText("改名かもしれない 0");
  await rows(page).filter({ hasText: "テーブル: モデルだけにある" }).click();
  await detail(page)
    .getByLabel(/相手での名前/)
    .selectOption("zzz");
  await detail(page).getByRole("button", { name: "改名として扱う" }).click();
  await expect(rows(page).filter({ hasText: "名前が違います: モデル customers、相手 zzz" })).toHaveCount(1);
  await rows(page).filter({ hasText: "名前が違います: モデル customers、相手 zzz" }).click();
  await button(page, "改名をやめる").click();
  await expect(rows(page).filter({ hasText: "zzz" })).toHaveCount(0);
  await expect(rows(page).filter({ hasText: "相手だけにある" })).toHaveCount(1);

  await compareWithFile(
    page,
    workspace,
    "c.kasasagi.json",
    changed((m) => renameColumn(m, "customers", "email", "mail")),
  );
  await rows(page).filter({ hasText: "同じカラムかもしれません" }).click();
  await button(page, "別のものとして扱う").click();
  await expect(panel(page)).toContainText("改名かもしれない 0");
  // 別のカラムなので、それを使う制約も違いになる
  await expect(rows(page)).toHaveText([
    /^\+mail カラム: 相手だけにある/,
    /^−email カラム: モデルだけにある/,
    /customers_email_key/,
  ]);
});

test("確認済みの記録は、コマンドと行き来できる。取り消しもできる", async ({ workspace, page }) => {
  const reviewed = join(dirname(workspace.path), "shop.kasasagi-reviewed.json");
  const other = changed((m) => ({
    ...m,
    tables: [
      ...m.tables,
      ...["migrations", "extra"].map((name) => ({ name, columns: [{ name: "id", type: "text" }] })),
    ],
  }));
  await workspace.open(exampleText);
  const path = await compareWithFile(page, workspace, "other.kasasagi.json", other);
  await expect(rows(page)).toHaveCount(2);
  // まとめて確認済みにする操作はない
  await expect(button(page, "確認済みにする")).toHaveCount(0);
  await rows(page).first().click();
  await button(page, "確認済みにする").click();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByRole("listbox", { name: "違いの一覧" })).toBeFocused();
  const command = async (...args: string[]) =>
    run(["compare", workspace.path, "--with", path, ...args], { stdout: () => {}, stderr: () => {} });
  expect(await readFile(reviewed, "utf8")).toContain("table:extra");
  expect(await command()).toBe(1);

  // ほかで足されていたら、読み直してから、もう一度押してもらう
  expect(await command("--accept", "table:migrations")).toBe(0);
  await button(page, "確認済みにする").click();
  await expect(panel(page).getByRole("alert")).toContainText("ほかで変更されていました");
  await expect(panel(page)).toContainText(
    "比べたところに違いはありません。ほかに、確認済みのものが 2 件あります。",
  );
  await expect(panel(page)).not.toContainText(/^違いはありません/);

  await page.getByRole("checkbox", { name: /^確認済み/ }).check();
  await expect(rows(page)).toHaveCount(2);
  await rows(page).filter({ hasText: "migrations" }).or(rows(page).nth(1)).first().click();
  await button(page, "確認済みを取り消す").click();
  await expect(panel(page)).toContainText("違い 1");
  expect(await command()).toBe(1);
  expect((await readdir(dirname(workspace.path))).sort()).toEqual([
    "other.kasasagi.json",
    "shop.kasasagi-reviewed.json",
    "shop.kasasagi.json",
  ]);
  expect(await workspace.read()).toBe(exampleText);

  // 前の自分との比較では、確認済みにする意味がない
  await rename(page, workspace, "orders", "purchases");
  await compareWithPast(page, "開いたとき");
  await rows(page).first().click();
  await expect(detail(page)).toBeVisible();
  await expect(button(page, "確認済みにする")).toHaveCount(0);
});

test("確認済みにしたものの内容が変わったら、また一覧に出る", async ({ workspace, page }) => {
  const withExtra = (type: string) =>
    changed((m) => ({ ...m, tables: [...m.tables, { name: "extra", columns: [{ name: "id", type }] }] }));
  await workspace.open(exampleText);
  await compareWithFile(page, workspace, "b.kasasagi.json", withExtra("text"));
  await rows(page).first().click();
  await button(page, "確認済みにする").click();
  await expect(rows(page)).toHaveCount(0);
  await compareWithFile(page, workspace, "b.kasasagi.json", withExtra("text"));
  await expect(panel(page)).toContainText("確認済みのものが 1 件あります");
  await compareWithFile(page, workspace, "b.kasasagi.json", withExtra("bigint"));
  await expect(rows(page)).toHaveText([/テーブル: 相手だけにある/]);
});

test("比べている間に DB の種類を変えたら、比べられないと知らせる", async ({ workspace, page }) => {
  await workspace.open(serializeModel(emptyModel("x")));
  await compareWithPast(page, "開いたとき");
  await expect(panel(page)).toContainText("変えたところはありません。");
  await button(page, "モデルの設定").click();
  await page.getByRole("dialog").getByLabel("DB の種類").selectOption({ label: "MySQL" });
  await page.keyboard.press("Escape");
  await expect(panel(page).getByRole("alert")).toContainText("DB の種類が変わったので、比べられません");
  await expect(rows(page)).toHaveCount(0);
});

test("読めない記録は、そのことを知らせ、書き換えない", async ({ workspace, page }) => {
  const reviewed = join(dirname(workspace.path), "shop.kasasagi-reviewed.json");
  await writeFile(reviewed, "{");
  await workspace.open(exampleText);
  await compareWithFile(
    page,
    workspace,
    "b.kasasagi.json",
    changed((m) => renameTable(m, "orders", "x")),
  );
  await expect(panel(page).getByRole("alert")).toContainText("確認済みの記録を読めません");
  await rows(page).first().click();
  await expect(button(page, "確認済みにする")).toHaveCount(0);
  expect(await readFile(reviewed, "utf8")).toBe("{");
});

test("ビューの SELECT 文を、並べて見られる", async ({ workspace, page }) => {
  const views = await readFile("examples/library-views.kasasagi.json", "utf8");
  await workspace.open(views);
  const model = parseModel(views);
  const next = {
    ...model,
    views: model.views.map((v, i) => (i === 0 ? { ...v, sql: ["SELECT 1", "-- <b>"] } : v)),
  };
  await compareWithFile(page, workspace, "b.kasasagi.json", serializeModel(next));
  await rows(page).filter({ hasText: "SELECT 文" }).click();
  await button(page, "並べて見る").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("モデルの SELECT 文")).toHaveValue(model.views[0]?.sql.join("\n") ?? "");
  await expect(dialog.getByLabel("相手の SELECT 文")).toHaveValue("SELECT 1\n-- <b>");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
});

test("ほかで保存されたときは、違いを見てから選べる。見たあとに変わったら、上書きしない", async ({
  workspace,
  page,
}) => {
  await workspace.open(exampleText);
  await rename(page, workspace, "orders", "purchases");
  await writeFile(workspace.path, exampleText.replace("注文日時", "受注日時"));
  await page.keyboard.press("Control+s");
  const dialog = page.getByRole("dialog", { name: "ファイルが他で変更されています" });
  // こちらで行った改名は、改名と出る
  await expect(dialog.getByRole("option")).toHaveCount(2);
  await expect(dialog.getByRole("option").nth(0)).toHaveText(
    "↔テーブル: 名前が違います: こちら purchases、ファイル orders",
  );
  await expect(dialog.getByRole("option").nth(1)).toContainText("受注日時");
  await expect(dialog.getByRole("button", { name: /取り入れ|確認済み/ })).toHaveCount(0);

  await writeFile(workspace.path, exampleText.replace("注文日時", "発注日時"));
  await dialog.getByRole("button", { name: "上書きする" }).click();
  await expect(dialog).toContainText("もう一度確かめてください");
  await expect(dialog.getByRole("option").nth(1)).toContainText("発注日時");
  expect(await workspace.read()).toContain("発注日時");
  await dialog.getByRole("button", { name: "上書きする" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  expect(await workspace.read()).toContain('"purchases"');
});

test("上書きできなかっただけのときは、ほかで変更されたとは言わない", async ({ workspace, page }) => {
  const saving = await interceptLater(page, "PUT", /\/api\/models\/[^/]+\/model$/);
  await workspace.open(exampleText);
  await rename(page, workspace, "orders", "purchases");
  await writeFile(workspace.path, exampleText.replace("注文日時", "受注日時"));
  await page.keyboard.press("Control+s");
  const dialog = page.getByRole("dialog", { name: "ファイルが他で変更されています" });
  await expect(dialog.getByRole("option")).toHaveCount(2);
  saving.start((route) => route.fulfill({ status: 400, json: { error: "書けない場所です" } }));
  await dialog.getByRole("button", { name: "上書きする" }).click();
  await saving.caught();
  await expect(page.getByText(/保存できませんでした/)).toBeAttached();
  await expect(dialog).not.toContainText("もう一度確かめてください");
});

test("読んでいる途中で閉じたら、読み終えても開かない", async ({ workspace, page }) => {
  let answer = () => {};
  const hold = () =>
    new Promise<void>((resolve) => {
      answer = resolve;
    });
  let waiting = hold();
  await page.route("**/api/import", async (route) => {
    await waiting;
    await route.fulfill({ json: { model: parseModel(exampleText), skipped: [] } });
  });
  // 仕掛けがすぐに効くよう、開く前に仕掛ける
  await workspace.open(exampleText);
  const choose = async () => {
    await button(page, "比べる").click();
    await page.getByRole("radio", { name: /^DB/ }).check();
    await page.getByRole("dialog").getByRole("button", { name: "比べる" }).click();
  };
  const finish = async () => {
    const done = page.waitForResponse("**/api/import");
    answer();
    await done;
    await page.waitForTimeout(300);
  };
  await choose();
  await page.keyboard.press("Escape");
  await finish();
  await expect(panel(page)).toHaveCount(0);

  waiting = Promise.resolve();
  await choose();
  await expect(panel(page)).toContainText("違い 0");
  waiting = hold();
  await button(page, "読み直す").click();
  await expect(button(page, "読んでいます…")).toBeDisabled();
  await button(page, "比べた結果を閉じる").click();
  await finish();
  await expect(panel(page)).toHaveCount(0);
});

test("ほかで壊されたファイルでは、違いを出せない理由を示す", async ({ workspace, page }) => {
  await workspace.open(exampleText);
  await rename(page, workspace, "orders", "purchases");
  await writeFile(workspace.path, exampleText.replace('"bigint"', "1"));
  await page.keyboard.press("Control+s");
  const dialog = page.getByRole("dialog", { name: "ファイルが他で変更されています" });
  await expect(dialog.getByRole("alert")).toContainText("違いを出せません");
  await expect(dialog.getByRole("option")).toHaveCount(0);
});

test("前の自分とほかで保存された内容との比較には、取り入れるための部品を置かない", async ({
  workspace,
  page,
}) => {
  await workspace.open(exampleText);
  await rename(page, workspace, "orders", "purchases");
  for (const kind of ["開いたとき", "最後に保存"] as const) {
    await compareWithPast(page, kind);
    await rows(page).first().click();
    await expect(detail(page)).toBeVisible();
    await page.keyboard.press("Space");
    await expect(page.getByText("取り入れ")).toHaveCount(0);
    await expect(rows(page).first()).not.toHaveAttribute("aria-checked");
    await expect(panel(page).locator(".check, button:disabled")).toHaveCount(0);
  }
  await writeFile(
    workspace.path,
    changed((m) => renameTable(m, "customers", "x")),
  );
  await page.keyboard.press("Control+s");
  const dialog = page.getByRole("dialog", { name: "ファイルが他で変更されています" });
  await dialog.getByRole("option").first().click();
  await page.keyboard.press("Space");
  await expect(dialog.getByRole("region", { name: "選んだ違い" })).toBeVisible();
  await expect(dialog.getByText("取り入れ")).toHaveCount(0);
  await expect(dialog.locator(".check")).toHaveCount(0);
});
