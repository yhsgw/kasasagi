import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ModelFileError, parseModel, serializeModel } from "../../src/core/file.ts";
import { JSON_SCHEMA_PATHS, jsonSchemaText } from "../../src/core/json-schema.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { JAPANESE } from "../japanese.ts";
import { say } from "../texts.ts";

const exampleText = readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8");
const example = () => JSON.parse(exampleText);

function issuesOf(raw: unknown): string {
  try {
    parseModel(typeof raw === "string" ? raw : JSON.stringify(raw));
  } catch (e) {
    if (!(e instanceof ModelFileError)) throw e;
    return [e.message, ...e.issues.map((i) => `${say(i.path)}: ${say(i.message)}`)].join("\n");
  }
  throw new Error("エラーになるはずが、読み込めた");
}

describe("書き出し", () => {
  test.each(["shop", "library", "library-views", "en/shop", "en/library-views"])(
    "例のファイルは、読んで書いても 1 文字も変わらない: %s",
    (name) => {
      const text = readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8");
      expect(serializeModel(parseModel(text))).toBe(text);
    },
  );

  test.each([
    ["docs/file-format.md", "examples/shop.kasasagi.json"],
    ["docs/en/file-format.md", "examples/en/shop.kasasagi.json"],
  ])("保存形式の説明にある例は、例のファイルと同じ: %s", (path, example) => {
    const read = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
    expect(read(path).match(/```json\n([\s\S]*?)```/)?.[1]).toBe(read(example));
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
    ["新しい版", (m) => (m.formatVersion = 4), /新しい形式/],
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

describe("DB の種類と、形式の版", () => {
  const model = (more: object) =>
    JSON.stringify({
      format: "kasasagi",
      formatVersion: 2,
      name: "x",
      database: "mysql",
      tables: [],
      ...more,
    });

  test("PostgreSQL のファイルは版 1 のまま、ほかの DB は版 2 で書く", () => {
    expect(emptyModel("x").formatVersion).toBe(1);
    expect(serializeModel(emptyModel("x", "mysql"))).toMatch(
      /"formatVersion": 2,\n {2}"name": "x",\n {2}"database": "mysql",\n {2}"tables"/,
    );
  });
  test("データベース名は省ける。書いたものは残る", () => {
    expect(parseModel(model({})).schema).toBeUndefined();
    expect(serializeModel(parseModel(model({ schema: "shop" })))).toContain('"schema": "shop"');
  });
  test("版と DB の種類が合わなければ、直し方を示す", () => {
    expect(issuesOf(model({ formatVersion: 1 }))).toMatch(/"mysql" のファイルでは、formatVersion に 2/);
    expect(issuesOf({ ...example(), formatVersion: 2 })).toMatch(
      /"postgresql" のファイルでは、formatVersion に 1/,
    );
  });
  test("知らない DB の種類は、使える値を示す", () => {
    expect(issuesOf(model({ database: "other" }))).toMatch(
      /database: .*"postgresql"、"mysql"、"mariadb"、"sqlite"、"bigquery"/,
    );
  });
  test("使える型の文字と自動採番の種類は、DB によって違う", () => {
    const column = (more: object) =>
      model({ tables: [{ name: "t", columns: [{ name: "c", type: "int", ...more }] }] });
    parseModel(column({ type: "enum('a','b c')", identity: undefined }));
    expect(issuesOf(column({ type: "enum('a;b')" }))).toMatch(/型に使えない文字/);
    expect(issuesOf(column({ type: "int'" }))).toMatch(/型に使えない文字/);
    expect(issuesOf(column({ identity: "always" }))).toMatch(/identity/);
  });
});

describe("公開している JSON Schema", () => {
  const written = (language: "ja" | "en") =>
    readFileSync(new URL(`../../${JSON_SCHEMA_PATHS[language]}`, import.meta.url), "utf8");

  test.each(["ja", "en"] as const)("今の定義と同じ(違うときは ./dev run npm run schema): %s", (language) => {
    expect(written(language)).toBe(jsonSchemaText(language));
  });

  test("日本語のファイルの名前は変えない。エディタなどの設定から参照されている", () => {
    expect(JSON_SCHEMA_PATHS.ja).toBe("schema/kasasagi.schema.json");
  });

  test("日本語と英語で違うのは、説明とタイトルだけ", () => {
    const texts = { ja: [] as string[], en: [] as string[] };
    const rest = (language: "ja" | "en") =>
      JSON.stringify(
        JSON.parse(written(language), (key, value) => {
          if ((key !== "description" && key !== "title") || typeof value !== "string") return value;
          texts[language].push(value);
          return "";
        }),
      );
    // 説明のある場所と並び順も含めて比べる
    expect(rest("en")).toBe(rest("ja"));
    expect(texts.ja.length).toBeGreaterThan(100);
    expect(texts.ja.filter((t) => !JAPANESE.test(t))).toEqual([]);
    expect(texts.en.filter((t) => t === "" || JAPANESE.test(t))).toEqual([]);
  });
});
