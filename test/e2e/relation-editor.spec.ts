// リレーションの編集欄。子の件数の説明と、子のカラムの「必須」。
import type { Locator, Page } from "@playwright/test";
import { convertModel } from "../../src/core/convert/index.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Cardinality, Model } from "../../src/core/model.ts";
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { translator } from "../../src/i18n/message.ts";
import { exampleText, expect, test, type Workspace } from "./fixture.ts";
import { composite, openRelation } from "./relations.ts";

const LIMIT =
  "子を 1 件までに限る制約は、モデルにありません。条件付きのインデックスやアプリで守っているなら、このままで構いません。";
const LEAST =
  "「最低 1 件」は、図の上だけの情報です。DDL には出ません。DB から取り込んだリレーションでは、0 件からになります。";

const editor = (page: Page) => page.getByRole("region", { name: "リレーションの編集" });
const cardinality = (page: Page) => page.getByLabel("子の件数", { exact: true });
const required = (page: Page, column: string) =>
  editor(page).getByRole("checkbox", { name: `${column} の必須`, exact: true });
const parents = (page: Page, text: string) =>
  expect(editor(page)).toContainText(`子 1 件に対する親は${text}`);
/** 図の線の、親の側の記号 */
const parentMark = (page: Page, name: string) =>
  page.locator(`[data-relation="${name}"] .end`).first().getAttribute("d");

/** 例のモデルの customer_id に、ユニーク制約を足す */
function unique(): Model {
  const model = parseModel(exampleText);
  const orders = model.tables.find((t) => t.name === "orders");
  if (orders) orders.uniques = [{ name: "orders_customer_id_key", columns: ["customer_id"] }];
  return model;
}

const open = async (workspace: Workspace, page: Page, model: Model, name = "orders_customer_id_fkey") => {
  await workspace.open(serializeModel(model));
  await openRelation(page, name);
};

for (const [title, model, expected] of [
  ["守る制約がないとき", parseModel(exampleText), { "0..1": [LIMIT], "1": [LIMIT, LEAST], "1..n": [LEAST] }],
  ["ユニーク制約があるとき", unique(), { "0..1": [], "1": [LEAST], "1..n": [LEAST] }],
] as const)
  test(`子の件数の説明: ${title}`, async ({ workspace, page }) => {
    await open(workspace, page, model);
    const notes = editor(page).locator(".cardinality-notes p");
    await expect(notes).toHaveCount(0);
    for (const [value, texts] of Object.entries(expected)) {
      await cardinality(page).selectOption(value as Cardinality);
      await expect(notes).toHaveText([...texts]);
      // 読み上げでは、件数を選ぶ欄の説明になる。誤りや警告としては扱わない
      await expect(cardinality(page)).toHaveAccessibleDescription(texts.join(" "));
      await expect(editor(page).getByRole("alert")).toHaveCount(0);
    }
    await cardinality(page).selectOption("0..n");
    await expect(notes).toHaveCount(0);

    // DDL の画面の検査には、何も足さない
    await cardinality(page).selectOption("1");
    await page.getByRole("button", { name: "DDL を作る" }).click();
    await expect(page.getByText("設計の誤りは見つかりませんでした。")).toBeVisible();
    await expect(page.getByRole("dialog")).not.toContainText("件までに限る");
  });

test("BigQuery では、制約がないことの説明を出さない", async ({ workspace, page }) => {
  const model = convertModel(parseModel(exampleText), "bigquery").model;
  await open(workspace, page, model);
  const notes = editor(page).locator(".cardinality-notes p");
  await cardinality(page).selectOption("0..1");
  await expect(cardinality(page)).toHaveValue("0..1");
  await expect(notes).toHaveCount(0);
  await cardinality(page).selectOption("1");
  await expect(notes).toHaveText([LEAST]);
});

test("「必須」を変えると、親の件数、図の線、カラムの編集欄、ファイルが変わり、1 回で戻る", async ({
  workspace,
  page,
}) => {
  const name = "orders_customer_id_fkey";
  await open(workspace, page, parseModel(exampleText));
  await expect(required(page, "customer_id")).toBeChecked();
  await parents(page, "必ず 1 件");
  const one = await parentMark(page, name);

  // キーボードだけで変える
  await required(page, "customer_id").focus();
  await page.keyboard.press("Space");
  await expect(required(page, "customer_id")).not.toBeChecked();
  await expect(required(page, "customer_id")).toBeFocused();
  await parents(page, "0 または 1 件");
  expect(await parentMark(page, name)).not.toBe(one);

  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  // 元に戻すと、変わったテーブルの編集欄が開く。そこでも同じ項目が戻っている
  const inTable = page.getByRole("region", { name: "テーブルの編集" });
  const same = inTable.getByRole("checkbox", { name: "customer_id の必須", exact: true });
  await expect(same).toBeChecked();
  await expect(page.getByTestId("status")).toHaveText("保存済み");
  await expect.poll(() => parentMark(page, name)).toBe(one);
  await openRelation(page, name);
  await expect(required(page, "customer_id")).toBeChecked();
  await parents(page, "必ず 1 件");

  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await expect(same).not.toBeChecked();
  await workspace.save();
  const saved = parseModel(await workspace.read());
  const orders = saved.tables.find((t) => t.name === "orders");
  expect(orders?.columns.find((c) => c.name === "customer_id")).not.toHaveProperty("notNull");
});

test("主キーのカラムは変えられず、ほかの外部キーでも使うカラムには、その名前が出る", async ({
  workspace,
  page,
}) => {
  await open(workspace, page, composite(parseModel(exampleText)), "shipments_order_fkey");
  const key = required(page, "order_id");
  await expect(key).toBeChecked();
  await expect(key).toBeDisabled();
  await expect(key).toHaveAccessibleDescription(
    "主キーのカラムなので、いつも必須です。 ほかの外部キーでも使っています: shipments_order_only_fkey",
  );

  const shared = required(page, "customer_id");
  await expect(shared).toBeEnabled();
  await expect(shared).not.toBeChecked();
  await expect(shared).toHaveAccessibleDescription(
    "ほかの外部キーでも使っています: shipments_customer_id_fkey",
  );
  // 複合の外部キーでは、1 つでも必須でなければ、親のない子がありうる
  await parents(page, "0 または 1 件");
  await shared.check();
  await parents(page, "必ず 1 件");

  // もう片方の外部キーでも、同じカラムが変わっている
  await openRelation(page, "shipments_customer_id_fkey");
  await expect(required(page, "customer_id")).toBeChecked();
  await expect(required(page, "customer_id")).toHaveAccessibleDescription(
    "ほかの外部キーでも使っています: shipments_order_fkey",
  );
});

/** 名前を、DB で使える長さいっぱいまで長くする */
function longNames(model: Model): Model {
  let text = serializeModel(model);
  const long = (name: string) => `${name}_${"x".repeat(62 - name.length)}`;
  for (const name of ["customer_id", "order_id", "shipments", "orders", "customers"])
    text = text.replaceAll(`"${name}"`, `"${long(name)}"`);
  for (const r of model.relations) text = text.replaceAll(`"${r.name}"`, `"${long(r.name)}"`);
  return parseModel(text);
}

for (const language of LANGUAGES)
  test(`狭い幅、長い名前、幅の広いフォントでも、はみ出さない(${language})`, async ({ workspace, page }) => {
    const t = translator(language);
    const model = longNames(composite(parseModel(exampleText)));
    const relation = model.relations.find((r) => r.child.columns.length === 2);
    if (!relation) throw new Error("複合の外部キーがない");
    relation.childCardinality = "1";
    await workspace.open(serializeModel(model));
    await page.evaluate((l) => localStorage.setItem("kasasagi.lang", l), language);
    await page.reload();
    await openRelation(page, relation.name);
    const section = page.getByRole("region", { name: t("relationship.label") });
    await expect(section.locator(".cardinality-notes p")).toHaveCount(2);

    for (const width of [1280, 1024, 700])
      for (const spacing of ["normal", "2px"]) {
        await page.setViewportSize({ width, height: 800 });
        // 文字の間をあけて、幅の広いフォントの代わりにする
        const wide = await section.evaluate((e: HTMLElement, value) => {
          e.style.letterSpacing = value;
          const body = e.querySelector(".editor-body") as HTMLElement;
          const room = body.getBoundingClientRect();
          return [...body.querySelectorAll<HTMLElement>("*")]
            .filter((x) => x.checkVisibility())
            .filter((x) => {
              const box = x.getBoundingClientRect();
              const cut = getComputedStyle(x).display !== "inline" && x.scrollWidth > x.clientWidth + 1;
              return box.left < room.left - 1 || box.right > room.right + 1 || (cut && x.tagName !== "INPUT");
            })
            .map((x) => `${x.tagName}: ${x.textContent}`);
        }, spacing);
        expect(wide, `幅 ${width}、文字の間 ${spacing}`).toEqual([]);
      }
  });

/** 名前ごとの、折り返した行の数。見出しのテーブル名と、対応表のカラム名 */
const linesOf = (section: Locator, spacing: string): Promise<[string | null, number][]> =>
  section.evaluate((e: HTMLElement, value) => {
    e.style.letterSpacing = value;
    const names = e.querySelectorAll(".relation-columns :is(th button, tbody td:not(:last-child))");
    return [...names].map((x) => {
      const range = document.createRange();
      range.selectNodeContents(x);
      return [x.textContent, new Set([...range.getClientRects()].map((r) => r.top)).size];
    });
  }, spacing);

for (const language of LANGUAGES)
  test(`ほかの外部キーの名前が多くて幅が足りなくても、ふつうの長さの名前は折れない(${language})`, async ({
    workspace,
    page,
  }) => {
    const t = translator(language);
    const model = composite(parseModel(exampleText));
    for (let i = 1; i <= 20; i++)
      model.relations.push({
        name: `shipments_customer_history_${i}_fkey`,
        parent: { table: "customers", columns: ["id"] },
        child: { table: "shipments", columns: ["customer_id"] },
        childCardinality: "0..n",
      });
    await workspace.open(serializeModel(model));
    await page.evaluate((l) => localStorage.setItem("kasasagi.lang", l), language);
    await page.reload();
    const section = page.getByRole("region", { name: t("relationship.label") });
    for (const [relation, names] of [
      ["shipments_order_fkey", ["orders", "shipments", "id", "order_id", "customer_id", "customer_id"]],
      // 見出しのテーブル名が、カラム名より長い
      ["shipments_customer_id_fkey", ["customers", "shipments", "id", "customer_id"]],
    ] as const) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await openRelation(page, relation);
      await expect(section.getByText("shipments_customer_history_20_fkey")).toBeVisible();
      for (const width of [1280, 1024, 800, 700])
        for (const spacing of ["normal", "2px"]) {
          await page.setViewportSize({ width, height: 800 });
          const lines = await linesOf(section, spacing);
          expect(lines, `${relation}、幅 ${width}、文字の間 ${spacing}`).toEqual(names.map((n) => [n, 1]));
        }
    }
  });

test("右に余白があれば、とても長いカラム名も折らない", async ({ workspace, page }) => {
  const long = "c".repeat(63);
  await workspace.open(exampleText.replaceAll('"customer_id"', JSON.stringify(long)));
  await openRelation(page, "orders_customer_id_fkey");
  await expect(editor(page).getByText(long).first()).toBeVisible();
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await linesOf(editor(page), "normal"), `幅 ${width}`).toContainEqual([long, 1]);
  }
});
