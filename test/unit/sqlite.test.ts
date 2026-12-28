// SQLite の DDL、検査、型、SQL の読み取り。本物の SQLite(Node.js に同梱)で流して確かめる。
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { NOTE_NAMES } from "../../src/core/dialects/note-text.ts";
import { ident } from "../../src/core/dialects/sqlite/ddl.ts";
import { parseCreateTable, splitStatements } from "../../src/core/dialects/sqlite/parse.ts";
import { affinity, canonicalType, typeProblem } from "../../src/core/dialects/sqlite/types.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { generateModel } from "../generate.ts";
import { builtinNamesModel, cyclicModel } from "../samples.ts";
import { ACCEPTED, forSqlite, REJECTED, trickySqlite } from "../sqlite-samples.ts";
import { checkDesign, say } from "../texts.ts";

const example = (name: string) =>
  forSqlite(
    parseModel(readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8")),
  );
const file = (name: string) => `../frozen/sqlite/${name}`;
const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");
const run = (sql: string) => {
  const db = new DatabaseSync(":memory:");
  db.exec(sql);
  return db;
};

test.each<[string, () => Model]>([
  ["shop", () => example("shop")],
  ["tricky", trickySqlite],
])("DDL と保存するファイル: %s", async (name, model) => {
  await expect(generateDdl(model())).toMatchFileSnapshot(file(`${name}.sql`));
  const text = serializeModel(model());
  await expect(text).toMatchFileSnapshot(file(`${name}.kasasagi.json`));
  expect(serializeModel(parseModel(text))).toBe(text);
});

test.each<[string, Model]>([
  ["例 shop", example("shop")],
  ["例 library", example("library")],
  ["難しい組み合わせ", trickySqlite()],
  ["循環する参照", forSqlite(cyclicModel())],
  ["組み込みと同じ名前", forSqlite(builtinNamesModel())],
  ["100 テーブル", forSqlite(generateModel(100))],
])("生成した DDL がエラーなく通り、外部キーも正しい: %s", (_title, model) => {
  expect(errors(model)).toEqual([]);
  const db = run(generateDdl(model));
  const count = db.prepare(
    "select count(*) as n from sqlite_schema where type = 'table' and name not like 'sqlite_%'",
  );
  expect(count.get()?.n).toBe(model.tables.length);
  // 参照先がないか、ユニークでなければ、ここで失敗する
  expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
});

test("検査でエラーにした設計は、SQLite も実際に断る", () => {
  const passed = REJECTED.filter(([title, part]) => {
    const model = { ...emptyModel("x", "sqlite"), ...part };
    expect(errors(model).length, title).toBeGreaterThan(0);
    try {
      run(generateDdl(model));
      return true;
    } catch {
      return false;
    }
  });
  expect(passed.map(([title]) => title)).toEqual([]);
});

test("検査が通した設計は、SQLite も受け付ける", () => {
  for (const [title, part] of ACCEPTED) {
    const model = { ...emptyModel("x", "sqlite"), ...part };
    expect(errors(model), title).toEqual([]);
    expect(() => run(generateDdl(model)), title).not.toThrow();
  }
});

test("ユニークでない参照先は、行を追加できないので、エラーとして知らせる", () => {
  const model: Model = {
    ...emptyModel("x", "sqlite"),
    tables: ["p", "c"].map((name) => ({ name, columns: [{ name: "a", type: "integer" }] })),
    relations: [
      {
        name: "fk",
        parent: { table: "p", columns: ["a"] },
        child: { table: "c", columns: ["a"] },
        childCardinality: "0..n",
      },
    ],
  };
  expect(errors(model).map((i) => i.message)).toEqual([expect.stringMatching(/行を追加できません/)]);
  const db = run(`pragma foreign_keys = on; ${generateDdl(model)}`);
  expect(() => db.exec("insert into p values (1); insert into c values (1)")).toThrow(/foreign key mismatch/);
});

test("設計の検査", async () => {
  const lines = [...REJECTED, ...ACCEPTED].map(([title, part]) =>
    JSON.stringify([title, ...checkDesign({ ...emptyModel("x", "sqlite"), ...part })]),
  );
  await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(file("check.jsonl"));
});

test("自動採番と、主キーの NULL", () => {
  const db = run(generateDdl(trickySqlite()));
  db.exec(
    `insert into "order" ("Mixed Case", "金額") values ('a', 1), ('b', 2); insert into shipments (id) values (null)`,
  );
  expect(db.prepare(`select max("select") as n from "order"`).get()?.n).toBe(2);
  expect(() => db.exec(`insert into "明細" ("order") values (1)`)).toThrow(/NOT NULL/);
});

describe("型", () => {
  test("値の扱いは、SQLite が決めるものと同じ", () => {
    const types = [
      "integer",
      "BIGINT",
      "varchar(9)",
      "clob",
      "blob",
      "double",
      "float",
      "decimal(9,2)",
      "uuid",
      "point",
      "date",
    ];
    const db = run(`create table t (${types.map((t, i) => `c${i} ${t}`).join(", ")})`);
    db.exec(`insert into t values (${types.map(() => "'12'").join(", ")})`);
    const stored =
      db.prepare(`select ${types.map((_, i) => `typeof(c${i}) as c${i}`).join(", ")} from t`).get() ?? {};
    const expected = { integer: "integer", numeric: "integer", text: "text", blob: "text", real: "real" };
    expect(Object.values(stored)).toEqual(types.map((t) => expected[affinity(t)]));
  });
  test("書き方の違いをそろえ、使えない文字を断る", () => {
    expect(["INTEGER", "Decimal ( 10 , 2 )", "double  precision"].map(canonicalType)).toEqual([
      "integer",
      "decimal(10,2)",
      "double precision",
    ]);
    const bad = ["int; drop table x", "int -- x", "enum('a')", "int[]", '"x"', "a\nb"];
    expect(bad.map(typeProblem).filter((p) => p === undefined)).toEqual([]);
  });
});

test("識別子は、必要なときだけ引用符で囲む", () => {
  expect(["orders", "Order_1", "ORDER", "顧客", 'a"b', "1a"].map(ident)).toEqual([
    ...["orders", "Order_1", '"ORDER"', '"顧客"', '"a""b"', '"1a"'],
  ]);
});

describe("SQL の読み取り", () => {
  test("文に分ける。文字列、コメント、引用符、トリガーの中の ; では分けない", () => {
    const statements = [
      "create table a (x text default ';', \"y;\" int, [z;] int, `w;` int /* ; */ -- ;\n)",
      "create trigger t after insert on a begin select case when 1 then 2 end; update a set x = 1; end",
      "create temp trigger u after insert on a begin select 1; end",
      "insert into a values ('begin')",
    ];
    const split = (sql: string) => [...splitStatements(sql)].map((s) => s.text);
    expect(split(`;;${statements.join(";\n")};\n-- 終わり`)).toEqual(statements);
    expect(split("create table 'x")).toEqual(["create table 'x"]);
    expect(split("")).toEqual([]);
  });

  test("大きな入力や、閉じない引用符でも、すぐに終わる", () => {
    const started = Date.now();
    const long = "x".repeat(10_000_000);
    expect([...splitStatements(`insert into t values('${long}'); select 1`)]).toHaveLength(2);
    for (const part of ["'", '"a', "''", "/* ", "[", "(", "-- a\n"]) {
      parseCreateTable(`create table t(a ${part.repeat(200_000)}`);
    }
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test("コメントは、同じ行の前にあるカラムか、次のカラムのものとして読む", () => {
    const parsed = parseCreateTable(`create table t /* 表の説明 */ (
      -- 上のコメント
      a int, -- 後ろのコメント
      b int not null /* 途中 */ default (1),
      /*
       * 2 行の
       * コメント
       */
      "C" text, d text -- 最後
      , constraint u unique (a) -- 制約の説明
    ) -- 外`);
    expect(parsed?.comment).toBe("表の説明");
    expect(Object.fromEntries(parsed?.columnComments ?? [])).toEqual({
      a: "上のコメント\n後ろのコメント",
      b: "途中",
      c: "2 行の\nコメント",
      d: "最後",
    });
  });

  test("制約の名前と、モデルで扱えない指定を読む", () => {
    const parsed = parseCreateTable(`create table t(
      a integer constraint "p k" primary key autoincrement constraint c1 check (a > 0 and (a < 9)),
      b text collate nocase constraint u1 unique on conflict replace constraint f1 references p(x) on delete cascade,
      c int not null references q deferrable initially deferred, "primary" int,
      constraint 'u 2' unique (b, c desc), foreign key (c, b) references r (x, y), check (b <> 'constraint x unique (a)')
    ) without rowid`);
    expect(parsed?.constraints).toEqual([
      { kind: "primary", name: "p k", columns: ["a"] },
      { kind: "unique", name: "u1", columns: ["b"] },
      { kind: "foreign", name: "f1", columns: ["b"] },
      { kind: "foreign", name: undefined, columns: ["c"] },
      { kind: "unique", name: "u 2", columns: ["b", "c"] },
      { kind: "foreign", name: undefined, columns: ["c", "b"] },
    ]);
    expect(parsed?.autoincrement).toBe(true);
    expect(parsed?.others.map((o) => [say(NOTE_NAMES[o.code]), o.column, o.text])).toEqual([
      ["CHECK 制約", "a", "check (a > 0 and (a < 9))"],
      ["照合順序", "b", "collate nocase"],
      ["制約の指定", "b", "on conflict replace"],
      ["制約の指定", "c", "deferrable initially deferred"],
      ["CHECK 制約", undefined, "check (b <> 'constraint x unique (a)')"],
    ]);
  });
});
