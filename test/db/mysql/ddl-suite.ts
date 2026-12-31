// 生成した DDL を、実際の MySQL と MariaDB で流す。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { generateDdl } from "../../../src/core/dialects/index.ts";
import { relationsInOrder } from "../../../src/core/dialects/mysql/ddl.ts";
import { ALIAS_NAMES, canonicalType } from "../../../src/core/dialects/mysql/types.ts";
import { parseModel } from "../../../src/core/file.ts";
import { emptyModel, type Model, relationKey } from "../../../src/core/model.ts";
import { generateModel } from "../../generate.ts";
import { compositeReference, type ParentKeys, serialReference } from "../../mysql-samples.ts";
import { builtinNamesModel, cyclicModel } from "../../samples.ts";
import { checkDesign } from "../../texts.ts";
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

    test("外部キーの参照先のカラムの並びの判定が、本物と一致する", async () => {
      const parents: ParentKeys[] = [
        { primary: "abc" },
        { uniqueIndexes: ["aBc"] },
        { primary: "ab", uniques: ["ba"] },
        { primary: "ab", uniqueIndexes: ["Ba"] },
        ...["b", "bc", "bA", "bac", "cb"].map((index) => ({ primary: "ab", indexes: [index] })),
        ...["c", "cb", "b"].map((index) => ({ primary: "abc", indexes: [index] })),
        { uniques: ["ab"], indexes: ["b"] },
        { uniques: ["ab"], indexes: ["b"], nullable: true },
        { uniques: ["bc", "ab"], indexes: ["b"] },
        { primary: "c", uniques: ["ab"], indexes: ["b"] },
      ];
      const orders = (key: string): string[] =>
        key === "" ? [""] : [...key].flatMap((c) => orders(key.replace(c, "")).map((rest) => c + rest));
      await withDatabase(host, async (db, name) => {
        const wrong: string[] = [];
        let refused = 0;
        for (const keys of parents) {
          const key = keys.primary && keys.primary.length > 1 ? keys.primary : keys.uniques?.at(-1);
          // 同じ親を、並びごとに別の子から参照する
          const parts = orders(key ?? "abc").map((order) => ({ order, ...compositeReference(order, keys) }));
          const model: Model = {
            ...emptyModel("x", source.product.database),
            tables: parts.flatMap(({ order, tables = [] }, i) =>
              tables.slice(i === 0 ? 0 : 1).map((t) => (t.name === "t" ? { ...t, name: order } : t)),
            ),
            relations: parts.flatMap(({ order, relations = [] }) =>
              relations.map((r) => ({ ...r, name: `f_${order}`, child: { ...r.child, table: order } })),
            ),
          };
          const found = new Set(errors(model).map((i) => i.relation));
          const [tables, ...foreignKeys] = generateDdl(model).split(/(?=^ALTER TABLE )/m);
          await db.query(tables as string);
          expect(foreignKeys.length).toBe(parts.length);
          for (const [i, r] of relationsInOrder(model).entries()) {
            const accepted = await db.query(foreignKeys[i] as string).then(
              () => true,
              () => false,
            );
            if (!accepted) refused++;
            if (accepted === found.has(relationKey(r)))
              wrong.push(`${JSON.stringify(keys)} ${r.parent.columns}: ${accepted ? "通る" : "失敗する"}`);
          }
          await db.query(`DROP DATABASE ${name}; CREATE DATABASE ${name}; USE ${name}`);
        }
        expect(wrong).toEqual([]);
        expect(refused).toBeGreaterThan(5);
      });
    });

    test("ユニークにするのは serial だけで、自動採番のカラムには何も付けない", async () => {
      const numbered = { type: "bigint unsigned", notNull: true, identity: "byDefault" } as const;
      const plain = { indexes: [{ name: "i", columns: [{ name: "n" }] }] };
      const isUnique = async (part: Partial<Model>) => {
        const model = { ...emptyModel("x", source.product.database), ...part };
        const notKey = errors(model).some((i) => /主キーでもユニークでもありません/.test(i.message));
        const [tables] = generateDdl(model).split(/(?=^ALTER TABLE )/m);
        return withDatabase(host, async (db) => {
          await db.query(tables as string);
          const [rows] = await db.query(
            `SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
             AND TABLE_NAME = 'p' GROUP BY INDEX_NAME
             HAVING MAX(NON_UNIQUE) = 0 AND GROUP_CONCAT(COLUMN_NAME) = 'n'`,
          );
          return { real: (rows as unknown[]).length > 0, checked: !notKey };
        });
      };
      expect(await isUnique(serialReference())).toEqual({ real: true, checked: true });
      expect(await isUnique(serialReference(numbered, plain))).toEqual({ real: false, checked: false });
      const both = { uniques: [{ name: "u", columns: ["n", "id"] }] };
      expect(await isUnique(serialReference(numbered, both))).toEqual({ real: false, checked: false });
      // キーのない自動採番は、テーブルを作れない
      const alone = { ...emptyModel("x", source.product.database), ...serialReference(numbered) };
      await withDatabase(host, async (db) => {
        await expect(db.query(generateDdl(alone))).rejects.toThrow(/there can be only one auto column/);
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
