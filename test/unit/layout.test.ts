import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parseModel } from "../../src/core/file.ts";
import { connect, routePath, tableSize, textWidth, visibleRoute } from "../../src/core/geometry.ts";
import { align, arrange, autoLayout, placeAdded, placeNew } from "../../src/core/layout.ts";
import { emptyModel, itemsOf, type Model, type Table } from "../../src/core/model.ts";
import { generateModel } from "../generate.ts";
import { builtinNamesModel, cyclicModel, trickyModel } from "../samples.ts";

function overlaps(model: Model): string[] {
  const boxes = model.tables.map((t) => {
    const p = model.layout[t.name];
    if (!p) throw new Error(`${t.name} に配置がない`);
    return { name: t.name, ...p, ...tableSize(model, t, "both") };
  });
  const found: string[] = [];
  boxes.forEach((a, i) => {
    for (const b of boxes.slice(i + 1)) {
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) {
        found.push(`${a.name} と ${b.name}`);
      }
    }
  });
  return found;
}

test.each<[string, Model]>([
  ["難しい組み合わせ", trickyModel()],
  ["循環", cyclicModel()],
  ["組み込みと同じ名前", builtinNamesModel()],
  ["100 テーブル", generateModel(100)],
  ["リレーションなし", { ...generateModel(30), relations: [] }],
])("自動配置で、テーブルが重ならない: %s", (_title, model) => {
  expect(overlaps({ ...model, layout: autoLayout(model) })).toEqual([]);
});

/** 1 つの親に、たくさんの子がぶら下がるモデル */
function hubModel(children: number): Model {
  const model = generateModel(children + 1);
  const [parent, ...rest] = model.tables.map((t) => t.name);
  const relations = rest.map((name) => ({
    name: `${name}_fkey`,
    parent: { table: parent as string, columns: ["id"] },
    child: { table: name, columns: ["id"] },
    childCardinality: "0..n" as const,
  }));
  return { ...model, relations };
}

test.each<[string, Model]>([
  ["77 テーブル", generateModel(77)],
  ["1 つの親に 60 の子", hubModel(60)],
  ["300 テーブル", generateModel(300)],
])("大きい図は、画面に近い縦横の比に並べる: %s", (_title, model) => {
  const layout = autoLayout(model);
  const boxes = model.tables.map((t) => ({
    ...(layout[t.name] ?? { x: 0, y: 0 }),
    ...tableSize(model, t, "both"),
  }));
  const width = Math.max(...boxes.map((b) => b.x + b.width)) - Math.min(...boxes.map((b) => b.x));
  const height = Math.max(...boxes.map((b) => b.y + b.height)) - Math.min(...boxes.map((b) => b.y));
  expect(width / height).toBeGreaterThanOrEqual(1);
  expect(width / height).toBeLessThanOrEqual(2);
  expect(overlaps({ ...model, layout })).toEqual([]);
});

/** すべてつながったモデル。親は 1 つが基本で、7 つに 1 つは 2 つ持つ。大きくても、配置はすぐに終わる */
function connectedModel(count: number): Model {
  const name = (i: number) => `t${i}`;
  const columns = [{ name: "id", type: "bigint" }];
  const relations = Array.from({ length: count }, (_, i) => i).flatMap((i) => {
    const parents = i === 0 ? [] : [Math.floor((i - 1) / 3), ...(i % 7 === 0 ? [Math.floor(i * 0.6)] : [])];
    return parents.map((parent) => ({
      name: `${name(i)}_${parent}_fkey`,
      parent: { table: name(parent), columns: ["id"] },
      child: { table: name(i), columns: ["id"] },
      childCardinality: "0..n" as const,
    }));
  });
  const tables = Array.from({ length: count }, (_, i) => ({ name: name(i), columns }));
  return { ...emptyModel("connected"), tables, relations };
}

// 500 テーブル以上のまとまりは、階層の決め方が変わる(layout.ts の QUICK_FROM)
test.each([499, 500])("階層の決め方が変わる境目の前後で、配置は変わらない: %i テーブル", async (count) => {
  const layout = autoLayout(connectedModel(count));
  const lines = Object.entries(layout).map(([name, { x, y }]) => `${name} ${x} ${y}\n`);
  await expect(lines.join("")).toMatchFileSnapshot(`../frozen/diagram/connected-${count}.layout.txt`);
});

// 大きな図を 2 回並べるので、混んだ PC では 5 秒を超えることがある。速さを確かめるテストではない
test.each<[string, Model]>([
  ["500 テーブル", connectedModel(500)],
  ["1000 テーブル", connectedModel(1000)],
  ["1 つの親に 600 の子", hubModel(600)],
])(
  "大きなまとまりでも、親を左、子を右に、重ねずに置き、何度並べても同じになる: %s",
  { timeout: 30_000 },
  (_title, model) => {
    const layout = autoLayout(model);
    expect(overlaps({ ...model, layout })).toEqual([]);
    const tables = new Map(model.tables.map((t) => [t.name, t]));
    const reversed = model.relations.filter(({ parent, child }) => {
      const [from, to] = [layout[parent.table], layout[child.table]];
      if (!from || !to) throw new Error("配置がない");
      return from.x + tableSize(model, tables.get(parent.table) as Table, "both").width > to.x;
    });
    expect(reversed).toEqual([]);
    expect(autoLayout(structuredClone(model))).toEqual(layout);
  },
);

test("新しいテーブルは、選んだテーブルの右、下、近くの空いた場所の順に置く", () => {
  const model = generateModel(1);
  const at = (layout: Model["layout"], count: number): Model => ({ ...generateModel(count), layout });
  const near = "table_00000";
  const { width, height } = tableSize(model, model.tables[0] as Table, "both");
  const right = placeNew(at({ [near]: { x: 0, y: 0 } }, 1), near, { x: 0, y: 0 });
  expect(right.y).toBe(0);
  expect(right.x).toBeGreaterThanOrEqual(width + 40);
  const below = placeNew(at({ [near]: { x: 0, y: 0 }, table_00001: right }, 2), near, { x: 0, y: 0 });
  expect(below.x).toBe(0);
  expect(below.y).toBeGreaterThanOrEqual(height + 40);
  const other = placeNew(at({ [near]: { x: 0, y: 0 }, table_00001: right, table_00002: below }, 3), near, {
    x: 0,
    y: 0,
  });
  expect([right, below]).not.toContainEqual(other);
  // 何も選んでいなければ、指定した場所の近く
  expect(placeNew(emptyModel("x"), undefined, { x: 12, y: 34 })).toEqual({ x: 12, y: 34 });
});

test("一部だけの並べ直しは、ほかのテーブルを動かさず、重ねない", () => {
  const model = generateModel(20);
  const names = ["table_00005", "table_00006", "table_00012"];
  const result = arrange(model, names);
  for (const t of model.tables) {
    if (!names.includes(t.name)) expect(result.layout[t.name]).toEqual(model.layout[t.name]);
  }
  expect(overlaps(result)).toEqual([]);
  expect(arrange(model, []).layout).toEqual(autoLayout(model));
});

test("そろえても重ならず、選んでいないテーブルは動かさない", () => {
  const model = generateModel(9);
  const names = model.tables.slice(0, 5).map((t) => t.name);
  for (const how of ["left", "top", "even"] as const) {
    const { layout } = align(model, names, how);
    const only = { ...model, tables: model.tables.slice(0, 5), layout };
    expect(overlaps(only), how).toEqual([]);
    expect(layout.table_00007).toEqual(model.layout.table_00007);
  }
});

test("親を左、子を右に置く", () => {
  const layout = autoLayout(trickyModel());
  expect(layout.order?.x).toBeLessThan(layout.明細?.x ?? 0);
  expect(layout.明細?.x).toBeLessThan(layout.shipments?.x ?? 0);
});

test("足りない配置だけを補い、決まっている配置は動かさない", () => {
  const model = generateModel(20);
  const kept = { table_00003: { x: -500, y: 40 }, table_00004: { x: 900, y: 40 } };
  const filled = placeAdded({ ...model, layout: { ...kept } });
  expect(filled.layout).toMatchObject(kept);
  expect(overlaps(filled)).toEqual([]);
  expect(placeAdded(filled)).toBe(filled);
  expect(placeAdded(emptyModel("x")).layout).toEqual({});
});

test("線は、近い側面どうしをつなぐ", () => {
  const at = (x: number) => ({ x, y: 0, width: 100, height: 50 });
  expect(connect(at(0), 10, at(300), 20).map((e) => [e.x, e.side])).toEqual([
    [100, 1],
    [300, -1],
  ]);
  expect(connect(at(300), 10, at(0), 20).map((e) => [e.x, e.side])).toEqual([
    [300, -1],
    [100, 1],
  ]);
  const [a, b] = connect(at(0), 10, at(0), 20);
  expect(routePath(a, b)).toBe("M100,10 H128 V20 H100");
});

test("長い線は、見えるところだけを、破線の模様をずらさずに切り出す", () => {
  const a = { x: 0, y: 5, side: 1 as const };
  const b = { x: 4000, y: 3005, side: -1 as const };
  const all = { x: -100, y: -100, width: 9000, height: 9000 };
  expect(visibleRoute(a, b, all)).toBe("M0,5 H2000 M2000,5 V3005 M2000,3005 H4000");
  expect(visibleRoute(a, b, { x: 1003, y: 0, width: 1500, height: 1000 })).toBe(
    "M1000,5 H2000 M2000,5 V1000",
  );
  expect(visibleRoute(b, a, { x: 2503, y: 2500, width: 1000, height: 1000 })).toBe("M3510,3005 H2503");
  expect(visibleRoute(a, b, { x: 5000, y: 0, width: 100, height: 100 })).toBe("");
});

test("全角の文字は、半角より幅を取る", () => {
  expect(textWidth("顧客")).toBeGreaterThan(textWidth("ab"));
});

test("ビューの種類の文字を変えても、位置と幅が変わらない", async () => {
  const model = parseModel(
    readFileSync(new URL("../../examples/library-views.kasasagi.json", import.meta.url), "utf8"),
  );
  const layout = autoLayout(model);
  const kinds = [undefined, true].map((materialized) => ({
    ...{ name: "a_name_longer_than_columns", sql: [], columns: [] },
    ...(materialized ? { materialized } : {}),
  }));
  const lines = [
    ...itemsOf(model).map((t) => ({ name: t.name, ...layout[t.name], ...tableSize(model, t, "both") })),
    ...kinds.map((v) => ({ materialized: v.materialized, ...tableSize(model, v, "both") })),
  ];
  await expect(`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`).toMatchFileSnapshot(
    "../frozen/diagram/library-views.layout.jsonl",
  );
});
