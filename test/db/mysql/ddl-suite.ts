// 生成した DDL を、実際の MySQL と MariaDB で流す。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { checkDesign, generateDdl } from "../../../src/core/dialects/index.ts";
import { ALIAS_NAMES, canonicalType } from "../../../src/core/dialects/mysql/types.ts";
import { parseModel } from "../../../src/core/file.ts";
import { emptyModel, type Model } from "../../../src/core/model.ts";
import { generateModel } from "../../generate.ts";
import { builtinNamesModel, cyclicModel } from "../../samples.ts";
import { withDatabase } from "./server.ts";
import type { Target } from "./target.ts";

const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");

/** 一部の版にしかない型 */
function missingTypes(host: string): string[] {
  if (/84$/.test(host)) return ["vector"];
  if (host === "mariadb-118") return ["xmltype"];
  return host === "mariadb-114" ? ["vector", "xmltype"] : [];
}

export function testDdl({ source, hosts, convert, tricky, rejected, accepted }: Target): void {
  const example = (name: string) =>
    convert(
      parseModel(readFileSync(new URL(`../../../examples/${name}.kasasagi.json`, import.meta.url), "utf8")),
    );
  describe.each(hosts)("%s", (host) => {
    test.each<[string, Model]>([
      ["例 shop", example("shop")],
      ["例 library", example("library")],
      ["難しい組み合わせ", tricky()],
      ["循環する参照", convert(cyclicModel())],
      ["組み込みと同じ名前", convert(builtinNamesModel())],
      ["100 テーブル", convert(generateModel(100))],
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
          await db.query(generateDdl(tricky(schema)));
          const [rows] = await db.query(
            "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
            [schema],
          );
          expect(rows).toEqual([{ n: tricky().tables.length }]);
        } finally {
          await db.query(`DROP DATABASE IF EXISTS \`${schema}\``);
        }
      });
    });

    test("型の別名と組み込みの型の一覧が、本物と一致する", async () => {
      const lengths: Record<string, string> = {
        varchar: "(9)",
        varbinary: "(9)",
        enum: "('a')",
        set: "('a')",
        vector: "(3)",
      };
      await withDatabase(host, async (db) => {
        for (const name of [...ALIAS_NAMES, ...source.product.types]) {
          if (missingTypes(host).includes(name)) continue;
          const type = `${source.product.typeNames.get(name) ?? name}${lengths[canonicalType(name).split("(")[0] as string] ?? ""}`;
          await db.query(`CREATE TABLE x (c ${type})`);
          const [rows] = await db.query("SHOW COLUMNS FROM x");
          const found = (rows as { Type: string }[])[0]?.Type as string;
          // 別の型として保存されるもの
          const stored = new Map([["serial", "bigint unsigned"]]);
          if (source.product.database === "mariadb") stored.set("json", "longtext");
          const expected = stored.get(canonicalType(type)) ?? canonicalType(type);
          expect(canonicalType(found), name).toBe(expected);
          await db.query("DROP TABLE x");
        }
      });
    });

    test("検査でエラーにした設計は、本物も実際に断る", async () => {
      await withDatabase(host, async (db, name) => {
        const passed: string[] = [];
        for (const [title, part] of rejected) {
          const model = { ...emptyModel("x", source.product.database), ...part };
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

    test("検査が通した設計は、本物も受け付ける", async () => {
      await withDatabase(host, async (db, name) => {
        for (const [title, part] of accepted) {
          const model = { ...emptyModel("x", source.product.database), ...part };
          expect(errors(model), title).toEqual([]);
          await db.query(generateDdl(model)).catch((e) => {
            throw new Error(`${title}: ${e.message}`);
          });
          await db.query(`DROP DATABASE ${name}; CREATE DATABASE ${name}; USE ${name}`);
        }
      });
    });
  });
}
