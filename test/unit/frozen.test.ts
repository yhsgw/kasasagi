// PostgreSQL の出力が 1 文字も変わらないことを、保存しておいた結果と比べて確かめる。
// 出力を意図して変えるとき以外は、test/frozen のファイルを書き換えない。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { checkDesign } from "../../src/core/dialects/postgresql/check.ts";
import { generateDdl } from "../../src/core/dialects/postgresql/ddl.ts";
import {
  canonicalType,
  comparable,
  isBuiltin,
  typeMistake,
} from "../../src/core/dialects/postgresql/types.ts";
import * as edit from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { brokenModel } from "../broken.ts";
import { generateModel } from "../generate.ts";
import { builtinNamesModel, cyclicModel, trickyModel } from "../samples.ts";

const example = (name: string) =>
  parseModel(readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8"));

const MODELS: [string, () => Model][] = [
  ["shop", () => example("shop")],
  ["library", () => example("library")],
  ["tricky", () => trickyModel()],
  ["tricky-schema", () => trickyModel("Sales 部")],
  ["cyclic", cyclicModel],
  ["builtin-names", builtinNamesModel],
  ["generated-20", () => generateModel(20)],
  ["broken", brokenModel],
  ["empty", () => emptyModel("empty")],
];

const lines = (rows: unknown[]) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
const file = (name: string) => `../frozen/postgresql/${name}`;

describe.each(MODELS)("%s", (name, model) => {
  test("DDL", () => expect(generateDdl(model())).toMatchFileSnapshot(file(`${name}.sql`)));
  test("設計の検査", () =>
    expect(lines(checkDesign(model()))).toMatchFileSnapshot(file(`${name}.check.jsonl`)));
  test("保存するファイル", async () => {
    const text = serializeModel(model());
    await expect(text).toMatchFileSnapshot(file(`${name}.kasasagi.json`));
    expect(serializeModel(parseModel(text))).toBe(text);
  });
});

test("型の扱い", async () => {
  const types = [
    ..."int8 int int2 decimal(10) numeric dec float float(10) float(30) float8(3)".split(" "),
    ..."bool char char(3) varchar varchar(20) bit bit(4) varbit text TEXT text[] int4[][] serial BIGSERIAL".split(
      " ",
    ),
    ...[
      "numeric( 10 , 2 )",
      "character varying(20)",
      "time with time zone",
      "timestamp(3) without time zone",
      "double precision",
    ],
    ...["interval day to second", 'public."My Type"', "public.mood", "uuid", "date", "timestamptz", "inet"],
    ...["text(1)", "varchar(0)", "varchar(a)", "numeric(1,)", "timestamp(7)", "integer[", "x)"],
  ];
  await expect(
    lines(
      types.map((t) => [t, canonicalType(t), isBuiltin(t), typeMistake(t) ?? null, edit.referenceType(t)]),
    ),
  ).toMatchFileSnapshot(file("types.jsonl"));
  await expect(
    lines(types.flatMap((a) => types.map((b) => [a, b, comparable(a, b)])).filter(([, , r]) => r !== "same")),
  ).toMatchFileSnapshot(file("comparable.jsonl"));
});

test("編集で作るテーブル、カラム、リレーション", async () => {
  let { model, name } = edit.addTable(emptyModel("edited"), { x: 0, y: 0 });
  model = edit.renameTable(model, name, "orders");
  model = edit.updateColumn(model, "orders", "id", { type: "bigserial", identity: undefined });
  ({ model, name } = edit.addTable(model, { x: 400, y: 0 }));
  model = edit.addColumn(model, name);
  const pairs = [{ parent: "id", child: "order_id", create: true }];
  model = edit.addRelation(model, { parent: "orders", child: name, pairs }).model;
  model = edit.addRelation(model, {
    parent: name,
    child: name,
    pairs: [{ parent: "id", child: "id" }],
  }).model;
  await expect(serializeModel(model)).toMatchFileSnapshot(file("edited.kasasagi.json"));
});
