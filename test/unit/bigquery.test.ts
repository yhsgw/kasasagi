// BigQuery の DDL、検査、型、bq show の JSON の読み取り。
// 本物の BigQuery では流せないので、公式の文書にある書き方と決まりを確かめる。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { modelFromDefinition, parseDefinition, splitJson } from "../../src/core/dialects/bigquery/catalog.ts";
import { ident } from "../../src/core/dialects/bigquery/ddl.ts";
import {
  parsePartition,
  partitionExamples,
  withPartitionColumn,
} from "../../src/core/dialects/bigquery/partition.ts";
import { canonicalType, typeError, typeProblem } from "../../src/core/dialects/bigquery/types.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import * as edit from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model, resolveType } from "../../src/core/model.ts";
import { ACCEPTED, forBigQuery, REJECTED, trickyBigQuery } from "../bigquery-samples.ts";
import { differencesFrom } from "../compare-samples.ts";
import { generateModel } from "../generate.ts";
import { written } from "../notes.ts";
import { checkDesign } from "../texts.ts";
import { bigqueryViews } from "../view-samples.ts";

const example = (name: string) =>
  forBigQuery(
    parseModel(readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8")),
  );
const file = (name: string) => `../frozen/bigquery/${name}`;
const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");
const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/bigquery/${name}`, import.meta.url), "utf8");

test.each<[string, () => Model]>([
  ["shop", () => example("shop")],
  ["tricky", trickyBigQuery],
])("DDL と保存するファイル: %s", async (name, model) => {
  await expect(generateDdl(model())).toMatchFileSnapshot(file(`${name}.sql`));
  const text = serializeModel(model());
  await expect(text).toMatchFileSnapshot(file(`${name}.kasasagi.json`));
  expect(serializeModel(parseModel(text))).toBe(text);
});

test("公式の文書の例と同じ形の DDL を作る", () => {
  const model: Model = {
    ...emptyModel("x", "bigquery"),
    schema: "mydataset",
    tables: [
      {
        name: "newtable",
        columns: [
          { name: "x", type: "INT64", logicalName: "An optional INTEGER field" },
          { name: "y", type: "STRUCT<a ARRAY<STRING>, b BOOL>" },
        ],
        partitionBy: "_PARTITIONDATE",
        logicalName: "a table that expires in 2025",
      },
      {
        name: "pk_table",
        columns: ["x", "y"].map((name) => ({ name, type: "INT64" })),
        primaryKey: { columns: ["x", "y"] },
      },
      { name: "fk_table", columns: ["u", "v"].map((name) => ({ name, type: "INT64" })) },
    ],
    relations: [
      {
        name: "my_fk_name",
        parent: { table: "pk_table", columns: ["x", "y"] },
        child: { table: "fk_table", columns: ["u", "v"] },
        childCardinality: "0..n",
      },
    ],
  };
  expect(errors(model)).toEqual([]);
  expect(generateDdl(model).split("\n\n").slice(1)).toEqual([
    "CREATE TABLE mydataset.fk_table (\n    u INT64,\n    v INT64\n);",
    'CREATE TABLE mydataset.newtable (\n    x INT64 OPTIONS(description="An optional INTEGER field"),\n    y STRUCT<a ARRAY<STRING>, b BOOL>\n)\nPARTITION BY _PARTITIONDATE\nOPTIONS(description="a table that expires in 2025");',
    "CREATE TABLE mydataset.pk_table (\n    x INT64 NOT NULL,\n    y INT64 NOT NULL,\n    PRIMARY KEY (x, y) NOT ENFORCED\n);",
    "ALTER TABLE mydataset.fk_table ADD CONSTRAINT my_fk_name FOREIGN KEY (u, v) REFERENCES mydataset.pk_table (x, y) NOT ENFORCED;\n",
  ]);
});

test("見本の設計に誤りはない", () => {
  for (const model of [example("shop"), trickyBigQuery(), forBigQuery(generateModel(100))]) {
    expect(errors(model).filter((i) => !/同じテーブル/.test(i.message))).toEqual([]);
  }
});

test("設計の検査", async () => {
  const check = (part: Partial<Model>) => checkDesign({ ...emptyModel("x", "bigquery"), ...part });
  for (const [title, part] of REJECTED) {
    expect(check(part).filter((i) => i.severity === "error").length, title).toBeGreaterThan(0);
  }
  for (const [title, part] of ACCEPTED) {
    expect(
      check(part).filter((i) => i.severity === "error"),
      title,
    ).toEqual([]);
  }
  const lines = [...REJECTED, ...ACCEPTED].map(([title, part]) => JSON.stringify([title, ...check(part)]));
  await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(file("check.jsonl"));
});

test("書けないものは、DDL に含めない", () => {
  const model = {
    ...emptyModel("x", "bigquery"),
    ...Object.fromEntries(ACCEPTED.flatMap(([, p]) => Object.entries(p))),
  };
  for (const [, part] of ACCEPTED) {
    expect(generateDdl({ ...model, ...part })).not.toMatch(/UNIQUE|INDEX|CONSTRAINT/);
  }
});

describe("型", () => {
  test("書き方の違いと別名をそろえる", () => {
    expect(
      [
        "integer",
        "decimal ( 10 , 0 )",
        "bigdecimal(38,38)",
        "array< struct< A int , b string(5) not null > not null >",
        "range<date>",
      ].map(canonicalType),
    ).toEqual([
      "INT64",
      "NUMERIC(10)",
      "BIGNUMERIC(38, 38)",
      "ARRAY<STRUCT<A INT64, b STRING(5) NOT NULL>>",
      "RANGE<DATE>",
    ]);
  });
  test("誤りを見つける", () => {
    const wrong = [
      ...[
        "FLOAT",
        "TEXT",
        "INT64(3)",
        "STRING(0)",
        "STRING(1, 2)",
        "NUMERIC(30)",
        "NUMERIC(5, 10)",
        "NUMERIC(3, 5)",
      ],
      ...[
        "ARRAY",
        "ARRAY<ARRAY<INT64>>",
        "ARRAY<INT64",
        "STRUCT<>",
        "STRUCT<INT64>",
        "STRUCT<INT64, STRING>",
      ],
      ...["STRUCT<a INT64, A STRING>", "STRUCT<a ARRAY<INT64> NOT NULL>", "RANGE<INT64>", "INT64 STRING"],
      `${"STRUCT<a ".repeat(16)}INT64${">".repeat(16)}`,
    ];
    expect(wrong.filter((t) => typeError(t) === undefined)).toEqual([]);
    expect(typeError(`${"STRUCT<a ".repeat(15)}INT64${">".repeat(15)}`)).toBeUndefined();
  });
  test("SQL に混ぜられる文字を断る", () => {
    const bad = [
      "INT64; DROP TABLE x",
      "INT64 -- x",
      "INT64 /* x",
      '"x"',
      "INT64\n",
      "STRING OPTIONS(a='b')",
    ];
    expect(bad.filter((t) => typeProblem(t) === undefined)).toEqual([]);
  });
});

describe("パーティションの式", () => {
  test("使える形だけを読み、カラムの名前を書き換える", () => {
    const forms: [string, string | undefined, string][] = [
      ["d", "d", "`日 付`"],
      ["DATE(d)", "d", "DATE(`日 付`)"],
      ["date_trunc( `d` , month )", "d", "date_trunc( `日 付` , month )"],
      ["RANGE_BUCKET(d, GENERATE_ARRAY(-5, 100))", "d", "RANGE_BUCKET(`日 付`, GENERATE_ARRAY(-5, 100))"],
      ["DATE(_PARTITIONTIME)", undefined, ""],
      ["TIMESTAMP_TRUNC(_PARTITIONTIME, HOUR)", undefined, ""],
    ];
    for (const [expression, column, renamed] of forms) {
      expect(parsePartition(expression), expression).toBeDefined();
      expect(parsePartition(expression)?.column, expression).toBe(column);
      if (column) expect(withPartitionColumn(expression, "日 付")).toBe(renamed);
    }
    const wrong = [
      "_PARTITIONTIME",
      "DATE(d); DROP TABLE x",
      "DATE_TRUNC(d, DAY)",
      "TIMESTAMP_TRUNC(d, WEEK)",
      "a, b",
      "",
    ];
    expect(wrong.filter((e) => parsePartition(e))).toEqual([]);
  });
  test("案は、どれも検査を通る", () => {
    const columns = ["DATE", "TIMESTAMP", "DATETIME", "INT64", "STRING"].map((type) => ({
      name: `a ${type}`,
      type,
    }));
    const examples = partitionExamples(columns);
    expect(examples).toHaveLength(8);
    for (const partitionBy of examples) {
      expect(
        errors({ ...emptyModel("x", "bigquery"), tables: [{ name: "t", columns, partitionBy }] }),
        partitionBy,
      ).toEqual([]);
    }
  });
});

test("カラムの改名と削除を、パーティションとクラスタリングにも反映する", () => {
  const table = (m: Model) => m.tables.find((t) => t.name === "order");
  let model = edit.renameColumn(trickyBigQuery(), "order", "ordered_at", "注文 日時");
  model = edit.renameColumn(model, "order", "region", "area");
  expect(table(model)).toMatchObject({
    partitionBy: "TIMESTAMP_TRUNC(`注文 日時`, MONTH)",
    clusterBy: ["area", "select"],
  });
  model = edit.deleteColumn(edit.deleteColumn(model, "order", "注文 日時"), "order", "area");
  expect(table(model)?.partitionBy).toBeUndefined();
  expect(table(model)?.clusterBy).toEqual(["select"]);
  expect(table(edit.deleteColumn(model, "order", "select"))?.clusterBy).toBeUndefined();
  expect(parseModel(serializeModel(model)).tables).toHaveLength(4);
});

test("パーティションとクラスタリングを決める", () => {
  const model = trickyBigQuery();
  expect(() => edit.updateStorage(model, "logs", { partitionBy: "NOW()" })).toThrow(/使えない形/);
  expect(() => edit.updateStorage(model, "order", { clusterBy: ["ない"] })).toThrow(/ありません/);
  expect(() =>
    edit.updateStorage(model, "order", {
      clusterBy: model.tables[0]?.columns.slice(0, 5).map((c) => c.name) ?? [],
    }),
  ).toThrow(/4 個まで/);
  expect(() => edit.updateStorage(emptyModel("x"), "t", { clusterBy: ["a"] })).toThrow(/決められません/);
});

test("ほかの DB のファイルでは、パーティションを書けない", () => {
  const raw = { ...emptyModel("x", "mysql"), tables: [{ name: "t", columns: [], partitionBy: "a" }] };
  expect(() => parseModel(JSON.stringify(raw))).toThrow(/誤り/);
});

test("識別子は、必要なときだけ引用符で囲む", () => {
  expect(["orders", "Order_1", "ORDER", "顧客", "a-b", "a`b\\"].map(ident)).toEqual([
    ...["orders", "Order_1", "`ORDER`", "`顧客`", "`a-b`", "`a\\`b\\\\`"],
  ]);
});

/** bq show が書き出す形 */
function toApi(model: Model): string {
  const reference = (tableId: string) => ({ projectId: "p", datasetId: model.schema ?? "d", tableId });
  const describe = (x: { logicalName?: string | undefined; comment?: string | undefined }) =>
    x.comment === undefined ? x.logicalName : `${x.logicalName ?? ""}\n${x.comment}`;
  const partition = (expression: string | undefined) => {
    const range = expression?.match(/^RANGE_BUCKET\((\w+), GENERATE_ARRAY\((\d+), (\d+), (\d+)\)\)$/);
    if (range)
      return {
        rangePartitioning: { field: range[1], range: { start: range[2], end: range[3], interval: range[4] } },
      };
    if (expression === undefined) return {};
    const type = expression.match(/, (\w+)\)$/)?.[1] ?? "DAY";
    return { timePartitioning: { type, field: parsePartition(expression)?.column } };
  };
  const field = (type: string): Record<string, unknown> => {
    if (type.startsWith("ARRAY<")) return { ...field(type.slice(6, -1)), mode: "REPEATED" };
    if (type.startsWith("RANGE<")) return { type: "RANGE", rangeElementType: { type: type.slice(6, -1) } };
    if (type.startsWith("STRUCT<")) {
      // 見本にある入れ子だけを書く
      const inner = type.includes("sku")
        ? [
            { name: "sku", type: "STRING", mode: "REQUIRED" },
            { name: "qty", type: "INTEGER", mode: "NULLABLE" },
            { name: "単 価", type: "NUMERIC" },
            { name: "opts", type: "RECORD", fields: [{ name: "gift", type: "BOOLEAN" }] },
          ]
        : [];
      return { type: "RECORD", fields: inner };
    }
    const m = type.match(/^(\w+)(?:\((\d+)(?:, (\d+))?\))?$/);
    const base =
      m?.[1] === "INT64"
        ? "INTEGER"
        : m?.[1] === "FLOAT64"
          ? "FLOAT"
          : m?.[1] === "BOOL"
            ? "BOOLEAN"
            : m?.[1];
    if (m?.[2] === undefined) return { type: base };
    return base === "STRING" ? { type: base, maxLength: m[2] } : { type: base, precision: m[2], scale: m[3] };
  };
  return model.tables
    .map((t) =>
      JSON.stringify(
        {
          kind: "bigquery#table",
          type: "TABLE",
          tableReference: reference(t.name),
          description: describe(t),
          schema: {
            fields: t.columns.map((c) => ({
              name: c.name,
              ...(c.notNull || t.primaryKey?.columns.includes(c.name) ? { mode: "REQUIRED" } : {}),
              ...field(canonicalType(resolveType(model, c))),
              description: describe(c),
              defaultValueExpression: c.default,
              ...(c.identity
                ? {
                    generatedColumn: {
                      generatedMode: c.identity === "always" ? "GENERATED_ALWAYS" : "GENERATED_BY_DEFAULT",
                    },
                  }
                : {}),
            })),
          },
          ...partition(t.partitionBy),
          clustering: t.clusterBy && { fields: t.clusterBy },
          tableConstraints: {
            primaryKey: t.primaryKey && { columns: t.primaryKey.columns },
            foreignKeys: model.relations
              .filter((r) => r.child.table === t.name)
              .map((r) => ({
                name: r.name,
                referencedTable: reference(r.parent.table),
                columnReferences: r.child.columns.map((c, i) => ({
                  referencingColumn: c,
                  referencedColumn: r.parent.columns[i],
                })),
              })),
          },
        },
        null,
        2,
      ),
    )
    .join("\n");
}

test.each<[string, () => Model]>([
  ["shop", () => example("shop")],
  ["tricky", trickyBigQuery],
  ["100 テーブル", () => forBigQuery(generateModel(100))],
])("bq show の形の JSON から、元の定義に戻る: %s", (_title, make) => {
  const model = { ...make(), schema: "d" };
  const form = (m: Model) =>
    serializeModel({
      ...m,
      name: "x",
      domains: [],
      layout: {},
      tables: m.tables.map((t) => ({
        ...t,
        columns: t.columns.map((c) => ({
          ...c,
          domain: undefined,
          type: canonicalType(resolveType(m, c)),
          notNull: c.notNull || t.primaryKey?.columns.includes(c.name) || undefined,
        })),
      })),
      relations: m.relations.map((r) => ({ ...r, childCardinality: "0..n" })),
    });
  const result = modelFromDefinition("x", parseDefinition([toApi(model)]) ?? []);
  expect(form(result.model)).toBe(form(model));
  expect(result.skipped).toEqual([]);
  expect(differencesFrom(model, result.model)).toEqual([]);
});

test("ビューを、bq show の JSON から読む", () => {
  const model = bigqueryViews();
  const view = (more: object) => ({
    tableReference: { projectId: "p", datasetId: "shop", tableId: "v" },
    schema: { fields: [{ name: "id", type: "INTEGER", description: "番号" }] },
    ...more,
  });
  const read = (...tables: object[]) =>
    modelFromDefinition("x", parseDefinition([JSON.stringify(tables)]) ?? []);
  const [daily] = model.views.filter((v) => v.name === "daily_sales");
  const result = read({
    type: "MATERIALIZED_VIEW",
    tableReference: { datasetId: "shop", tableId: "daily_sales" },
    description: "日ごとの売上",
    schema: {
      fields: [
        { name: "ordered_at", type: "TIMESTAMP" },
        { name: "customer_id", type: "INTEGER", description: "顧客" },
        { name: "total", type: "NUMERIC" },
      ],
    },
    materializedView: {
      query: daily?.sql.join("\n"),
      enableRefresh: true,
      refreshIntervalMs: "3600000",
      lastRefreshTime: "1",
    },
    maxStaleness: "0-0 0 4:30:0",
    timePartitioning: { type: "DAY", field: "ordered_at" },
    clustering: { fields: ["customer_id"] },
  });
  expect(result).toEqual({ model: expect.objectContaining({ schema: "shop", views: [daily] }), skipped: [] });

  const plain = read(
    view({ type: "VIEW", view: { query: "select id\nfrom shop.t;\n", useLegacySql: false } }),
  );
  expect(plain.model.views[0]).toEqual({
    name: "v",
    sql: ["select id", "from shop.t"],
    columns: [{ name: "id", logicalName: "番号", type: "INT64" }],
  });
  // 書かれていなければ、古い SQL を意味する
  const legacy = read(
    view({
      type: "VIEW",
      labels: { a: "b" },
      view: { query: "SELECT id FROM [p:shop.t]", privacyPolicy: {} },
    }),
  );
  expect(legacy.model.views[0]).toMatchObject({ sql: [], columns: [{ name: "id" }] });
  expect(written(legacy.skipped).map((s) => s.kind)).toEqual([
    "ビューの指定",
    "ビューの指定",
    "古い SQL のビュー",
  ]);
  const others = read(
    view({
      type: "MATERIALIZED_VIEW",
      materializedView: {
        query: "select 1 as id",
        enableRefresh: false,
        allowNonIncrementalDefinition: true,
      },
      maxStaleness: "0-1 0 0:0:0",
    }),
  );
  expect(others.model.views[0]).toMatchObject({ autoRefresh: false, nonIncremental: true });
  expect(written(others.skipped).map((s) => s.detail)).toEqual(["max_staleness(0-1 0 0:0:0)"]);
});

test("取り込めないものを、黙って落とさずに知らせる", async () => {
  const { model, skipped } = modelFromDefinition(
    "x",
    parseDefinition([fixture("unsupported.json.txt")]) ?? [],
  );
  await expect(
    `${serializeModel(model)}${written(skipped)
      .map((s) => JSON.stringify(s))
      .join("\n")}\n`,
  ).toMatchFileSnapshot(file("import-unsupported.txt"));
});

test("複数のファイル、配列、続けて書いた JSON を読む", () => {
  const one = (tableId: string) =>
    JSON.stringify({ tableReference: { datasetId: "d", tableId }, description: '}{ "' });
  const names = parseDefinition([`\uFEFF${one("a")}\n${one("b")}`, `[${one("c")}, ${one("d")}]`])?.map(
    (t) => t.tableReference.tableId,
  );
  expect(names).toEqual(["a", "b", "c", "d"]);
  expect(splitJson("{}{")).toEqual([]);
});

test("長い文字列や、閉じない引用符でも、すぐに終わる", () => {
  const started = Date.now();
  const long = { tableReference: { datasetId: "d", tableId: "t" }, description: "x".repeat(10_000_000) };
  expect(parseDefinition([JSON.stringify(long)])).toHaveLength(1);
  expect(splitJson(`{"${'\\"'.repeat(1_000_000)}`)).toEqual([]);
  expect(Date.now() - started).toBeLessThan(10_000);
});

test("読めない内容を断る", () => {
  const deep = `{"tableReference":{"datasetId":"d","tableId":"t"},"schema":{"fields":[${'{"name":"a","type":"RECORD","fields":['.repeat(20_000)}${"]}".repeat(20_000)}]}}`;
  for (const text of ["", "[]", "{}", "BigQuery error in show operation", "}{", '{"a":', deep]) {
    expect(parseDefinition([text]), text.slice(0, 30)).toBeUndefined();
  }
});
