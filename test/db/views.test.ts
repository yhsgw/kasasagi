// ビューの DDL と、SELECT 文から読み取った元のテーブルとカラムを、実際の PostgreSQL と比べる。
import type pg from "pg";
import { describe, expect, test } from "vitest";
import { checkDesign, generateDdl } from "../../src/core/dialects/index.ts";
import type { Model, View } from "../../src/core/model.ts";
import { readQuery } from "../../src/core/sql/query.ts";
import { POSTGRESQL_QUERY } from "../../src/core/sql/syntaxes.ts";
import { viewSources } from "../../src/core/views.ts";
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
