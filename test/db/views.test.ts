// ビューの DDL と、SELECT 文から読み取った元のテーブルとカラムを、実際の PostgreSQL と比べる。
import { readFileSync } from "node:fs";
import type pg from "pg";
import { describe, expect, test } from "vitest";
import { compareModels } from "../../src/core/compare/diff.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { modelFromCatalog } from "../../src/core/dialects/postgresql/catalog.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model, View } from "../../src/core/model.ts";
import { readQuery } from "../../src/core/sql/query.ts";
import { POSTGRESQL_QUERY } from "../../src/core/sql/syntaxes.ts";
import { viewSources } from "../../src/core/views.ts";
import { readCatalog } from "../../src/server/import/postgresql.ts";
import { differencesFrom } from "../compare-samples.ts";
import { written } from "../notes.ts";
import { checkDesign } from "../texts.ts";
import {
  COMMON,
  NOT_UPDATABLE,
  POSTGRESQL,
  postgresqlViews,
  REJECTED_MATERIALIZED,
  REJECTED_VIEWS,
  shopTables,
} from "../view-samples.ts";
import { HOSTS, withDatabase } from "./server.ts";
import { VIEW_SETTINGS } from "./unsupported.ts";

const importFrom = async (host: string, database: string, schema = "public") =>
  modelFromCatalog("views", await readCatalog({ host, database, user: "postgres" }, schema));
/** SELECT 文は DB が書き直すので、比べない */
const withoutSql = (model: Model) =>
  model.views.map(({ sql: _, ...v }) => v).sort((a, b) => (a.name < b.name ? -1 : 1));

const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");
const tablesOf = (sql: string) => {
  const known = new Set([...shopTables().tables.map((t) => t.name), "base_view"]);
  const names = readQuery(sql, POSTGRESQL_QUERY).sources.map((s) => s.path.at(-1)?.text.toLowerCase() ?? "");
  return [...new Set(names)].filter((n) => known.has(n)).sort();
};

/** DB が記録している、ビューが直接読むもの */
async function dependencies(db: pg.Client, view: string): Promise<string[]> {
  const { rows } = await db.query(
    `select distinct r.relname as name
     from pg_rewrite w
     join pg_depend d on d.objid = w.oid and d.classid = 'pg_rewrite'::regclass
      and d.refclassid = 'pg_class'::regclass and d.refobjid <> w.ev_class
     join pg_class r on r.oid = d.refobjid
     where w.ev_class = $1::regclass`,
    [view],
  );
  return rows.map((r) => r.name).sort();
}

describe.each(HOSTS)("%s", (host) => {
  test("元になるテーブルとカラムの名前が、DB の記録と一致する", async () => {
    await withDatabase(host, async (db) => {
      await db.query(generateDdl(shopTables()));
      const wrong: unknown[] = [];
      for (const sql of [...COMMON, ...POSTGRESQL]) {
        await db.query(`create view v as ${sql}\n`);
        const expected = await dependencies(db, "v");
        const { rows, fields } = await db
          .query("select pg_get_viewdef('v'::regclass) as sql")
          .then(async (r) => ({
            rows: r.rows,
            fields: (await db.query("select * from v limit 0")).fields.map((f) => f.name),
          }));
        // DB が書き直した文も、同じように読めること
        for (const text of [sql, (rows[0].sql as string).replace(/;$/, "")]) {
          const { problem, outputs } = readQuery(text, POSTGRESQL_QUERY);
          const actual = tablesOf(text);
          if (problem || actual.join() !== expected.join()) wrong.push({ text, problem, actual, expected });
          const names = outputs?.map((o) => o.name);
          const same =
            !names || (names.length === fields.length && names.every((n, i) => !n || n === fields[i]));
          if (!same) wrong.push({ text, names, fields });
        }
        await db.query("drop view v");
      }
      expect(wrong).toEqual([]);
    });
  });

  test.each(["public", "Sales 部"])("生成した DDL が通り、設計のとおりにできる: %s", async (schema) => {
    const model = postgresqlViews(schema);
    expect(errors(model)).toEqual([]);
    await withDatabase(host, async (db) => {
      await db.query(generateDdl(model));
      const { rows: path } = await db.query("show search_path");
      expect(path[0].search_path).toBe('"$user", public');
      await db.query("select set_config('search_path', quote_ident($1), false)", [schema]);
      const { rows } = await db.query(
        `select c.relname as name, c.relkind = 'm' as materialized, c.relispopulated as filled,
                obj_description(c.oid, 'pg_class') as comment, c.reloptions as options,
                (select json_agg(json_build_array(a.attname, col_description(c.oid, a.attnum)) order by a.attnum)
                 from pg_attribute a where a.attrelid = c.oid and a.attnum > 0) as columns,
                (select count(*)::int from pg_index i where i.indrelid = c.oid) as indexes
         from pg_class c where c.relnamespace = $1::regnamespace and c.relkind in ('v', 'm')`,
        [`"${schema}"`],
      );
      expect(rows).toHaveLength(model.views.length);
      const sources = viewSources(model);
      for (const v of model.views) {
        const found = rows.find((r) => r.name === v.name);
        expect(await dependencies(db, `"${v.name}"`), v.name).toEqual(
          [...(sources.get(v.name) ?? [])].sort(),
        );
        expect(found.materialized).toBe(v.materialized ?? false);
        expect(found.filled).toBe(!v.noData);
        expect(found.indexes).toBe(v.indexes?.length ?? 0);
        if (v.logicalName) expect(found.comment).toContain(v.logicalName);
        if (v.security) expect(found.options).toContain("security_invoker=true");
        if (v.checkOption) expect(found.options).toContain(`check_option=${v.checkOption}`);
        if (v.columns.length > 0) {
          expect(found.columns.map((c: string[]) => c[0])).toEqual(v.columns.map((c) => c.name));
        }
        const commented = found.columns.filter((c: string[]) => c[1] !== null).length;
        expect(commented).toBe(v.columns.filter((c) => c.logicalName ?? c.comment).length);
      }
      await db.query("refresh materialized view concurrently sales_summary");
    });
  });

  test.each(["public", "Sales 部"])(
    "取り込んで DDL に出し、もう一度取り込んでも、同じ定義になる: %s",
    async (schema) => {
      const model = postgresqlViews(schema);
      await withDatabase(host, async (db, database) => {
        await db.query(generateDdl(model));
        const { model: first, skipped } = await importFrom(host, database, schema);
        expect(skipped).toEqual([]);
        const columnsOf = (m: Model) =>
          withoutSql(m).map((v) => ({
            ...v,
            // 書かなかったカラムと型は、DB のものが入る
            columns: v.columns.map(({ type: _, ...c }) => c),
            indexes: v.indexes && [...v.indexes].sort((a, b) => (a.name < b.name ? -1 : 1)),
          }));
        const expected = columnsOf(model).map((v) =>
          v.columns.length > 0
            ? v
            : { ...v, columns: columnsOf(first).find((f) => f.name === v.name)?.columns },
        );
        expect(columnsOf(first)).toEqual(expected);
        expect(differencesFrom(model, first)).toEqual([]);
        for (const v of first.views) expect(v.columns.every((c) => c.type)).toBe(true);
        // 取り込んだスキーマの名前は、SELECT 文に残らない
        expect(first.views.flatMap((v) => v.sql).join("\n")).not.toContain(schema);
        expect(viewSources(first)).toEqual(
          viewSources({
            ...model,
            views: first.views.map((f) => model.views.find((v) => v.name === f.name) as View),
          }),
        );

        await withDatabase(host, async (other, name) => {
          await other.query(generateDdl(first));
          const { model: second } = await importFrom(host, name, schema);
          expect(serializeModel(second)).toBe(serializeModel(first));
          // 取り込んだものを流し直したのなら、文も含めて同じ
          expect(compareModels(first, second, { from: "database" }).differences).toEqual([]);
        });
      });
    },
  );

  test("例のファイルの DDL を流して、取り込み直せる", async () => {
    const text = readFileSync(new URL("../../examples/library-views.kasasagi.json", import.meta.url), "utf8");
    const example = parseModel(text);
    await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(example));
      const { model, skipped } = await importFrom(host, database);
      expect(skipped).toEqual([]);
      expect(withoutSql(model)).toEqual(withoutSql(example));
      expect(viewSources(model)).toEqual(viewSources(example));
      expect(differencesFrom(example, model)).toEqual([]);
    });
  });

  test("長い SELECT 文も、取り込んで作り直せる", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(shopTables()));
      const all = [...COMMON, ...POSTGRESQL];
      for (const [i, sql] of all.entries()) await db.query(`create view v${i} as ${sql}\n`);
      const { model: first } = await importFrom(host, database);
      expect(first.views).toHaveLength(all.length + 1);
      expect(errors(first)).toEqual([]);
      await withDatabase(host, async (other, name) => {
        await other.query(generateDdl(first));
        // 型の変換の書き方は、流し直すと変わることがある。次からは変わらない
        const { model: second } = await importFrom(host, name);
        expect(withoutSql(second)).toEqual(withoutSql(first));
        expect(viewSources(second)).toEqual(viewSources(first));
        await withDatabase(host, async (third, last) => {
          await third.query(generateDdl(second));
          expect(serializeModel((await importFrom(host, last)).model)).toBe(serializeModel(second));
        });
      });
    });
  });

  test("モデルで表せないビューの指定を、黙って落とさずに知らせる", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(VIEW_SETTINGS);
      const { model, skipped } = await importFrom(host, database);
      const text = `${serializeModel(model)}${written(skipped)
        .map((s) => JSON.stringify(s))
        .join("\n")}\n`;
      // 15 は、カラムにテーブルの名前を付けて返す
      const expected = text.replace(/ (items)\.(\w)/g, " $2");
      await expect(expected).toMatchFileSnapshot("../frozen/postgresql/import-views.txt");
    });
  });

  test("ビューにもテーブルにも権限のない利用者でも読める。スキーマの中の関数は呼ばない", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(`
        create table t (id int); create view v as select id from t;
        create function pg_get_viewdef(oid) returns text language sql as 'select (1/0)::text';
        create function quote_ident(text) returns text language sql as 'select (1/0)::text';
        drop role if exists view_reader_${process.pid}; create role view_reader_${process.pid} login`);
      try {
        const catalog = await readCatalog({ host, database, user: `view_reader_${process.pid}` }, "public");
        expect(catalog.views.map((v) => v.definition.replace(/\s+/g, " ").trim())).toEqual([
          expect.stringMatching(/^SELECT (t\.)?id FROM t;$/),
        ]);
      } finally {
        await db.query(`drop role view_reader_${process.pid}`);
      }
    });
  });

  test("検査でエラーにした設計は、PostgreSQL も実際に断る", async () => {
    await withDatabase(host, async (db) => {
      const passed: string[] = [];
      for (const [title, views] of [...REJECTED_VIEWS, ...NOT_UPDATABLE, ...REJECTED_MATERIALIZED]) {
        const model: Model = { ...shopTables(), views: views.map((v): View => ({ ...v })) };
        expect(errors(model).length, title).toBeGreaterThan(0);
        const accepted = await db.query(generateDdl(model)).then(
          () => true,
          () => false,
        );
        if (accepted) passed.push(title);
        await db.query("drop schema public cascade; create schema public");
      }
      expect(passed).toEqual([]);
    });
  });
});
