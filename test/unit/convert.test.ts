// 別の DB のモデルへの変換。
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { convertDefault } from "../../src/core/convert/defaults.ts";
import { SQLITE_FUNCTIONS } from "../../src/core/convert/functions.ts";
import { type Conversion, convertModel } from "../../src/core/convert/index.ts";
import { readType, writeType } from "../../src/core/convert/types.ts";
import { dialectOf, generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import {
  type Column,
  DATABASES,
  type Database,
  emptyModel,
  type Model,
  type Table,
  type View,
} from "../../src/core/model.ts";
import { trickyBigQuery } from "../bigquery-samples.ts";
import { trickyMariadb } from "../mariadb-samples.ts";
import { trickyMysql } from "../mysql-samples.ts";
import { trickyModel } from "../samples.ts";
import { trickySqlite } from "../sqlite-samples.ts";
import { checkDesign } from "../texts.ts";

const example = (name: string) =>
  parseModel(readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8"));
const EXAMPLES = ["shop", "library"];
const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");
const others = (from: Database) => DATABASES.filter((d) => d !== from);
const text = ({ model, notes }: Conversion) =>
  `${serializeModel(model)}${notes.map((n) => JSON.stringify(n)).join("\n")}\n`;

const TRICKY: Record<Database, () => Model> = {
  postgresql: trickyModel,
  mysql: () => trickyMysql(),
  mariadb: () => trickyMariadb(),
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

  test("すべての DB を一周しても、名前とつながりは変わらない", () => {
    let model = example(name);
    for (const to of ["mysql", "mariadb", "sqlite", "bigquery", "postgresql"] as const) {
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
    ["uuid", "postgresql", "mariadb", "uuid"],
    ["uuid", "mariadb", "postgresql", "uuid"],
    ["uuid", "mariadb", "mysql", "char(36)"],
    ["numeric(50,38)", "postgresql", "mariadb", "decimal(50,38)"],
    ["inet6", "mariadb", "postgresql", undefined],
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
    ["gen_random_uuid()", "uuid", "postgresql", "mariadb", "uuid()"],
    ["'a\\'b\\\\'", "varchar(9)", "mariadb", "postgresql", "'a''b\\'"],
    ["now()", "timestamptz(3)", "postgresql", "mariadb", "CURRENT_TIMESTAMP(3)"],
  ];
  for (const [expression, type, from, to, expected] of cases) {
    expect(convertDefault(expression, readType(type, from), from, to), `${expression} ${to}`).toBe(expected);
  }
});

/** 1 つのカラムだけのモデル */
const single = (from: Database, type: string, expression: string): Model => ({
  ...emptyModel("x", from),
  tables: [
    {
      name: "t",
      columns: [
        { name: "a", type: "integer" },
        { name: "c", type, default: expression },
      ],
    },
  ],
});
test("変換先で失敗すると分かっているデフォルトは、直せないものになる", () => {
  const cases: [Database, string, string, Database, string | undefined][] = [
    ["postgresql", "uuid", "gen_random_uuid()", "sqlite", "gen_random_uuid()"],
    ["postgresql", "uuid", "uuidv7()", "mysql", "uuidv7()"],
    ["postgresql", "uuid", "uuidv7()", "bigquery", "uuidv7()"],
    ["postgresql", "bigint", "nextval('s'::regclass)", "mysql", "::"],
    ["postgresql", "text", "lower(my_function('a'))", "sqlite", "my_function()"],
    ["postgresql", "text", "lower(my_function('a'))", "mysql", undefined],
    ["postgresql", "text", "lower('uuid() :: ')", "sqlite", undefined],
    ["postgresql", "text", "coalesce(cast(1 as varchar(3)), 'a')", "sqlite", undefined],
    ["mysql", "binary(16)", "(uuid_to_bin(uuid()))", "postgresql", "uuid_to_bin()、uuid()"],
    ["mysql", "timestamp", "CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP", "sqlite", "ON UPDATE"],
    ["mysql", "varchar(9)", "concat('it\\'s ON UPDATE', 'a')", "postgresql", undefined],
    ["mysql", "bit(3)", "b'101'", "sqlite", "b'…'"],
    ["mysql", "bit(3)", "b'101'", "postgresql", undefined],
    ["sqlite", "text", "lower(hex(randomblob(16)))", "postgresql", "hex()、randomblob()"],
    ["sqlite", "text", "lower(hex(randomblob(16)))", "mysql", "randomblob()"],
    ["bigquery", "ARRAY<STRING>", "['a', 'b']", "postgresql", "[…]"],
    ["mysql", "binary(16)", "(uuid_to_bin(uuid()))", "mariadb", "uuid_to_bin()"],
    ["mariadb", "uuid", "uuid_v7()", "mysql", "uuid_v7()"],
    ["mariadb", "varchar(99)", "concat(current_timestamp(), 'a')", "postgresql", "CURRENT_TIMESTAMP()"],
    ["mariadb", "varchar(99)", "concat(current_timestamp(), 'a')", "mysql", undefined],
    ["mysql", "datetime", "(now() + interval 1 day)", "postgresql", "INTERVAL 1 DAY"],
    ["mariadb", "uuid", "uuid_v7()", "postgresql", "uuid_v7()"],
    ["postgresql", "bigint", "nextval('s')", "mariadb", "nextval('…')"],
    ["mariadb", "timestamp", "CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP", "sqlite", "ON UPDATE"],
  ];
  for (const [from, type, expression, to, reason] of cases) {
    const title = `${expression} ${from} → ${to}`;
    const { model, notes } = convertModel(single(from, type, expression), to);
    expect(model.tables[0]?.columns[1]?.default, title).toBe(expression);
    const note = notes.find((n) => n.message.startsWith("デフォルト"));
    expect(note?.status, title).toBe(reason === undefined ? "check" : "stuck");
    if (reason === undefined) continue;
    const { label } = dialectOf({ database: to });
    const expected = /^[a-z_0-9]+\(\)/.test(reason)
      ? `${label} には ${reason} がない`
      : `${label} では ${reason} の書き方を使えない`;
    expect(note?.message, title).toContain(expected);
  }
});

test("SQLite の下書きで、値を省いた追加が失敗するデフォルトを、残さず知らせる", () => {
  const sources = [
    ...others("sqlite").map((from) => TRICKY[from]()),
    ...[
      "gen_random_uuid()",
      "uuidv4()",
      "now()",
      "random()",
      "md5('a')",
      "coalesce(null, 'a')",
      "'a'::text",
    ].map((e) => single("postgresql", "text", e)),
    ...["uuid()", "rand()", "hex('a')", "json_object()", "(1 + 2)"].map((e) =>
      single("mysql", "varchar(99)", e),
    ),
  ];
  let failed = 0;
  for (const source of sources) {
    const { model, notes } = convertModel(source, "sqlite");
    const stuck = notes.filter((n) => n.status === "stuck" && n.message.startsWith("デフォルト"));
    for (const t of model.tables)
      for (const c of t.columns) {
        if (c.default === undefined) continue;
        const db = new DatabaseSync(":memory:");
        const alone = single("sqlite", "text", c.default);
        let error = "";
        try {
          db.exec(generateDdl(alone));
          db.exec("INSERT INTO t(a) VALUES (1)");
        } catch (e) {
          error = String(e);
          failed++;
        }
        const target = `${t.name}.${c.name}`;
        expect(
          stuck.some((n) => n.target === target),
          `${target} ${c.default} ${error}`,
        ).toBe(error !== "");
      }
  }
  expect(failed).toBeGreaterThan(5);
});

test("SQLite の関数の一覧は、本物と同じ", () => {
  const rows = new DatabaseSync(":memory:")
    .prepare("SELECT DISTINCT name FROM pragma_function_list WHERE type = 's'")
    .all();
  // 全文検索などの、特別なテーブルのための関数は含めない
  const special =
    /^(->|fts|geopoly_|rtree|sqlite_|bm25|highlight|snippet|match|offsets|optimize|load_extension)/;
  const names = rows.map((r) => String(r.name)).filter((n) => !special.test(n));
  expect([...SQLITE_FUNCTIONS].sort()).toEqual(names.sort());
});

test("直せないデフォルトがあるカラムでも、ほかの失敗する設計を隠さない", () => {
  const source = single("postgresql", "text", "my_function()");
  (source.tables[0] as Table).columns[1] = { name: "c$", type: "text", default: "uuidv7()" };
  const { notes } = convertModel(source, "bigquery");
  expect(notes.filter((n) => n.status === "stuck").map((n) => n.message)).toEqual([
    expect.stringContaining("使えない記号"),
    expect.stringContaining("uuidv7()"),
  ]);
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

test("MySQL と MariaDB の間では、両方で使えるものを書き換えず、違うものだけを知らせる", () => {
  const model = trickyMysql();
  const { model: next, notes } = convertModel(model, "mariadb");
  expect(next.tables).toEqual(model.tables);
  expect(notes.map((n) => [n.status, n.target])).toEqual([
    ["check", "shipments.total"],
    ["check", "shipments.data"],
  ]);
  const back = convertModel(trickyMariadb(), "mysql");
  const changed = back.notes.filter((n) => n.message.startsWith("型 ")).map((n) => [n.target, n.status]);
  expect(changed).toEqual([
    ["returning.exact", "check"],
    ["returning.v4", "stuck"],
    ["returning.offset", "stuck"],
    ["returning.id", "check"],
  ]);
});

// ---- ビュー ----

/** すべての指定を持つ、PostgreSQL と BigQuery のモデル */
function viewModel(database: "postgresql" | "bigquery"): Model {
  const type = database === "bigquery" ? "INT64" : "bigint";
  // ほかの DB に当たるもののない型
  const other = database === "bigquery" ? "GEOGRAPHY" : "tsvector";
  const materialized: Partial<View> =
    database === "bigquery"
      ? {
          partitionBy: "day",
          clusterBy: ["id"],
          autoRefresh: false,
          refreshMinutes: 60,
          stalenessMinutes: 120,
          nonIncremental: true,
        }
      : { indexes: [{ name: "cached_key", unique: true, columns: [{ name: "id" }] }], noData: true };
  return {
    ...emptyModel("views", database),
    ...(database === "bigquery" ? { schema: "shop" } : {}),
    tables: [
      {
        name: "orders",
        columns: [
          { name: "id", type },
          { name: "extra", type: other },
          { name: "day", type: "date" },
        ],
      },
    ],
    views: [
      {
        name: "active",
        logicalName: "有効",
        comment: "説明",
        sql: ["SELECT id, extra", "FROM shop.orders"],
        columns: [
          { name: "id", logicalName: "番号", type },
          { name: "extra", type: other },
        ],
        ...(database === "postgresql" ? { security: "invoker", checkOption: "local" } : {}),
      },
      {
        name: "cached",
        materialized: true,
        sql: ["SELECT id, day FROM shop.orders"],
        columns: [{ name: "id", type }, { name: "day" }],
        ...materialized,
      },
    ],
    layout: { orders: { x: 0, y: 0 }, active: { x: 300, y: 0 }, cached: { x: 300, y: 200 } },
  };
}

describe.each(["postgresql", "bigquery"] as const)("%s のビュー", (from) => {
  test.each(others(from))("%s の下書きに、SELECT 文を変えずに写し、すべてを確認に出す", async (to) => {
    const source = viewModel(from);
    const before = serializeModel(source);
    const result = convertModel(source, to);
    expect(serializeModel(source)).toBe(before);
    expect(result.model.views.map((v) => v.sql)).toEqual(source.views.map((v) => v.sql));
    expect(result.model.layout).toEqual(source.layout);
    const at = (status: string) => result.notes.filter((n) => n.status === status).map((n) => n.target);
    expect(at("check")).toEqual(expect.arrayContaining(["active", "cached"]));
    // 変換した先のファイルとして、正しく読み書きできる
    expect(parseModel(serializeModel(result.model)).views).toHaveLength(2);
    const kept = to === "postgresql" || to === "bigquery";
    expect(result.model.views[1]?.materialized).toBe(kept ? true : undefined);
    expect(result.notes.some((n) => n.message.includes("普通のビューに変えました"))).toBe(!kept);
    await expect(text(result)).toMatchFileSnapshot(`../frozen/convert/views-${from}-${to}.txt`);
  });
});

test("ビューと同じ名前になるインデックスは、別の名前にする", () => {
  const source: Model = {
    ...emptyModel("x", "mysql"),
    tables: [
      {
        name: "t",
        columns: [{ name: "id", type: "int" }],
        indexes: [{ name: "v", columns: [{ name: "id" }] }],
      },
    ],
    views: [{ name: "v", sql: ["SELECT id FROM t"], columns: [] }],
  };
  expect(convertModel(source, "postgresql").model.tables[0]?.indexes?.[0]?.name).toBe("t_v");
});

describe("変換した先で失敗する設計の知らせ", () => {
  const stuck = (model: Model, to: Database) =>
    convertModel(model, to).notes.filter((n) => n.status === "stuck");
  const table = (name: string, column: Column): Table => ({
    name,
    columns: [{ name: "id", type: "integer", notNull: true }, column],
    primaryKey: { columns: ["id"] },
  });

  test("型を直せなかったカラムは、名前に点や「: 」があっても、一度だけ知らせる", () => {
    for (const [t, c] of [
      ["plain", "c"],
      ["a.b", "c.d"],
      ["a: b", "c: d"],
    ] as const) {
      const model = { ...emptyModel("x"), tables: [table(t, { name: c, type: "numeric(10" })] };
      expect(stuck(model, "mysql")).toEqual([
        { status: "stuck", target: `${t}.${c}`, message: "型 numeric(10 に当たるものがありません" },
      ]);
    }
  });

  test("場所の付かない文も、先頭から出す", () => {
    const view: View = { name: "t", sql: ["select 1 as x"], columns: [] };
    const tables = [table("t", { name: "c", type: "text" })];
    const model: Model = { ...emptyModel("x", "mysql"), tables, views: [view] };
    expect(stuck(model, "postgresql").map((n) => n.message)).toEqual([
      "ビュー t とテーブル t の名前「t」が重複しています",
    ]);
  });
});
