import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ModelFileError, migrate, parseModel, serializeModel } from "../../src/core/file.ts";
import { jsonSchemaText } from "../../src/core/json-schema.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";

const exampleText = readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8");
const example = () => JSON.parse(exampleText);

function issuesOf(raw: unknown): string {
  try {
    parseModel(typeof raw === "string" ? raw : JSON.stringify(raw));
  } catch (e) {
    if (!(e instanceof ModelFileError)) throw e;
    return [e.message, ...e.issues.map((i) => `${i.path}: ${i.message}`)].join("\n");
  }
  throw new Error("エラーになるはずが、読み込めた");
}

describe("書き出し", () => {
  test.each(["shop", "library"])("例のファイルは、読んで書いても 1 文字も変わらない: %s", (name) => {
    const text = readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8");
    expect(serializeModel(parseModel(text))).toBe(text);
  });

  test("保存形式の説明にある例は examples/shop.kasasagi.json と同じ", () => {
    const doc = readFileSync(new URL("../../docs/file-format.md", import.meta.url), "utf8");
    expect(doc.match(/```json\n([\s\S]*?)```/)?.[1]).toBe(exampleText);
  });

  test("並び順が違っても、同じ内容なら同じ文字列になる", () => {
    const m = example();
    m.tables.reverse();
    m.layout = { orders: m.layout.orders, customers: m.layout.customers };
    expect(serializeModel(parseModel(JSON.stringify(m)))).toBe(exampleText);
  });

  test("既定値は書かない", () => {
    const m = example();
    m.tables[0].columns[0].notNull = false;
    m.tables[1].indexes[0].unique = false;
    m.tables[1].indexes[0].columns[0].order = "asc";
    m.relations[0].onUpdate = "noAction";
    m.relations[0].onDelete = "noAction";
    const text = serializeModel(parseModel(JSON.stringify(m)));
    expect(text).not.toMatch(/false|asc|noAction/);
  });

  test("カラムの順番は保つ", () => {
    const m = example();
    m.tables[1].columns.reverse();
    const back = JSON.parse(serializeModel(parseModel(JSON.stringify(m))));
    expect(back.tables[1].columns.map((c: { name: string }) => c.name)).toEqual([
      "ordered_at",
      "total",
      "customer_id",
      "id",
    ]);
  });

  test("カラムを 1 つ変えると、変わる行は 1 行だけ", () => {
    const m = example();
    m.tables[1].columns[2].comment = "税込み";
    const before = exampleText.split("\n");
    const after = serializeModel(parseModel(JSON.stringify(m))).split("\n");
    expect(after.length).toBe(before.length);
    expect(after.filter((line, i) => line !== before[i])).toHaveLength(1);
  });

  test("空のモデル、記号や改行を含む文字列も往復できる", () => {
    const model: Model = emptyModel("空");
    expect(parseModel(serializeModel(model))).toEqual(model);
    model.tables.push({
      name: 'a "b"\\',
      comment: "1行目\n2行目\t\u2028",
      columns: [{ name: "列", type: "text", default: "'it''s'" }],
    });
    model.layout['a "b"\\'] = { x: -10, y: 0 };
    expect(parseModel(serializeModel(model))).toEqual(model);
  });
});

describe("読み込みで拒否するもの", () => {
  const cases: [string, (m: ReturnType<typeof example>) => void, RegExp][] = [
    ["未知の項目(接続情報など)", (m) => Object.assign(m, { password: "x" }), /password/],
    ["テーブルの重複", (m) => m.tables.push(structuredClone(m.tables[0])), /テーブル「customers」が重複/],
    ["カラムの重複", (m) => m.tables[0].columns.push(m.tables[0].columns[0]), /カラム「id」が重複/],
    ["型とドメインの両方", (m) => Object.assign(m.tables[0].columns[0], { domain: "金額" }), /どちらか一方/],
    ["型もドメインもない", (m) => delete m.tables[0].columns[0].type, /どちらか一方/],
    ["存在しない型ドメイン", (m) => m.domains.pop(), /型ドメイン「金額」がありません/],
    ["主キーの参照切れ", (m) => m.tables[0].primaryKey.columns.push("x"), /主キー: カラム「x」がありません/],
    ["ユニーク制約の参照切れ", (m) => (m.tables[0].uniques[0].columns = ["x"]), /カラム「x」がありません/],
    ["索引の参照切れ", (m) => (m.tables[1].indexes[0].columns[0].name = "x"), /カラム「x」がありません/],
    [
      "リレーション先のテーブルがない",
      (m) => (m.relations[0].parent.table = "x"),
      /テーブル「x」がありません/,
    ],
    ["リレーションのカラム数違い", (m) => m.relations[0].parent.columns.push("email"), /カラム数が違います/],
    ["リレーション名の重複", (m) => m.relations.push(m.relations[0]), /同じ名前のリレーション/],
    ["存在しないテーブルの配置", (m) => (m.layout.x = { x: 0, y: 0 }), /layout: テーブル「x」がありません/],
    ["小数の座標", (m) => (m.layout.orders.x = 0.5), /layout\.orders\.x/],
    ["型への文の混入", (m) => (m.tables[0].columns[0].type = "int; drop table x"), /型に使えない文字/],
    ["名前の中の改行", (m) => (m.tables[0].name = "a\nb"), /制御文字/],
    ["新しい版", (m) => (m.formatVersion = 2), /新しい形式/],
    ["版の番号がない", (m) => delete m.formatVersion, /formatVersion/],
    ["別の形式", (m) => (m.format = "x"), /kasasagi のファイルではありません/],
  ];
  test.each(cases)("%s", (_title, change, expected) => {
    const m = example();
    change(m);
    expect(issuesOf(m)).toMatch(expected);
  });

  test("壊れた JSON", () => {
    expect(issuesOf('{ "format": ')).toMatch(/JSON として読めません/);
    expect(issuesOf("null")).toMatch(/kasasagi のファイルではありません/);
  });

  test("場所が分かるように、番号と名前を示す", () => {
    const m = example();
    m.tables[1].columns[2].notNull = "yes";
    expect(issuesOf(m)).toContain("tables[1](orders).columns[2](total).notNull");
  });
});

describe("古い版からの変換", () => {
  test("1 版ずつ順に変換する", () => {
    const steps = {
      1: (r: Record<string, unknown>) => ({ ...r, a: 1 }),
      2: (r: Record<string, unknown>) => ({ ...r, b: (r.a as number) + 1 }),
    };
    expect(migrate({ formatVersion: 1 }, steps, 3)).toEqual({ formatVersion: 3, a: 1, b: 2 });
  });
  test("変換方法がなければエラー", () => {
    expect(() => migrate({ formatVersion: 1 }, {}, 2)).toThrow(/変換方法/);
  });
});

test("公開している JSON Schema は、今の定義と同じ(違うときは ./dev run npm run schema)", () => {
  expect(readFileSync(new URL("../../schema/kasasagi.schema.json", import.meta.url), "utf8")).toBe(
    jsonSchemaText(),
  );
});
