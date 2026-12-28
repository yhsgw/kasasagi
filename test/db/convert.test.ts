// 別の DB の下書きから作った DDL が、本物の PostgreSQL、MySQL、MariaDB で通ることを確かめる。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { MISSING_FUNCTIONS } from "../../src/core/convert/functions.ts";
import { convertModel } from "../../src/core/convert/index.ts";
import { dialectOf, generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel } from "../../src/core/file.ts";
import { DATABASES, type Database, emptyModel, type Model } from "../../src/core/model.ts";
import { checkDesign } from "../texts.ts";
import { MARIADB_HOSTS as MARIADB, HOSTS as MYSQL, withDatabase as withMysql } from "./mysql/server.ts";
import { HOSTS as POSTGRESQL, withDatabase as withPostgresql } from "./server.ts";

const example = (name: string) =>
  parseModel(readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8"));

/** その DB の例。PostgreSQL の例から、先に変換しておく */
const exampleOf = (name: string, database: Database) =>
  database === "postgresql" ? example(name) : convertModel(example(name), database).model;

/** 型の候補と、決まったデフォルトを、1 つのテーブルに並べる */
function everyType(database: Database): Model {
  const { types } = dialectOf({ database });
  return {
    ...emptyModel("x", database),
    tables: [{ name: "t", columns: types.map((type, i) => ({ name: `c${i}`, type })) }],
  };
}

/** 直せないものを除いた下書き */
function draft(source: Model, to: Database): Model {
  const { model, notes } = convertModel(source, to);
  const stuck = new Set(notes.filter((n) => n.status === "stuck").map((n) => n.target));
  return {
    ...model,
    tables: model.tables.map((t) => ({
      ...t,
      columns: t.columns.filter((c) => !stuck.has(`${t.name}.${c.name}`)),
    })),
  };
}

const SOURCES = (to: Database) =>
  DATABASES.filter((d) => d !== to).flatMap((from): [string, Model][] => [
    [`${from} の例 shop`, convertModel(exampleOf("shop", from), to).model],
    [`${from} の例 library`, convertModel(exampleOf("library", from), to).model],
    [`${from} の型の候補`, draft(everyType(from), to)],
  ]);

const errors = (model: Model) => checkDesign(model).filter((i) => i.severity === "error");

describe.each(POSTGRESQL)("%s", (host) => {
  test.each(SOURCES("postgresql"))("下書きの DDL が通る: %s", async (_title, model) => {
    expect(errors(model)).toEqual([]);
    await withPostgresql(host, (db) => db.query(generateDdl(model)));
  });
});

describe.each(POSTGRESQL)("%s", (host) => {
  test("ないと知らせる関数は、本当にない", async () => {
    const names = [...MISSING_FUNCTIONS.postgresql];
    await withPostgresql(host, async (db) => {
      // 19 には、値を渡して型を変える uuid(bytea) がある。MySQL の uuid() に当たるものではない
      const { rows } = await db.query(
        "SELECT proname AS name FROM pg_proc WHERE proname = ANY($1) AND NOT (proname = 'uuid' AND pronargs > 0) UNION SELECT word FROM pg_get_keywords() WHERE word = ANY($1)",
        [names],
      );
      expect(rows).toEqual([]);
    });
  });
});

describe.each([
  ...MYSQL.map((host) => ["mysql", host] as const),
  ...MARIADB.map((host) => ["mariadb", host] as const),
])("%s %s", (database, host) => {
  test("ないと知らせる関数は、本当になく、DDL が失敗する", async () => {
    await withMysql(host, async (db) => {
      for (const name of MISSING_FUNCTIONS[database]) {
        const error = await db.query(`CREATE TABLE t (c varchar(99) DEFAULT (${name}()))`).then(
          () => undefined,
          (e: { errno: number }) => e.errno,
        );
        // 1064 は、ほかの意味の語なので関数として書けないもの。ほかは、知らない関数
        const unknown = database === "mysql" ? 3770 : 1901;
        const reserved = database === "mysql" ? ["datetime", "random"] : ["datetime"];
        expect(reserved.includes(name) ? 1064 : unknown, name).toBe(error);
      }
    });
  });

  test.each(SOURCES(database))("下書きの DDL が通る: %s", async (_title, model) => {
    expect(errors(model)).toEqual([]);
    await withMysql(host, (db) => db.query(generateDdl(model)));
  });
});
