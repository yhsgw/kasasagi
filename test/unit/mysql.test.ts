// MySQL の DDL、検査、型の扱い。DDL は、保存しておいた結果と比べる(本物の MySQL で通ることは test/db で確かめる)。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { generateDdl } from "../../src/core/dialects/index.ts";
import {
  type Definition,
  MYSQL_SOURCE,
  modelFromDefinition,
  parseDefinition,
} from "../../src/core/dialects/mysql/catalog.ts";
import { ident } from "../../src/core/dialects/mysql/ddl.ts";
import { MYSQL } from "../../src/core/dialects/mysql/product.ts";
import { canonicalType, comparable, typeError, typeProblem } from "../../src/core/dialects/mysql/types.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { ACCEPTED, forMysql, REJECTED, trickyMysql } from "../mysql-samples.ts";
import { checkDesign, say } from "../texts.ts";

const file = (name: string) => `../frozen/mysql/${name}`;

test.each<[string, () => Model]>([
  [
    "shop",
    () =>
      forMysql(
        parseModel(readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8")),
      ),
  ],
  ["tricky", () => trickyMysql()],
  ["tricky-schema", () => trickyMysql("Sales 部")],
])("DDL と保存するファイル: %s", async (name, model) => {
  await expect(generateDdl(model())).toMatchFileSnapshot(file(`${name}.sql`));
  const text = serializeModel(model());
  await expect(text).toMatchFileSnapshot(file(`${name}.kasasagi.json`));
  expect(serializeModel(parseModel(text))).toBe(text);
});

test("設計の検査", async () => {
  const lines = [...REJECTED, ...ACCEPTED].map(([title, part]) =>
    JSON.stringify([title, ...checkDesign({ ...emptyModel("x", "mysql"), ...part })]),
  );
  await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(file("check.jsonl"));
});

test("識別子は、必要なときだけ引用符で囲む", () => {
  expect(["orders", "Order_1", "order", "顧客", "a`b", "1a", "library"].map((n) => ident(n, MYSQL))).toEqual([
    "orders",
    "Order_1",
    "`order`",
    "`顧客`",
    "`a``b`",
    "`1a`",
    "`library`",
  ]);
});

describe("型", () => {
  test("書き方の違いをそろえる", () => {
    const pairs = {
      INTEGER: "int",
      "int(11) unsigned": "int unsigned",
      "tinyint(1)": "boolean",
      bool: "boolean",
      "tinyint(4)": "tinyint",
      "numeric( 10 , 2 )": "decimal(10,2)",
      "decimal(10)": "decimal(10,0)",
      dec: "decimal(10,0)",
      "float(30)": "double",
      "datetime(0)": "datetime",
      "CHARACTER VARYING(20)": "varchar(20)",
      char: "char(1)",
      "ENUM ( 'A' , 'b c' )": "enum('A','b c')",
      "int zerofill": "int unsigned",
      "year(4)": "year",
    };
    expect(Object.keys(pairs).map(canonicalType)).toEqual(Object.values(pairs));
  });
  test("型の書き方に、文の区切りやコメントを混ぜられない", () => {
    const bad = [
      "int; drop table x",
      "enum('a;b')",
      "enum('a--b')",
      "enum('a\\')",
      "set('/*')",
      "int'",
      "a\nb",
      " int",
    ];
    expect(bad.map(typeProblem).filter((p) => p === undefined)).toEqual([]);
    const good = ["enum('a','it''s')", "set('日本語', 'x y')", "double precision", "decimal(10,2) unsigned"];
    expect(good.map(typeProblem)).toEqual(good.map(() => undefined));
  });
  test("ほかの DB の型には、代わりを示す", () => {
    expect(say(typeError("uuid", MYSQL))).toMatch(/char\(36\)/);
    expect(say(typeError("jsonb", MYSQL))).toMatch(/json/);
  });
  test("参照できる組み合わせ", () => {
    expect(comparable("bigint unsigned", "bigint")).toBe("impossible");
    expect(comparable("varchar(10)", "char(20)")).toBe("same");
    expect(comparable("decimal(10,2)", "decimal(10,0)")).toBe("differs");
  });
});

test("9.7 だけにある型には、注意を出す", () => {
  const model = {
    ...emptyModel("x", "mysql"),
    tables: [{ name: "t", columns: [{ name: "v", type: "vector(3)" }] }],
  };
  expect(checkDesign(model).map((i) => [i.severity, i.message])).toEqual([
    ["warning", "t: 主キーがありません"],
    ["warning", expect.stringMatching(/t: v: VECTOR .*8\.4 では使えません/)],
  ]);
});

test("一部だけを取り消せる設定では、データベースの名前の _ を、模様として読まない", () => {
  const seen = (partialRevokes: number, database: string) => {
    const definition = parseDefinition(
      JSON.stringify({
        ...{ format: "kasasagi-mysql-1", version: "9.7.4", database: "my_app", tables: null, columns: null },
        ...{ indexes: null, foreignKeys: null, checks: null, triggers: null, routines: null, events: null },
        ...{ databaseGrants: [{ database, type: "SELECT" }], globalGrants: null, partialRevokes },
      }),
    ) as Definition;
    return !modelFromDefinition(MYSQL_SOURCE, "x", definition).partial;
  };
  expect([seen(0, "my_app"), seen(1, "my_app")]).toEqual([true, true]);
  expect([seen(0, "my%"), seen(1, "my%")]).toEqual([true, false]);
});
