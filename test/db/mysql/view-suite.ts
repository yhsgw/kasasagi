// ビューの DDL と、SELECT 文から読み取った元のテーブルとカラムを、実際の MySQL と MariaDB で確かめる。
import { randomBytes } from "node:crypto";
import type { Connection } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import type { Skipped } from "../../../src/core/dialects/dialect.ts";
import { generateDdl } from "../../../src/core/dialects/index.ts";
import { modelFromDefinition } from "../../../src/core/dialects/mysql/catalog.ts";
import { serializeModel } from "../../../src/core/file.ts";
import type { Model } from "../../../src/core/model.ts";
import { readQuery } from "../../../src/core/sql/query.ts";
import { MYSQL_QUERY } from "../../../src/core/sql/syntaxes.ts";
import { viewSources } from "../../../src/core/views.ts";
import { readDefinition } from "../../../src/server/import/mysql.ts";
import { differencesFrom } from "../../compare-samples.ts";
import { written } from "../../notes.ts";
import { checkDesign } from "../../texts.ts";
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
  const importFrom = async (host: string, database: string, login: object = { user: "root" }) =>
    modelFromDefinition(source, "x", await readDefinition(source, { host, database, ...login }));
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

    test("取り込んで DDL に出し、別の名前の DB に作っても、同じ定義になる", async () => {
      await withDatabase(host, async (db, name) => {
        await db.query(generateDdl(mysqlViews(convert)));
        const all = [...COMMON, ...MYSQL];
        for (const [i, sql] of all.entries()) await db.query(`create view v${i} as ${sql}\n`);
        const { model: first, skipped } = await importFrom(host, name);
        expect(written(skipped).map((s) => `${s.kind} ${s.name}`)).toEqual(["ビューの作成者 root@%"]);
        const own = mysqlViews(convert);
        const known = {
          ...first,
          views: first.views.filter((v) => own.views.some((o) => o.name === v.name)),
        };
        expect(differencesFrom(own, known)).toEqual([]);
        expect(first.views).toHaveLength(all.length + mysqlViews(convert).views.length);
        expect(errors(first)).toEqual([]);
        expect(first.views.flatMap((v) => v.sql).join("\n")).not.toContain(name);
        const done = first.views.find((v) => v.name === "done_orders");
        expect(done).toMatchObject({ security: "invoker", checkOption: "local" });
        expect(done?.columns.map((c) => c.name)).toEqual(["id", "amount"]);

        await withDatabase(host, async (other, database) => {
          // DB が書き直した文を流すと、カンマの結合に括弧が増えることがある。次からは変わらない
          await other.query(generateDdl(first));
          const { model: second } = await importFrom(host, database);
          const names = (m: Model) => m.views.map((v) => [v.name, v.columns, v.security, v.checkOption]);
          expect(names(second)).toEqual(names(first));
          expect(viewSources(second)).toEqual(viewSources(first));
          await withDatabase(host, async (third, last) => {
            await third.query(generateDdl(second));
            expect(serializeModel((await importFrom(host, last)).model)).toBe(serializeModel(second));
          });
        });
      });
    });

    test("DB と同じ名前のテーブルがあっても、DB の名前だけを外し、別の名前の DB に作れる", async () => {
      await withDatabase(host, async (db, name) => {
        await withDatabase(host, async (outside, other) => {
          await outside.query(`CREATE TABLE ${name} (id int); INSERT INTO ${name} VALUES (7);
            CREATE TABLE mirror (id int); INSERT INTO mirror VALUES (8)`);
          await db.query(`
            CREATE TABLE ${name} (id int PRIMARY KEY, ${name} int);
            CREATE TABLE b (${name}_id int);
            CREATE VIEW v0 AS SELECT id FROM ${name};
            CREATE VIEW v1 AS SELECT ${name}.id FROM ${name} WHERE ${name}.${name} > 1;
            CREATE VIEW v2 AS SELECT s.id FROM ${name} s JOIN b ON b.${name}_id = s.id;
            CREATE VIEW v3 AS SELECT ${name}.id FROM ${name} ${name} WHERE id IN (SELECT ${name}_id FROM b);
            CREATE VIEW v4 AS SELECT x.id FROM (SELECT id FROM ${name}.${name}) x;
            CREATE VIEW v5 AS SELECT o.id FROM ${other}.${name} o;
            CREATE VIEW v6 AS SELECT ${name}.id FROM ${other}.${name};
            CREATE VIEW mirror AS SELECT m.id FROM ${other}.mirror m`);
          const { model, skipped } = await importFrom(host, name);
          expect(written(skipped).map((s) => `${s.kind} ${s.name}`)).toEqual(["ビューの作成者 root@%"]);
          for (const view of ["v0", "v1", "v2", "v3", "v4"])
            expect(viewSources(model).get(view), view).toContain(name);
          // 別の DB の、同じ名前のテーブルを読むビューを、循環とみなさない
          expect(viewSources(model).get("mirror")).toEqual([]);
          expect(errors(model)).toEqual([]);

          await withDatabase(host, async (copy, database) => {
            await copy.query(generateDdl(model));
            // 元の DB がなくても動くことを、行の数ではなく中身で確かめる
            await db.query(`DROP DATABASE ${name}`);
            await copy.query(`INSERT INTO ${name} VALUES (1, 1), (2, 2); INSERT INTO b VALUES (2)`);
            const ids: unknown[] = [];
            for (const v of model.views) {
              ids.push((await select(copy, `SELECT id FROM ${v.name} ORDER BY id`)).map((r) => r.id));
            }
            expect(ids).toEqual([[8], [1, 2], [2], [2], [2], [1, 2], [7], [7]]);
            const again = await importFrom(host, database);
            expect(again.model.views).toEqual(model.views);
          });
        });
      });
    });

    test("読めないビューと、表せない指定を、黙って落とさずに知らせる", async () => {
      await withDatabase(host, async (db, name) => {
        const user = `view_reader_${process.pid}`;
        const password = randomBytes(12).toString("hex");
        await db.query(`
          CREATE TABLE t (id int PRIMARY KEY, code varchar(10) COMMENT '記号');
          CREATE TABLE gone (id int);
          CREATE ALGORITHM = MERGE VIEW merged AS SELECT id, code FROM t;
          CREATE VIEW aliased AS SELECT ${name}.id FROM t ${name};
          CREATE VIEW broken AS SELECT id FROM gone;
          DROP TABLE gone;
          DROP USER IF EXISTS ${user}; CREATE USER ${user} IDENTIFIED BY '${password}';
          GRANT REFERENCES ON ${name}.* TO ${user}; GRANT SELECT, SHOW VIEW ON ${name}.merged TO ${user}`);
        const lines = (skipped: readonly Skipped[]) => written(skipped).map((s) => `${s.kind} ${s.name}`);
        try {
          const all = await importFrom(host, name);
          expect(lines(all.skipped)).toEqual(
            [
              "カラムを読めなかったビュー broken",
              "データベース名の残るビュー aliased",
              "ビューの作成者 root@%",
              ...(isMysql ? [] : ["ビューの指定 merged"]),
              // ほかの利用者に付けた、ビューの権限
              "権限 TABLES",
            ].sort(),
          );
          const columns = all.model.views.find((v) => v.name === "merged")?.columns;
          expect(columns?.[1]).toMatchObject({ name: "code", logicalName: "記号", type: "varchar(10)" });

          // 定義を読む権限が、1 つのビューにだけある利用者
          const some = await importFrom(host, name, { user, password });
          const found = (view: string) => some.model.views.find((v) => v.name === view);
          expect(found("merged")?.sql.join("")).toMatch(/^select /i);
          expect(found("aliased")).toMatchObject({ sql: [], columns: [{ name: "id", type: "int" }] });
          expect(lines(some.skipped)).toContain("定義を読めなかったビュー aliased");
        } finally {
          await db.query(`DROP USER ${user}`);
        }
      });
    });

    test("前の版の問い合わせの結果では、ビューの名前だけを知らせる", async () => {
      await withDatabase(host, async (db, name) => {
        await db.query(generateDdl(mysqlViews(convert)));
        const { views: _, ...old } = await readDefinition(source, { host, database: name, user: "root" });
        const { model, skipped } = modelFromDefinition(source, "x", old);
        expect(model.views).toEqual([]);
        expect(skipped).toHaveLength(mysqlViews(convert).views.length);
        expect(written(skipped)[0]).toEqual({
          kind: "ビュー",
          name: "a_top",
          detail: "新しい問い合わせで書き出すと、ビューも取り込めます",
        });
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
