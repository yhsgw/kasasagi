import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { commentText } from "../../src/core/dialects/comment.ts";
import { defaultPrimaryKeyName } from "../../src/core/dialects/postgresql/check.ts";
import { generateDdl, ident } from "../../src/core/dialects/postgresql/ddl.ts";
import { canonicalType, referenceType, typeMistake } from "../../src/core/dialects/postgresql/types.ts";
import { parseModel, serializeModel, validateModel } from "../../src/core/file.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { generateModel } from "../generate.ts";
import { builtinNamesModel, cyclicModel, trickyModel } from "../samples.ts";
import { checkDesign } from "../texts.ts";

const example = parseModel(
  readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8"),
);

test("例の DDL", () => {
  expect(generateDdl(example)).toBe(`-- モデル: shop
-- PostgreSQL 用。kasasagi で生成

CREATE TABLE customers (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    email text NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT customers_email_key UNIQUE (email)
);
COMMENT ON TABLE customers IS '顧客';
COMMENT ON COLUMN customers.id IS '顧客ID';
COMMENT ON COLUMN customers.email IS 'メールアドレス';

CREATE TABLE orders (
    id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    customer_id bigint NOT NULL,
    total numeric(12,0) DEFAULT 0 NOT NULL,
    ordered_at timestamptz DEFAULT now() NOT NULL,
    PRIMARY KEY (id)
);
COMMENT ON TABLE orders IS '注文';
COMMENT ON COLUMN orders.id IS '注文ID';
COMMENT ON COLUMN orders.customer_id IS '顧客ID';
COMMENT ON COLUMN orders.total IS '合計金額';
COMMENT ON COLUMN orders.ordered_at IS '注文日時';

CREATE INDEX orders_customer_id_idx ON orders (customer_id, ordered_at DESC);

ALTER TABLE orders
    ADD CONSTRAINT orders_customer_id_fkey FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE RESTRICT;
`);
});

test("識別子は、必要なときだけ引用符で囲む", () => {
  expect(["abc", "a_1$", "Abc", "order", "1a", "a b", 'a"b', "顧客", "name"].map(ident)).toEqual([
    "abc",
    "a_1$",
    '"Abc"',
    '"order"',
    '"1a"',
    '"a b"',
    '"a""b"',
    '"顧客"',
    "name",
  ]);
});

test("public 以外のスキーマでは、スキーマを作り、名前を修飾する", () => {
  const ddl = generateDdl(trickyModel("Sales"));
  expect(ddl).toContain('CREATE SCHEMA IF NOT EXISTS "Sales";');
  expect(ddl).toContain('CREATE TABLE "Sales".shipments (');
  expect(ddl).toContain('REFERENCES "Sales"."order" ("select")');
});

test("コメントは、1 行目が論理名、2 行目以降がコメント", () => {
  expect(commentText({ logicalName: "名" })).toBe("名");
  expect(commentText({ logicalName: "名", comment: "a\nb" })).toBe("名\na\nb");
  expect(commentText({ comment: "a" })).toBe("\na");
  expect(commentText({})).toBeUndefined();
});

test("型の書き方の違いをそろえる", () => {
  const cases: [string, string][] = [
    ["INT", "integer"],
    ["character varying(20)", "varchar(20)"],
    ["Character  Varying (20)", "varchar(20)"],
    ["char", "char(1)"],
    ["decimal(10)", "numeric(10,0)"],
    ["numeric( 10 , 2 )", "numeric(10,2)"],
    ["timestamp(3) with time zone", "timestamptz(3)"],
    ["timestamp without time zone", "timestamp"],
    ["time with time zone", "timetz"],
    ["float(10)", "real"],
    ["float", "double precision"],
    ["int4[]", "integer[]"],
    ["varchar(3)[][]", "varchar(3)[][]"],
    ['public."My Type"', 'public."My Type"'],
    ["constructor", "constructor"],
  ];
  for (const [from, to] of cases) expect(canonicalType(from), from).toBe(to);
});

test("型の括弧の誤り", () => {
  for (const ok of ["varchar(20)", "numeric(10,2)", "numeric(3,-2)", "timestamp(6)", "text", "citext(3)"]) {
    expect(typeMistake(ok), ok).toBeUndefined();
  }
  for (const bad of [
    "text(10)",
    "varchar(0)",
    "varchar(a)",
    "numeric(0)",
    "numeric(1,2,3)",
    "timestamp(7)",
    "integer(4)",
    "varchar(300",
    "varchar 300)",
    "integer[",
    "numeric(10,2]",
  ]) {
    expect(typeMistake(bad), bad).toBeDefined();
  }
});

test("主キーの既定の名前は、PostgreSQL と同じく 63 バイトに収める", () => {
  expect(defaultPrimaryKeyName("orders")).toBe("orders_pkey");
  expect(defaultPrimaryKeyName("a".repeat(63))).toBe(`${"a".repeat(58)}_pkey`);
  expect(defaultPrimaryKeyName("注".repeat(21))).toBe(`${"注".repeat(19)}_pkey`);
});

/** 数値の型の広さ。子の型が親より広いと、PostgreSQL は外部キーを作らない(test/db で全部の組を確かめる) */
const NUMBERS = [
  ["smallint", "integer", "bigint"],
  ["numeric", "numeric(10,2)", "numeric(12,4)"],
  ["real", "double precision"],
];

describe("設計の検査", () => {
  test("数値どうしの参照は、子の型が親より広いときだけエラーにする", () => {
    for (const [i, parents] of NUMBERS.entries()) {
      for (const [j, children] of NUMBERS.entries()) {
        for (const parent of parents) {
          for (const child of children) {
            const m = structuredClone(example);
            m.tables = m.tables.slice(0, 2);
            m.relations = m.relations.slice(0, 1);
            m.views = [];
            const [r] = m.relations;
            const put = (table: string, column: string, type: string) => {
              const c = m.tables.find((t) => t.name === table)?.columns.find((x) => x.name === column);
              Object.assign(c ?? {}, { type, identity: undefined, default: undefined });
            };
            put(r?.parent.table ?? "", r?.parent.columns[0] ?? "", parent);
            put(r?.child.table ?? "", r?.child.columns[0] ?? "", child);
            const found = checkDesign(m).filter((x) => x.relation !== undefined);
            const same = parent.split("(")[0] === child.split("(")[0];
            expect(
              found.map((x) => x.severity),
              `${parent} ← ${child}`,
            ).toEqual(j > i ? ["error"] : same ? [] : ["warning"]);
            // なぜだめかと、どう直すかを書く
            if (j > i) expect(found[0]?.message).toMatch(/失敗します。.*型をそろえてください/);
          }
        }
      }
    }
  });

  test("正しいモデルにはエラーを出さない", () => {
    expect(checkDesign(example)).toEqual([]);
    for (const m of [trickyModel(), trickyModel("Sales"), cyclicModel(), generateModel(50)]) {
      expect(checkDesign(validateModel(m)).filter((i) => i.severity === "error")).toEqual([]);
    }
    expect(checkDesign(trickyModel()).map((i) => i.message)).toEqual(["no_key: 主キーがありません"]);
  });

  const cases: [string, "error" | "warning", (m: Model) => void, RegExp][] = [
    [
      "参照先がユニークでない",
      "error",
      (m) => delete m.tables[0]?.primaryKey,
      /主キーでもユニークでもありません/,
    ],
    ["型が合わない", "error", (m) => setType(m, 1, 1, "uuid"), /型が合わず、参照できません/],
    ["型が違う", "warning", (m) => setType(m, 1, 1, "integer"), /型が違います/],
    ["整数でない自動採番", "error", (m) => setType(m, 0, 0, "text"), /自動採番にできるのは/],
    ["自動採番とデフォルト", "error", (m) => setDefault(m, 0, 0, "1"), /一緒に使えません/],
    ["型の誤り", "error", (m) => setType(m, 0, 1, "text(3)"), /括弧の指定は付けられません/],
    ["括弧が閉じていない型", "error", (m) => setType(m, 0, 1, "varchar(300"), /括弧が閉じていません/],
    ["組み込みでない型", "warning", (m) => setType(m, 0, 1, "citext"), /組み込みの型ではありません/],
    [
      "主キーと索引の名前の重複",
      "error",
      (m) => renameIndex(m, "customers_pkey"),
      /名前「customers_pkey」が重複/,
    ],
    ["テーブルと索引の名前の重複", "error", (m) => renameIndex(m, "customers"), /名前「customers」が重複/],
    [
      "外部キーと主キーの名前の重複",
      "error",
      (m) => patchRelation(m, { name: "orders_pkey" }),
      /別の制約と名前が重複/,
    ],
    ["必須の列への SET NULL", "warning", (m) => patchRelation(m, { onDelete: "setNull" }), /SET NULL/],
    ["長すぎる名前", "warning", (m) => renameIndex(m, "あ".repeat(22)), /63 バイトを超える/],
    ["予約されたスキーマ", "error", (m) => Object.assign(m, { schema: "pg_x" }), /予約/],
  ];
  test.each(cases)("%s", (_title, severity, change, expected) => {
    const m = structuredClone(example);
    change(m);
    const found = checkDesign(m).filter((i) => expected.test(i.message));
    expect(found.map((i) => i.severity)).toEqual([severity]);
  });
});

test("JavaScript の組み込みと同じ名前を使える", () => {
  const model = builtinNamesModel();
  expect(checkDesign(model)).toEqual([]);
  expect(serializeModel(parseModel(serializeModel(model)))).toBe(serializeModel(model));
  expect(referenceType("constructor")).toBe("constructor");
  expect(typeMistake("toString(3)")).toBeUndefined();
});

test("空のモデル", () => {
  expect(generateDdl(emptyModel("x"))).toBe("-- モデル: x\n-- PostgreSQL 用。kasasagi で生成\n");
});

function columnAt(m: Model, table: number, column: number) {
  const c = m.tables[table]?.columns[column];
  if (!c) throw new Error("カラムがない");
  return c;
}
function setType(m: Model, table: number, column: number, type: string) {
  columnAt(m, table, column).type = type;
}
function setDefault(m: Model, table: number, column: number, value: string) {
  columnAt(m, table, column).default = value;
}
function renameIndex(m: Model, name: string) {
  Object.assign(m.tables[1]?.indexes?.[0] ?? {}, { name });
}
function patchRelation(m: Model, patch: Partial<Model["relations"][number]>) {
  Object.assign(m.relations[0] ?? {}, patch);
}
