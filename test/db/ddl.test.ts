// 生成した DDL を、実際の PostgreSQL で流す。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { checkDesign } from "../../src/core/dialects/postgresql/check.ts";
import { generateDdl, ident, RESERVED } from "../../src/core/dialects/postgresql/ddl.ts";
import {
  ALIAS_NAMES,
  BUILTIN_TYPES,
  canonicalType,
  isSerial,
} from "../../src/core/dialects/postgresql/types.ts";
import { parseModel } from "../../src/core/file.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { generateModel } from "../generate.ts";
import { cyclicModel, trickyModel } from "../samples.ts";
import { HOSTS, withDatabase } from "./server.ts";

const example = (name: string) =>
  parseModel(readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8"));

describe.each(HOSTS)("%s", (host) => {
  test.each<[string, Model]>([
    ["例 shop", example("shop")],
    ["例 library", example("library")],
    ["難しい組み合わせ", trickyModel()],
    ["public 以外のスキーマ", trickyModel("Sales 部")],
    ["循環する参照", cyclicModel()],
    ["100 テーブル", generateModel(100)],
  ])("生成した DDL がエラーなく通る: %s", async (_title, model) => {
    await withDatabase(host, async (db) => {
      await db.query(generateDdl(model));
      const { rows } = await db.query("select count(*)::int as n from pg_tables where schemaname = $1", [
        model.schema,
      ]);
      expect(rows[0].n).toBe(model.tables.length);
    });
  });

  test("引用符が要る語を、すべて把握している", async () => {
    await withDatabase(host, async (db) => {
      const { rows } = await db.query("select word from pg_get_keywords() where catcode <> 'U'");
      expect(rows.map((r) => r.word).filter((w) => !RESERVED.has(w))).toEqual([]);
      const odd = ["user", "Abc", "a b", 'a"b', "顧客", "1a", "a$b", "_x"];
      const quoted = await db.query("select quote_ident(x) as q from unnest($1::text[]) as x", [odd]);
      for (const [i, r] of quoted.rows.entries()) {
        const name = odd[i] as string;
        // $ は引用符なしでも使えるが、quote_ident は囲む。どちらも正しい
        if (name !== "a$b") expect(ident(name)).toBe(r.q);
      }
    });
  });

  test("型の別名と組み込みの型の一覧が、PostgreSQL と一致する", async () => {
    await withDatabase(host, async (db) => {
      const names = [...ALIAS_NAMES, ...BUILTIN_TYPES].filter((n) => !isSerial(n));
      const { rows } = await db.query(
        "select x, format_type(to_regtype(x)::oid, null) as full from unnest($1::text[]) as x",
        [names],
      );
      for (const { x, full } of rows) expect(full && canonicalType(full), x).toBe(canonicalType(x));
    });
  });

  test("数値どうしの参照は、検査でエラーにした組だけを、PostgreSQL も断る", async () => {
    const types = "smallint,integer,bigint,numeric,numeric(10,2),numeric(12,4),real,double precision";
    const list = types.split(/,(?!\d)/);
    await withDatabase(host, async (db) => {
      const wrong: string[] = [];
      for (const parent of list) {
        for (const child of list) {
          const model: Model = {
            ...emptyModel("x"),
            tables: [
              { name: "p", columns: [{ name: "c", type: parent }], primaryKey: { columns: ["c"] } },
              { name: "t", columns: [{ name: "c", type: child }], primaryKey: { columns: ["c"] } },
            ],
            relations: [
              {
                name: "f",
                parent: { table: "p", columns: ["c"] },
                child: { table: "t", columns: ["c"] },
                childCardinality: "0..1",
              },
            ],
          };
          const refused = checkDesign(model).some((i) => i.severity === "error");
          const failed = await db.query(generateDdl(model)).then(
            () => false,
            () => true,
          );
          if (refused !== failed) wrong.push(`${parent} ← ${child}: 検査 ${refused}、DB ${failed}`);
          await db.query("rollback; drop table if exists t, p");
        }
      }
      expect(wrong).toEqual([]);
    });
  });

  test("検査でエラーにした設計は、PostgreSQL も実際に断る", async () => {
    const broken: [string, Partial<Model["tables"][number]["columns"][number]>][] = [
      ["整数でない自動採番", { type: "text", identity: "always" }],
      ["自動採番とデフォルト", { type: "integer", identity: "always", default: "1" }],
      ["serial とデフォルト", { type: "serial", default: "1" }],
      ["text(3)", { type: "text(3)" }],
      ["varchar(0)", { type: "varchar(0)" }],
      ["numeric(0)", { type: "numeric(0)" }],
      ["integer(4)", { type: "integer(4)" }],
      ["varchar(300", { type: "varchar(300" }],
      ["timestamp(3", { type: "timestamp(3" }],
    ];
    await withDatabase(host, async (db) => {
      for (const [title, column] of broken) {
        const model: Model = {
          ...emptyModel("x"),
          tables: [{ name: "t", columns: [{ name: "c", ...column }] }],
        };
        expect(
          checkDesign(model).some((i) => i.severity === "error"),
          title,
        ).toBe(true);
        await expect(db.query(generateDdl(model)), title).rejects.toThrow();
      }
      const wrong = structuredClone(example("shop"));
      Object.assign(wrong.tables[1]?.columns[1] ?? {}, { type: "uuid" });
      expect(checkDesign(wrong).some((i) => i.severity === "error")).toBe(true);
      await expect(db.query(generateDdl(wrong))).rejects.toThrow(/foreign key/);
    });
  });
});
