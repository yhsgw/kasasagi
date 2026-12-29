// 配置の書かれていないテーブルの場所。反映したとき、開き直したとき、選んで取り入れたときでそろえる。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { adopt } from "../../src/core/compare/adopt.ts";
import { choose, planOf } from "../../src/core/compare/choose.ts";
import { compareWith, judge, NO_RENAMES, type Other } from "../../src/core/compare/evaluate.ts";
import { moveTables } from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { tableSize } from "../../src/core/geometry.ts";
import { autoLayout, placeAdded } from "../../src/core/layout.ts";
import { itemsOf, type Model } from "../../src/core/model.ts";
import { bring } from "../../src/core/outside.ts";
import { generateModel, withViews } from "../generate.ts";

const example = (name: string) => parseModel(readFileSync(`examples/${name}.kasasagi.json`, "utf8"));
const library = example("library");
const read = (m: Model) => parseModel(serializeModel(m));
const opened = (file: Model) => placeAdded(read(file));

/** 例の図には、もとから近すぎるものがあるので、新しく重なったものだけを調べる */
const before = overlaps(library);

/** 外で足したもの。配置は書かない。parent は参照先、view は元にするもの */
interface Added {
  name: string;
  parent?: string;
  view?: string;
}
const add = (m: Model, { name, parent, view }: Added): Model => {
  const columns = ["id", "ref_id"].map((c) => ({ name: c, type: "bigint" }));
  if (view !== undefined)
    return { ...m, views: [...m.views, { name, sql: [`SELECT id FROM ${view}`], columns: [] }] };
  const relation = parent && {
    name: `${name}_fkey`,
    parent: { table: parent, columns: ["id"] },
    child: { table: name, columns: ["ref_id"] },
    childCardinality: "0..n" as const,
  };
  return {
    ...m,
    tables: [...m.tables, { name, columns, primaryKey: { columns: ["id"] } }],
    relations: relation ? [...m.relations, relation] : m.relations,
  };
};

function overlaps(m: Model): string[] {
  const boxes = itemsOf(m).map((t) => ({
    name: t.name,
    ...(m.layout[t.name] ?? { x: 0, y: 0 }),
    ...tableSize(m, t, "both"),
  }));
  return boxes.flatMap((a, i) =>
    boxes
      .slice(i + 1)
      .filter(
        (b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height,
      )
      .map((b) => `${a.name} と ${b.name}`),
  );
}

const STEPS: [string, Added[]][] = [
  [
    "同じテーブルを参照する 3 つ",
    [
      { name: "n1", parent: "books" },
      { name: "n2", parent: "books" },
      { name: "n3", parent: "books" },
    ],
  ],
  ["リレーションのない 3 つ", [{ name: "n1" }, { name: "n2" }, { name: "n3" }]],
  ["リレーションのないものと、あるもの", [{ name: "n1" }, { name: "n2", parent: "books" }, { name: "n3" }]],
  [
    "お互いにつながる新しいもの",
    [
      { name: "n1", parent: "books" },
      { name: "n2", parent: "n1" },
      { name: "n3", parent: "n2" },
    ],
  ],
  [
    "図のほかとつながらない、新しいものどうし",
    [{ name: "n1" }, { name: "n2", parent: "n1" }, { name: "n3", parent: "n1" }],
  ],
  [
    "ビュー",
    [
      { name: "n1", parent: "books" },
      { name: "v2", view: "books" },
      { name: "v3", view: "v2" },
      { name: "v4", view: "n1" },
    ],
  ],
];

describe("1 つずつ足して反映する", () => {
  test.each(STEPS)("開き直しても同じ場所で、先に足したものは動かず、重ならない: %s", (_, steps) => {
    let file = library;
    let shown = library;
    for (const step of steps) {
      file = add(file, step);
      const next = bring(shown, shown, read(file)).present;
      expect(next.layout).toMatchObject(shown.layout);
      expect(next.layout[step.name]).toBeDefined();
      expect(opened(file).layout, step.name).toEqual(next.layout);
      expect(overlaps(next)).toEqual(before);
      shown = next;
    }
  });

  test("先に足したものより前に書かれたものは、先に足したものを動かさずに置く", () => {
    const first = add(library, { name: "n2", parent: "books" });
    const shown = bring(library, library, read(first)).present;
    const both = add(first, { name: "n1", parent: "books" });
    const file = { ...both, tables: both.tables.toSorted((a, b) => (a.name < b.name ? -1 : 1)) };
    const next = bring(shown, shown, read(file)).present;
    expect(next.layout).toMatchObject(shown.layout);
    expect(overlaps(next)).toEqual(before);

    // ビューはテーブルのあとに置くので、先にビューを足したときも同じ
    const view = add(library, { name: "v1", view: "books" });
    const viewed = bring(library, library, read(view)).present;
    const after = bring(viewed, viewed, read(add(view, { name: "n1", parent: "books" }))).present;
    expect(after.layout).toMatchObject(viewed.layout);
    expect(overlaps(after)).toEqual(before);
  });

  test("人が動かして、まだ保存していないテーブルにも重ねない", () => {
    const file = read(add(library, { name: "n1", parent: "books" }));
    const spot = bring(library, library, file).present.layout.n1 ?? { x: 0, y: 0 };
    const mine = moveTables(library, { authors: spot });
    const { saved, present } = bring(library, mine, file);
    expect(present.layout.authors).toEqual(spot);
    expect(overlaps(present).filter((pair) => pair.includes("n1"))).toEqual([]);
    // 新しいものの場所は、保存していない編集に数えない
    expect(saved.layout.n1).toEqual(present.layout.n1);
    expect(saved.layout.authors).toEqual(library.layout.authors);
  });
});

test("選んで取り入れたときも、反映したときと同じ場所になる", () => {
  for (const step of [{ name: "n1", parent: "books" }, { name: "n1" }]) {
    const file = read(add(library, step));
    const other: Other = { model: file, skipped: [], theirs: { kind: "file", database: "postgresql" } };
    const found = compareWith(library, other, NO_RENAMES);
    const report = judge({
      mine: library,
      file: "",
      other,
      renames: NO_RENAMES,
      found,
      recorded: new Set(),
      matched: new Set(),
      reviewedFile: "",
      ignore: [],
    });
    const plan = planOf(library, other, NO_RENAMES, found, report);
    const ids = choose(plan, new Set(), [...plan.differences.keys()]);
    const { layout } = adopt(plan, library, ids, placeAdded).model;
    expect(layout.n1).toBeDefined();
    expect(layout).toEqual(bring(library, library, file).present.layout);
  }
});

test("前の図にあったものは、ファイルから位置が消えても、前の場所のままにする", () => {
  const { books: _, ...rest } = library.layout;
  const file = read(add({ ...library, layout: rest }, { name: "n1", parent: "books" }));
  const { layout } = bring(library, library, file).present;
  expect(layout).toMatchObject(library.layout);
  expect(bring(library, library, { ...file, layout: {} }).present.layout).toEqual(layout);
});

test.each<[string, Model]>([
  ["library", library],
  ["ビューのある例", example("library-views")],
  ["60 テーブル", withViews(generateModel(60), 6)],
])("配置が 1 つもなければ全体を自動で並べ、全部あれば何も変えない: %s", (_, m) => {
  expect(placeAdded({ ...m, layout: {} }).layout).toEqual(autoLayout(m));
  const full = { ...m, layout: autoLayout(m) };
  expect(placeAdded(full)).toBe(full);
});

test.each([1, 7, 50, 51, 120])(
  "一部だけ欠けていても、決まっている場所は動かさず、重ならない: %d 件",
  (count) => {
    const m = withViews(generateModel(160), 12);
    const layout = autoLayout(m);
    const names = itemsOf(m).map((t) => t.name);
    const kept = Object.fromEntries(
      Object.entries(layout).filter(([name]) => (names.indexOf(name) * 7) % names.length >= count),
    );
    expect(names.length - Object.keys(kept).length).toBe(count);
    const placed = placeAdded({ ...m, layout: kept });
    expect(placed.layout).toMatchObject(kept);
    expect(overlaps(placed)).toEqual([]);
  },
);
