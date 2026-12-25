// ビューの DDL と、SELECT 文から読み取った元のテーブルとカラムを、実際の MySQL と MariaDB で確かめる。
import type { Connection } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import { checkDesign, generateDdl } from "../../../src/core/dialects/index.ts";
import type { Model } from "../../../src/core/model.ts";
import { readQuery } from "../../../src/core/sql/query.ts";
import { MYSQL_QUERY } from "../../../src/core/sql/syntaxes.ts";
import { COMMON, MYSQL, mysqlViews, NOT_UPDATABLE, REJECTED_VIEWS, shopTables } from "../../view-samples.ts";
import { withDatabase } from "./server.ts";
import type { Target } from "./target.ts";

type Row = Record<string, string>;
const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");
const select = async (db: Connection, sql: string, values: string[] = []): Promise<Row[]> =>
  (await db.query(sql, values))[0] as Row[];
const known = new Set([...shopTables().tables.map((t) => t.name), "base_view"]);
const tablesOf = (sql: string) =>
  [...new Set(readQuery(sql, MYSQL_QUERY).sources.map((s) => s.path.at(-1)?.text.toLowerCase() ?? ""))]
    .filter((n) => known.has(n))
    .sort();

export function testViews({ source, hosts, convert }: Target): void {
  const isMysql = source.product.database === "mysql";
  describe.each(hosts)("%s", (host) => {
    test("元になるテーブルとカラムの名前が、DB のものと一致する", async () => {
      await withDatabase(host, async (db, name) => {
        await db.query(generateDdl(convert(shopTables())));
        const wrong: unknown[] = [];
        for (const sql of [...COMMON, ...MYSQL]) {
          await db.query(`create view v as ${sql}\n`);
          const [found] = await select(
            db,
            "select VIEW_DEFINITION as text from information_schema.VIEWS where TABLE_SCHEMA = ? and TABLE_NAME = 'v'",
            [name],
          );
          const text = found?.text ?? "";
          // MariaDB には依存の記録がないので、DB が書き直した文と比べる
          const used = isMysql
            ? await select(
                db,
                "select distinct TABLE_NAME as t from information_schema.VIEW_TABLE_USAGE where VIEW_SCHEMA = ? and VIEW_NAME = 'v'",
                [name],
              )
            : tablesOf(text).map((t) => ({ t }));
          const expected = used.map((r) => r.t ?? "").sort();
          for (const s of [sql, text]) {
            const { problem } = readQuery(s, MYSQL_QUERY);
            const actual = tablesOf(s);
            if (problem || actual.join() !== expected.join()) wrong.push({ s, problem, actual, expected });
          }
          const columns = await select(
            db,
            "select COLUMN_NAME as c from information_schema.COLUMNS where TABLE_SCHEMA = ? and TABLE_NAME = 'v' order by ORDINAL_POSITION",
            [name],
          );
          const names = readQuery(sql, MYSQL_QUERY).outputs?.map((o) => o.name?.toLowerCase());
          const same =
            !names ||
            (names.length === columns.length &&
              names.every((n, i) => !n || n === columns[i]?.c?.toLowerCase()));
          if (!same) wrong.push({ sql, names, columns });
          await db.query("drop view v");
        }
        expect(wrong).toEqual([]);
      });
    });

    test.each([false, true])("生成した DDL が通り、設計のとおりにできる(DB 名の指定: %s)", async (named) => {
      await withDatabase(host, async (db, name) => {
        const schema = named ? `${name} 部` : undefined;
        const model = mysqlViews(convert, schema);
        expect(errors(model)).toEqual([]);
        try {
          await db.query(generateDdl(model));
          const rows = await select(
            db,
            "select TABLE_NAME as name, CHECK_OPTION as checked, SECURITY_TYPE as security from information_schema.VIEWS where TABLE_SCHEMA = ?",
            [schema ?? name],
          );
          expect(rows).toHaveLength(model.views.length);
          for (const v of model.views) {
            const found = rows.find((r) => r.name === v.name);
            expect(found?.checked).toBe(v.checkOption?.toUpperCase() ?? "NONE");
            expect(found?.security).toBe(v.security ? "INVOKER" : "DEFINER");
            const columns = await select(
              db,
              "select COLUMN_NAME as c from information_schema.COLUMNS where TABLE_SCHEMA = ? and TABLE_NAME = ? order by ORDINAL_POSITION",
              [schema ?? name, v.name],
            );
            if (v.columns.length > 0) expect(columns.map((r) => r.c)).toEqual(v.columns.map((c) => c.name));
          }
        } finally {
          if (schema) await db.query(`DROP DATABASE IF EXISTS \`${schema}\``);
        }
      });
    });

    test("検査でエラーにした設計は、本物も実際に断る", async () => {
      await withDatabase(host, async (db, name) => {
        const passed: string[] = [];
        for (const [title, views] of [...REJECTED_VIEWS, ...NOT_UPDATABLE]) {
          const model: Model = { ...convert(shopTables()), views };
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
  });
}
