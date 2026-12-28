import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parseModel } from "../../src/core/file.ts";
import { autoLayout } from "../../src/core/layout.ts";
import type { Model } from "../../src/core/model.ts";
import { renderSvg } from "../../src/core/svg.ts";
import { generateModel } from "../generate.ts";
import { JAPANESE } from "../japanese.ts";
import { trickyModel } from "../samples.ts";

const laidOut = (model: Model): Model => ({ ...model, layout: autoLayout(model) });
const all = { mode: "both", detail: "all", language: "ja" } as const;

test("すべてのテーブルとカラムの名前を含み、同じ内容なら同じ SVG になる", () => {
  const model = laidOut(generateModel(77));
  const { svg } = renderSvg(model, all);
  for (const t of model.tables) expect(svg).toContain(`${t.logicalName} / ${t.name}<`);
  const rows = model.tables.reduce((n, t) => n + t.columns.length, 0);
  expect(svg.match(/class="column"/g)).toHaveLength(rows);
  expect(svg.match(/class="relation"/g)).toHaveLength(model.relations.length);
  expect(renderSvg(structuredClone(model), all).svg).toBe(svg);
});

test("名前の表示と細かさに合わせる", () => {
  const model = laidOut(trickyModel());
  const keys = renderSvg(model, { ...all, mode: "physical", detail: "keys" }).svg;
  const names = renderSvg(model, { ...all, mode: "physical", detail: "names" }).svg;
  const count = (svg: string) => svg.match(/class="column"/g)?.length ?? 0;
  expect(count(keys)).toBeGreaterThan(0);
  expect(count(keys)).toBeLessThan(count(renderSvg(model, all).svg));
  expect(count(names)).toBe(0);
});

test("選んだテーブルと、その間のリレーションだけを書き出す", () => {
  const model = laidOut(generateModel(20));
  const relation = model.relations.find((r) => r.parent.table !== r.child.table);
  if (!relation) throw new Error("リレーションがない");
  const tables = [relation.parent.table, relation.child.table];
  const { svg } = renderSvg(model, { ...all, tables });
  expect(svg.match(/class="table"/g)).toHaveLength(2);
  const between = model.relations.filter(
    (r) => tables.includes(r.parent.table) && tables.includes(r.child.table),
  );
  expect(svg.match(/class="relation"/g)).toHaveLength(between.length);
});

test("名前と日付は、頼んだときだけ入れる", () => {
  const model = laidOut({ ...generateModel(2), name: "販売管理" });
  expect(renderSvg(model, all).svg).not.toContain("販売管理");
  expect(renderSvg(model, { ...all, caption: "販売管理 2026-01-02" }).svg).toContain("販売管理 2026-01-02");
});

test("記号や制御文字を含む名前でも、要素や属性を増やさない", () => {
  const model = generateModel(1);
  const evil = `</text><script>x()</script>"' onload='x()' &lt;]]>\u0000\u000b\ud800`;
  const table = model.tables[0];
  if (!table) throw new Error("テーブルがない");
  const plain = renderSvg(model, all).svg;
  const { svg } = renderSvg(
    {
      ...model,
      tables: [
        {
          ...table,
          logicalName: evil,
          comment: evil,
          columns: table.columns.map((c, i) => (i === 0 ? { ...c, logicalName: evil, comment: evil } : c)),
        },
      ],
    },
    all,
  );
  const tags = (text: string) => text.match(/<[^>]*>/g)?.length;
  expect(tags(svg)).toBe(tags(plain));
  expect(svg).not.toContain("<script");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: XML に書けない文字がないことを確かめる
  expect(svg).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
  expect(svg.isWellFormed()).toBe(true);
  // 図に見えていないコメントは、書き出さない
  expect(svg.split("script").length).toBe(5);
});

test("テーブルがなくても、壊れた SVG にならない", () => {
  const { width, height } = renderSvg({ ...generateModel(1), tables: [], relations: [] }, all);
  expect(Number.isFinite(width) && Number.isFinite(height)).toBe(true);
});

test.each<[string, () => Model]>([
  ["tricky", trickyModel],
  ["generated-20", () => generateModel(20)],
])("ビューのないモデルの配置と画像は、変わらない: %s", async (name, make) => {
  const model = laidOut(make());
  await expect(`${JSON.stringify(model.layout, undefined, 1)}\n`).toMatchFileSnapshot(
    `../frozen/diagram/${name}.layout.json`,
  );
  await expect(renderSvg(model, all).svg).toMatchFileSnapshot(`../frozen/diagram/${name}.svg`);
});

test("英語の画像は、ビューの種類の表示だけが日本語と違う", async () => {
  const model = parseModel(readFileSync("examples/en/library-views.kasasagi.json", "utf8"));
  const [ja, en] = [renderSvg(model, all), renderSvg(model, { ...all, language: "en" })];
  await expect(en.svg).toMatchFileSnapshot("../frozen/diagram/library-views.en.svg");
  expect(en.svg).not.toMatch(JAPANESE);
  expect({ width: en.width, height: en.height }).toEqual({ width: ja.width, height: ja.height });
  const lines = (svg: string) => svg.replaceAll(">", ">\n").split("\n");
  const [a, b] = [lines(ja.svg), lines(en.svg)];
  expect(b).toHaveLength(a.length);
  expect(new Set(b.filter((line, i) => line !== a[i]))).toEqual(
    new Set(["View</text>", "Materialized view</text>"]),
  );
});
