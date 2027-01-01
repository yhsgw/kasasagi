// 別の DB の下書きから作った DDL が、本物の PostgreSQL、MySQL、MariaDB で通ることを確かめる。
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { MISSING_FUNCTIONS } from "../../src/core/convert/functions.ts";
import { dialectOf, generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel } from "../../src/core/file.ts";
import { DATABASES, type Database, emptyModel, type Model, type Relation } from "../../src/core/model.ts";
import { NUMBERED_SOURCES, numberedSamples } from "../automatic-required-samples.ts";
import { ADDED, KEPT, LONG_NAMES } from "../convert-serial-samples.ts";
import { checkDesign, convertModel } from "../texts.ts";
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

const SERIALS: [string, Model][] = [...ADDED, ...KEPT, ...LONG_NAMES].map(([title, model]) => [title, model]);

/** serial を参照する外部キーに、順に入れる行。error は、断られる理由 */
function serialRows(model: Model): { sql: string; error?: "duplicate" | "missing" }[] {
  const [relation] = model.relations;
  if (!relation) throw new Error("外部キーがありません");
  const { parent, child } = relation;
  const quote = (name: string) => `"${name}"`;
  const insert = (table: string, values: Record<string, number>) =>
    `INSERT INTO ${quote(table)} (${Object.keys(values).map(quote)}) VALUES (${Object.values(values)})`;
  const own = (id: number, no: number) => ({ id, [parent.columns[0] as string]: no });
  const self = (id: number) => (child.table === parent.table ? own(id, id) : { id });
  return [
    { sql: insert(parent.table, own(1, 7)) },
    { sql: insert(parent.table, own(2, 7)), error: "duplicate" },
    { sql: insert(parent.table, own(2, 8)) },
    { sql: insert(child.table, { ...self(3), parent_no: 7 }) },
    { sql: insert(child.table, { ...self(4), parent_no: 9 }), error: "missing" },
  ];
}
const ON_MYSQL = ["mysql", "mariadb"] as const;

describe.each(ON_MYSQL.flatMap((from) => POSTGRESQL.map((host) => [from, host] as const)))(
  "%s → %s",
  (from, host) => {
    test.each(SERIALS)("serial のカラムは、重複を断り、外部キーで参照できる: %s", async (_title, source) => {
      const { model } = convertModel({ ...source, database: from }, "postgresql");
      await withPostgresql(host, async (db) => {
        await db.query(generateDdl(model));
        // 名前が切られず、設計のとおりに付いている
        const { rows } = await db.query(
          "SELECT relname, conname FROM pg_constraint JOIN pg_class t ON t.oid = conrelid WHERE contype = 'u' AND connamespace = 'public'::regnamespace",
        );
        const names = model.tables.flatMap((t) => (t.uniques ?? []).map((u) => `${t.name} ${u.name}`));
        expect(rows.map((r) => `${r.relname} ${r.conname}`).sort()).toEqual(names.sort());
        for (const { sql, error } of serialRows(model)) {
          const code = await db.query(sql).then(
            () => undefined,
            (e: { code: string }) => e.code,
          );
          expect(code, sql).toBe(error && { duplicate: "23505", missing: "23503" }[error]);
        }
      });
    });
  },
);

describe.each(ON_MYSQL)("%s → sqlite", (from) => {
  test.each(SERIALS)("serial のカラムは、重複を断り、外部キーで参照できる: %s", (_title, source) => {
    const { model } = convertModel({ ...source, database: from }, "sqlite");
    const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
    db.exec(generateDdl(model));
    for (const { sql, error } of serialRows(model)) {
      if (error === undefined) db.exec(sql);
      else
        expect(() => db.exec(sql), sql).toThrow(
          error === "duplicate" ? /UNIQUE constraint failed/ : /FOREIGN KEY constraint failed/,
        );
    }
    // 番号は自動では入らない。主キーでなければ、値を省いた行と NULL を断る
    const { table: name, columns } = (model.relations[0] as Relation).parent;
    const column = columns[0] as string;
    const keys = model.tables.find((t) => t.name === name)?.primaryKey?.columns ?? [];
    if (keys.join() !== column) {
      const refused = new RegExp(`NOT NULL constraint failed: ${name}\\.${column}$`);
      expect(() => db.exec(`INSERT INTO "${name}" (id) VALUES (91)`)).toThrow(refused);
      expect(() => db.exec(`INSERT INTO "${name}" (id, "${column}") VALUES (92, NULL)`)).toThrow(refused);
    }
    db.close();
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

// ---- 「必須」と書いていない、番号のカラム ----

/** 番号のカラム no と、ただのカラム memo に、DB が NULL を許すか */
const NULLABLE =
  "SELECT column_name AS name, is_nullable AS nullable FROM information_schema.columns WHERE table_name = 't' AND table_schema = ? AND column_name IN ('no', 'memo') ORDER BY column_name";
const REQUIRED = [
  ["memo", "YES"],
  ["no", "NO"],
];

describe.each(POSTGRESQL)("%s", (host) => {
  test.each(numberedSamples("postgresql"))(
    "「必須」と書かなくても、DB が NOT NULL にする: %s",
    async (_title, model) => {
      await withPostgresql(host, async (db) => {
        await db.query(generateDdl(model));
        const { rows } = await db.query(NULLABLE.replace("?", "$1"), ["public"]);
        expect(rows.map((r) => [r.name, r.nullable])).toEqual(REQUIRED);
      });
    },
  );
});

describe.each([
  ...MYSQL.map((host) => ["mysql", host] as const),
  ...MARIADB.map((host) => ["mariadb", host] as const),
])("%s %s", (database, host) => {
  test.each(numberedSamples(database))(
    "「必須」と書かなくても、DB が NOT NULL にする: %s",
    async (_title, model) => {
      await withMysql(host, async (db, name) => {
        await db.query(generateDdl(model));
        const [rows] = await db.query(NULLABLE, [name]);
        expect((rows as { name: string; nullable: string }[]).map((r) => [r.name, r.nullable])).toEqual(
          REQUIRED,
        );
      });
    },
  );
});

describe.each(NUMBERED_SOURCES)("%s → sqlite", (from) => {
  test.each(numberedSamples(from))("番号のカラムは、値を省いた行と NULL を断る: %s", (_title, source) => {
    const db = new DatabaseSync(":memory:");
    db.exec(generateDdl(convertModel(source, "sqlite").model));
    const refused = /NOT NULL constraint failed: t\.no$/;
    expect(() => db.exec("INSERT INTO t (id) VALUES (1)")).toThrow(refused);
    expect(() => db.exec("INSERT INTO t (id, no) VALUES (2, NULL)")).toThrow(refused);
    db.exec("INSERT INTO t (id, no) VALUES (3, 7)");
    expect(db.prepare("SELECT id, no, memo FROM t").all()).toEqual([{ id: 3, no: 7, memo: null }]);
    db.close();
  });
});
