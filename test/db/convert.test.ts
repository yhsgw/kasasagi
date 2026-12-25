// 別の DB の下書きから作った DDL が、本物の PostgreSQL と MySQL で通ることを確かめる。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { convertModel } from "../../src/core/convert/index.ts";
import { checkDesign, dialectOf, generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel } from "../../src/core/file.ts";
import { DATABASES, type Database, emptyModel, type Model } from "../../src/core/model.ts";
import { HOSTS as MYSQL, withDatabase as withMysql } from "./mysql/server.ts";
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

describe.each(MYSQL)("%s", (host) => {
  test.each(SOURCES("mysql"))("下書きの DDL が通る: %s", async (_title, model) => {
    expect(errors(model)).toEqual([]);
    await withMysql(host, (db) => db.query(generateDdl(model)));
  });
});
