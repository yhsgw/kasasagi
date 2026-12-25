import { expect, test } from "vitest";
import { connect, routePath, tableSize, textWidth } from "../../src/core/geometry.ts";
import { autoLayout, fillLayout } from "../../src/core/layout.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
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

test("親を左、子を右に置く", () => {
  const layout = autoLayout(trickyModel());
  expect(layout.order?.x).toBeLessThan(layout.明細?.x ?? 0);
  expect(layout.明細?.x).toBeLessThan(layout.shipments?.x ?? 0);
});

test("足りない配置だけを補い、決まっている配置は動かさない", () => {
  const model = generateModel(20);
  const kept = { table_00003: { x: -500, y: 40 }, table_00004: { x: 900, y: 40 } };
  const filled = fillLayout({ ...model, layout: { ...kept } });
  expect(filled.layout).toMatchObject(kept);
  expect(overlaps(filled)).toEqual([]);
  expect(fillLayout(filled)).toBe(filled);
  expect(fillLayout(emptyModel("x")).layout).toEqual({});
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

test("全角の文字は、半角より幅を取る", () => {
  expect(textWidth("顧客")).toBeGreaterThan(textWidth("ab"));
});
