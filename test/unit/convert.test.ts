// 別の DB のモデルへの変換。
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { convertDefault } from "../../src/core/convert/defaults.ts";
import { type Conversion, convertModel } from "../../src/core/convert/index.ts";
import { readType, writeType } from "../../src/core/convert/types.ts";
import { checkDesign, dialectOf, generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { type Column, DATABASES, type Database, emptyModel, type Model } from "../../src/core/model.ts";
import { trickyBigQuery } from "../bigquery-samples.ts";
import { trickyMysql } from "../mysql-samples.ts";
import { trickyModel } from "../samples.ts";
import { trickySqlite } from "../sqlite-samples.ts";

const example = (name: string) =>
  parseModel(readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8"));
const EXAMPLES = ["shop", "library"];
const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");
const others = (from: Database) => DATABASES.filter((d) => d !== from);
const text = ({ model, notes }: Conversion) =>
  `${serializeModel(model)}${notes.map((n) => JSON.stringify(n)).join("\n")}\n`;

const TRICKY: Record<Database, () => Model> = {
  postgresql: trickyModel,
  mysql: trickyMysql,
  sqlite: trickySqlite,
  bigquery: trickyBigQuery,
};

describe.each(EXAMPLES)("例 %s", (name) => {
  test.each(others("postgresql"))("%s の下書きに、失敗する設計がない", async (to) => {
    const source = example(name);
    const before = serializeModel(source);
    const result = convertModel(source, to);
    expect(serializeModel(source)).toBe(before);
    expect(result.notes.filter((n) => n.status === "stuck")).toEqual([]);
    expect(errors(result.model)).toEqual([]);
    expect(result.model.tables).toHaveLength(source.tables.length);
    expect(result.model.layout).toEqual(source.layout);
    await expect(text(result)).toMatchFileSnapshot(`../frozen/convert/${name}-${to}.txt`);
    if (to === "sqlite") new DatabaseSync(":memory:").exec(generateDdl(result.model));
  });

  test("4 つの DB を一周しても、名前とつながりは変わらない", () => {
    let model = example(name);
    for (const to of ["mysql", "sqlite", "bigquery", "postgresql"] as const) {
      model = convertModel(model, to).model;
      expect(errors(model), to).toEqual([]);
    }
    const shape = (m: Model) => ({
      tables: m.tables.map((t) => [
        t.name,
        t.logicalName,
        t.columns.map((c) => [c.name, c.logicalName]),
        t.primaryKey?.columns,
      ]),
      relations: m.relations.map((r) => [r.name, r.parent, r.child, r.childCardinality]),
    });
    expect(shape(model)).toEqual(shape(example(name)));
  });
});

const PAIRS = DATABASES.flatMap((from) => others(from).map((to): [Database, Database] => [from, to]));

test.each(PAIRS)(
  "難しい組み合わせでも、開けるファイルを作り、変えたものを残さず知らせる: %s → %s",
  async (from, to) => {
    const source = TRICKY[from]();
    const result = convertModel(source, to);
    const saved = serializeModel(result.model);
    expect(serializeModel(parseModel(saved))).toBe(saved);
    await expect(text(result)).toMatchFileSnapshot(`../frozen/convert/tricky-${from}-${to}.txt`);
    // 型、デフォルト、自動採番のどれかが変わったカラムは、必ず一覧に出る
    const noted = new Set(result.notes.map((n) => n.target));
    source.tables.forEach((t, i) => {
      t.columns.forEach((c, j) => {
        const next = result.model.tables[i]?.columns[j];
        const pick = (x: Column | undefined) => [x?.type, x?.default, x?.identity];
        if (JSON.stringify(pick(c)) !== JSON.stringify(pick(next)))
          expect(noted).toContain(`${t.name}.${c.name}`);
      });
    });
    // DDL が失敗する設計は、必ず「直せないもの」にある
    const stuck = result.notes.filter((n) => n.status === "stuck").length;
    if (errors(result.model).length > 0) expect(stuck).toBeGreaterThan(0);
    if (to === "sqlite" && stuck === 0) new DatabaseSync(":memory:").exec(generateDdl(result.model));
  },
);

test("候補に出す型は、どの DB に変えても、書ける型になるか、直せないものになる", () => {
  for (const [from, to] of PAIRS) {
    const { types } = dialectOf({ database: from });
    const model: Model = {
      ...emptyModel("x", from),
      tables: [{ name: "t", columns: types.map((type, i) => ({ name: `c${i}`, type })) }],
    };
    const { model: next, notes } = convertModel(model, to);
    const stuck = new Set(notes.filter((n) => n.status === "stuck").map((n) => n.target));
    next.tables[0]?.columns.forEach((c, i) => {
      if (stuck.has(`t.${c.name}`)) return;
      expect(
        dialectOf(next).typeError(c.type ?? ""),
        `${from} ${types[i]} → ${to} ${c.type}`,
      ).toBeUndefined();
    });
  }
});

test("型", () => {
  const convert = (type: string, from: Database, to: Database, keyed = false) => {
    const common = readType(type, from);
    return common && writeType(common, to, keyed)?.type;
  };
  const cases: [string, Database, Database, string | undefined][] = [
    ["timestamptz", "postgresql", "mysql", "timestamp(6)"],
    ["timestamp(0)", "postgresql", "mysql", "datetime"],
    ["datetime", "mysql", "postgresql", "timestamp(0)"],
    ["numeric", "postgresql", "mysql", "decimal(38,9)"],
    ["numeric(80,2)", "postgresql", "mysql", "decimal(65,30)"],
    ["text[]", "postgresql", "bigquery", "ARRAY<STRING>"],
    ["ARRAY<INT64>", "bigquery", "postgresql", "bigint[]"],
    ["int[][]", "postgresql", "bigquery", undefined],
    ["integer[]", "postgresql", "mysql", undefined],
    ["int unsigned", "mysql", "postgresql", "bigint"],
    ["tinyint unsigned", "mysql", "postgresql", "smallint"],
    ["mediumint unsigned", "mysql", "postgresql", "integer"],
    ["tinyint(1)", "mysql", "bigquery", "BOOL"],
    ["enum('a')", "mysql", "postgresql", undefined],
    ["NUMERIC", "bigquery", "postgresql", "numeric(38,9)"],
    ["NUMERIC(10)", "bigquery", "mysql", "decimal(10,0)"],
    ["numeric(38,9)", "postgresql", "bigquery", "NUMERIC"],
    ["numeric(40,20)", "postgresql", "bigquery", "BIGNUMERIC(40, 20)"],
    ["STRUCT<a INT64>", "bigquery", "postgresql", undefined],
    ["varchar", "postgresql", "sqlite", "text"],
    ["char(300)", "postgresql", "mysql", "varchar(300)"],
    ["constructor", "sqlite", "postgresql", undefined],
  ];
  for (const [type, from, to, expected] of cases)
    expect(convert(type, from, to), `${type} ${from} → ${to}`).toBe(expected);
  expect(convert("text", "postgresql", "mysql")).toBe("longtext");
  expect(convert("text", "postgresql", "mysql", true)).toBe("varchar(255)");
});

test("デフォルトの式", () => {
  const cases: [string, string, Database, Database, string | undefined][] = [
    ["now()", "timestamptz(3)", "postgresql", "mysql", "CURRENT_TIMESTAMP(3)"],
    ["CURRENT_TIMESTAMP", "timestamptz", "postgresql", "bigquery", "CURRENT_TIMESTAMP()"],
    ["CURRENT_TIMESTAMP(3)", "datetime(3)", "mysql", "bigquery", "CURRENT_DATETIME()"],
    ["(datetime('now'))", "datetime", "sqlite", "postgresql", "now()"],
    ["now()", "date", "postgresql", "mysql", "curdate()"],
    ["now()", "text", "postgresql", "mysql", undefined],
    ["gen_random_uuid()", "uuid", "postgresql", "mysql", "uuid()"],
    ["gen_random_uuid()", "uuid", "postgresql", "sqlite", undefined],
    ["'it''s \\n'::text", "text", "postgresql", "mysql", "'it''s \\\\n'"],
    ["'it''s \\n'", "text", "postgresql", "bigquery", "'it\\'s \\\\n'"],
    ["'a\\'b\\\\'", "varchar(9)", "mysql", "postgresql", "'a''b\\'"],
    ["'a\\qb'", "varchar(9)", "mysql", "postgresql", undefined],
    ['"a\'b"', "STRING", "bigquery", "sqlite", "'a''b'"],
    ["'0'::numeric", "numeric(5,2)", "postgresql", "bigquery", "0"],
    ["(-1)::integer", "integer", "postgresql", "mysql", "-1"],
    ["1", "boolean", "mysql", "postgresql", "true"],
    ["0", "varchar(3)", "mysql", "bigquery", "'0'"],
    ["'{}'::jsonb", "jsonb", "postgresql", "bigquery", "JSON '{}'"],
    ["'{}'::text[]", "text[]", "postgresql", "bigquery", "[]"],
    ["nextval('s'::regclass)", "bigint", "postgresql", "mysql", undefined],
    ["1 + 2", "integer", "postgresql", "mysql", undefined],
  ];
  for (const [expression, type, from, to, expected] of cases) {
    expect(convertDefault(expression, readType(type, from), from, to), `${expression} ${to}`).toBe(expected);
  }
});

test("重複する名前と、変換先にない指定", () => {
  const table = (name: string) => ({
    name,
    columns: [{ name: "id", type: "bigint", notNull: true, identity: "byDefault" as const }],
    primaryKey: { columns: ["id"] },
    indexes: [{ name: "idx", columns: [{ name: "id" }] }],
  });
  const mysql: Model = { ...emptyModel("x", "mysql"), tables: [table("a"), table("b"), table("idx")] };
  const { model } = convertModel(mysql, "postgresql");
  expect(model.tables.map((t) => t.indexes?.[0]?.name)).toEqual(["a_idx", "b_idx", "idx_idx"]);
  expect(errors(model)).toEqual([]);

  const relation = (child: string) => ({
    name: "fk",
    parent: { table: "idx", columns: ["id"] },
    child: { table: child, columns: ["id"] },
    childCardinality: "0..1" as const,
    onDelete: "setDefault" as const,
  });
  const postgresql: Model = { ...model, relations: [relation("a"), relation("b")] };
  const back = convertModel(postgresql, "mysql");
  expect(back.model.relations.map((r) => [r.name, r.onDelete])).toEqual([
    ["fk", undefined],
    ["b_fk", undefined],
  ]);
  expect(back.notes.filter((n) => n.status === "dropped").map((n) => n.target)).toEqual(["a.fk", "b.fk"]);

  const bigquery = convertModel(postgresql, "bigquery");
  expect(bigquery.model.tables.every((t) => t.indexes === undefined)).toBe(true);
  expect(bigquery.notes.filter((n) => n.message === "インデックス")).toHaveLength(3);
});

test("SQLite の、指定のない自動の番号を、自動採番にする", () => {
  const sqlite: Model = {
    ...emptyModel("x", "sqlite"),
    tables: [
      {
        name: "t",
        columns: [{ name: "id", type: "integer", notNull: true }],
        primaryKey: { columns: ["id"] },
      },
    ],
  };
  const { model, notes } = convertModel(sqlite, "mysql");
  expect(model.tables[0]?.columns).toEqual([
    { name: "id", type: "bigint", notNull: true, identity: "byDefault" },
  ]);
  expect(notes).toContainEqual(expect.objectContaining({ status: "check", target: "t.id" }));
});
