// 図の上のビュー: 大きさ、自動配置、画像、検索。
import { expect, test } from "vitest";
import { shownColumns, tableSize } from "../../src/core/geometry.ts";
import { arrange, autoLayout, placeAdded, placeNew } from "../../src/core/layout.ts";
import { emptyModel, type Model, type View } from "../../src/core/model.ts";
import { buildIndex, search } from "../../src/core/search.ts";
import { renderSvg } from "../../src/core/svg.ts";
import { viewLinks } from "../../src/core/views.ts";
import { translator } from "../../src/i18n/message.ts";
import { generateModel, withViews } from "../generate.ts";

const id = { name: "id", type: "bigint", notNull: true };

/** 顧客 → 注文 の外部キーと、それを読むビュー 3 つ */
function sales(): Model {
  const views: View[] = [
    {
      name: "active_customers",
      logicalName: "有効な顧客",
      comment: "今も取引のある人",
      sql: ["SELECT id, name FROM customers"],
      columns: [
        { name: "id", type: "bigint" },
        { name: "name", logicalName: "氏名" },
      ],
    },
    {
      name: "customer_sales",
      sql: [
        "SELECT c.id, sum(o.amount) AS total",
        "FROM active_customers c JOIN orders o ON o.customer_id = c.id",
      ],
      columns: [{ name: "id" }, { name: "total", type: "numeric" }],
    },
    {
      name: "monthly",
      materialized: true,
      sql: ["SELECT * FROM orders, orders o2"],
      columns: [{ name: "id" }],
    },
  ];
  return {
    ...emptyModel("販売"),
    tables: [
      { name: "customers", columns: [id, { name: "name", type: "text" }], primaryKey: { columns: ["id"] } },
      {
        name: "orders",
        columns: [id, { name: "customer_id", type: "bigint" }, { name: "amount", type: "numeric" }],
        primaryKey: { columns: ["id"] },
      },
    ],
    views,
    relations: [
      {
        name: "orders_customer_id_fkey",
        parent: { table: "customers", columns: ["id"] },
        child: { table: "orders", columns: ["customer_id"] },
        childCardinality: "0..n",
      },
    ],
  };
}

const boxes = (model: Model) =>
  [...model.tables, ...model.views].map((t) => {
    const p = model.layout[t.name];
    if (!p) throw new Error(`${t.name} に配置がない`);
    return { name: t.name, ...p, ...tableSize(model, t, "both") };
  });

function overlaps(model: Model): string[] {
  const all = boxes(model);
  return all.flatMap((a, i) =>
    all
      .slice(i + 1)
      .filter(
        (b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height,
      )
      .map((b) => `${a.name} と ${b.name}`),
  );
}

test("元のテーブルとビューの組は、何度読んでも 1 つだけ", () => {
  expect(viewLinks(sales())).toEqual([
    { source: "customers", view: "active_customers" },
    { source: "active_customers", view: "customer_sales" },
    { source: "orders", view: "customer_sales" },
    { source: "orders", view: "monthly" },
  ]);
  const self = sales();
  self.views = [{ name: "loop", sql: ["SELECT * FROM loop"], columns: [] }];
  expect(viewLinks(self)).toEqual([{ source: "loop", view: "loop" }]);
});

test("ビューは、元になるものの右に置き、重ねない", () => {
  const model = sales();
  const placed = { ...model, layout: autoLayout(model) };
  expect(overlaps(placed)).toEqual([]);
  const at = new Map(boxes(placed).map((b) => [b.name, b]));
  for (const { source, view } of viewLinks(model)) {
    const [a, b] = [at.get(source), at.get(view)];
    if (!a || !b) throw new Error("配置がない");
    expect(b.x, `${source} → ${view}`).toBeGreaterThanOrEqual(a.x + a.width);
  }
});

test.each([20, 100])("ビューの多いモデルでも、重ならない: %i テーブル", (count) => {
  const model = withViews(generateModel(count), count);
  expect(overlaps({ ...model, layout: autoLayout(model) })).toEqual([]);
});

test("循環するビューや、読めない SELECT 文があっても、並べられる", () => {
  const model = sales();
  model.views = [
    { name: "a", sql: ["SELECT * FROM b"], columns: [] },
    { name: "b", sql: ["SELECT * FROM a"], columns: [] },
    { name: "c", sql: ["SELECT * FROM c"], columns: [] },
    { name: "broken", sql: ["SELECT 'FROM orders"], columns: [] },
    { name: "none", sql: [], columns: [] },
  ];
  expect(overlaps({ ...model, layout: autoLayout(model) })).toEqual([]);
});

test("新しいものの場所と、足りない配置と、一部の並べ直しは、ビューも避ける", () => {
  const model = sales();
  const placed = { ...model, layout: autoLayout(model) };
  const { x, y } = placed.layout.active_customers ?? { x: 0, y: 0 };
  const added = placeNew(placed, undefined, { x, y });
  expect(added).not.toEqual({ x, y });
  expect(placeNew(placed, "monthly", { x: 0, y: 0 }).x).toBeGreaterThan(placed.layout.monthly?.x ?? 0);

  const { monthly: _, ...rest } = placed.layout;
  const filled = placeAdded({ ...placed, layout: rest });
  expect(overlaps(filled)).toEqual([]);
  expect(filled.layout.customers).toEqual(placed.layout.customers);
  expect(placeAdded(filled)).toBe(filled);

  const arranged = arrange(placed, ["orders", "monthly"]);
  expect(overlaps(arranged)).toEqual([]);
  expect(arranged.layout.active_customers).toEqual(placed.layout.active_customers);
});

test("ビューのカラムには主キーも外部キーもないので、「キーだけ」では見出しだけにする", () => {
  const view = sales().views[0] as View;
  expect(shownColumns(view, new Set(), "all")).toBe(view.columns);
  expect(shownColumns(view, new Set(), "keys")).toEqual([]);
  expect(shownColumns(view, new Set(), "names")).toEqual([]);
});

test("画像に、ビューの種類の文字と、元からビューへの線を描く", () => {
  const model = sales();
  const placed = { ...model, layout: autoLayout(model) };
  const { svg } = renderSvg(placed, { mode: "logical", detail: "all", language: "ja" });
  expect(svg.match(/class="table"/g)).toHaveLength(2);
  expect(svg.match(/class="view"/g)).toHaveLength(2);
  expect(svg.match(/class="view materialized"/g)).toHaveLength(1);
  expect(svg.match(/>ビュー</g)).toHaveLength(2);
  expect(svg.match(/>マテリアライズドビュー</g)).toHaveLength(1);
  expect(svg.match(/class="view-line"/g)).toHaveLength(4);
  expect(svg.match(/class="relation"/g)).toHaveLength(1);
  expect(svg).toContain(">有効な顧客<");
  expect(svg).toContain(">氏名<");

  const part = renderSvg(placed, {
    mode: "logical",
    detail: "all",
    language: "ja",
    tables: ["orders", "monthly"],
  }).svg;
  expect(part.match(/class="view-line"/g)).toHaveLength(1);
  // 画面で隠すときと同じく、ビューを除いたモデルを渡せば、テーブルだけになる
  expect(
    renderSvg({ ...placed, views: [] }, { mode: "logical", detail: "all", language: "ja" }).svg,
  ).not.toMatch(/ビュー|"view/);
});

test("ビューとそのカラムも、名前とコメントで見つかる", () => {
  const index = buildIndex(sales());
  const find = (query: string) =>
    search(index, query, []).map((h) => [
      h.column ? `${h.table}.${h.column}` : h.table,
      h.kind && translator("ja")(`term.${h.kind}`),
    ]);
  expect(find("active")).toEqual([["active_customers", "ビュー"]]);
  expect(find("monthly")).toEqual([["monthly", "マテリアライズドビュー"]]);
  expect(find("customers")).toEqual([
    ["customers", undefined],
    ["active_customers", "ビュー"],
  ]);
  expect(find("氏名")).toEqual([["active_customers.name", "ビュー"]]);
  expect(find("取引")).toEqual([["active_customers", "ビュー"]]);
  expect(find("").map(([name]) => name)).toEqual([
    "customers",
    "orders",
    "active_customers",
    "customer_sales",
    "monthly",
  ]);
});
