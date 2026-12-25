// 生成した DDL を、実際の MySQL で流す。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { checkDesign, generateDdl } from "../../../src/core/dialects/index.ts";
import { RESERVED } from "../../../src/core/dialects/mysql/ddl.ts";
import { ALIAS_NAMES, BUILTIN_TYPES, canonicalType } from "../../../src/core/dialects/mysql/types.ts";
import { parseModel } from "../../../src/core/file.ts";
import { emptyModel, type Model } from "../../../src/core/model.ts";
import { generateModel } from "../../generate.ts";
import { ACCEPTED, forMysql, REJECTED, trickyMysql } from "../../mysql-samples.ts";
import { builtinNamesModel, cyclicModel } from "../../samples.ts";
import { HOSTS, withDatabase } from "./server.ts";

const example = (name: string) =>
  forMysql(
    parseModel(readFileSync(new URL(`../../../examples/${name}.kasasagi.json`, import.meta.url), "utf8")),
  );
const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");

describe.each(HOSTS)("%s", (host) => {
  test.each<[string, Model]>([
    ["例 shop", example("shop")],
    ["例 library", example("library")],
    ["難しい組み合わせ", trickyMysql()],
    ["循環する参照", forMysql(cyclicModel())],
    ["組み込みと同じ名前", forMysql(builtinNamesModel())],
    ["100 テーブル", forMysql(generateModel(100))],
  ])("生成した DDL がエラーなく通る: %s", async (_title, model) => {
    expect(errors(model)).toEqual([]);
    await withDatabase(host, async (db, name) => {
      await db.query(generateDdl(model));
      const [rows] = await db.query(
        "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
        [name],
      );
      expect(rows).toEqual([{ n: model.tables.length }]);
    });
  });

  test("データベース名を指定すると、そのデータベースに作る", async () => {
    await withDatabase(host, async (db, name) => {
      const schema = `${name} 部`;
      try {
        await db.query(generateDdl(trickyMysql(schema)));
        const [rows] = await db.query(
          "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
          [schema],
        );
        expect(rows).toEqual([{ n: 4 }]);
      } finally {
        await db.query(`DROP DATABASE IF EXISTS \`${schema}\``);
      }
    });
  });

  test("引用符が要る語を、すべて把握している", async () => {
    await withDatabase(host, async (db) => {
      const [rows] = await db.query(
        "SELECT LOWER(WORD) AS word FROM information_schema.KEYWORDS WHERE RESERVED = 1",
      );
      expect((rows as { word: string }[]).map((r) => r.word).filter((w) => !RESERVED.has(w))).toEqual([]);
    });
  });

  test("型の別名と組み込みの型の一覧が、MySQL と一致する", async () => {
    const lengths: Record<string, string> = {
      varchar: "(9)",
      varbinary: "(9)",
      enum: "('a')",
      set: "('a')",
    };
    await withDatabase(host, async (db) => {
      for (const name of [...ALIAS_NAMES, ...BUILTIN_TYPES]) {
        if (name === "vector" && host.endsWith("84")) continue;
        const type = `${name}${lengths[canonicalType(name).split("(")[0] as string] ?? ""}`;
        await db.query(`CREATE TABLE x (c ${type})`);
        const [rows] = await db.query("SHOW COLUMNS FROM x");
        const found = (rows as { Type: string }[])[0]?.Type as string;
        const expected = canonicalType(type) === "serial" ? "bigint unsigned" : canonicalType(type);
        expect(canonicalType(found), name).toBe(expected);
        await db.query("DROP TABLE x");
      }
    });
  });

  test("検査でエラーにした設計は、MySQL も実際に断る", async () => {
    await withDatabase(host, async (db, name) => {
      const passed: string[] = [];
      for (const [title, part] of REJECTED) {
        const model = { ...emptyModel("x", "mysql"), ...part };
        expect(errors(model).length, title).toBeGreaterThan(0);
        const accepted = await db.query(generateDdl(model)).then(
          () => true,
          () => false,
        );
        if (accepted) passed.push(title);
        await db.query(`DROP DATABASE ${name}; CREATE DATABASE ${name}; USE ${name}`);
      }
      expect(passed).toEqual([]);
    });
  });

  test("検査が通した設計は、MySQL も受け付ける", async () => {
    await withDatabase(host, async (db, name) => {
      for (const [title, part] of ACCEPTED) {
        const model = { ...emptyModel("x", "mysql"), ...part };
        expect(errors(model), title).toEqual([]);
        await db.query(generateDdl(model)).catch((e) => {
          throw new Error(`${title}: ${e.message}`);
        });
        await db.query(`DROP DATABASE ${name}; CREATE DATABASE ${name}; USE ${name}`);
      }
    });
  });
});
