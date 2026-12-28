// SQLite のファイルからの取り込み。本物の SQLite で作ったファイルを読む。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { canonicalType } from "../../src/core/dialects/sqlite/types.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { type Model, resolveType } from "../../src/core/model.ts";
import { importFiles } from "../../src/server/import/index.ts";
import { differencesFrom, expectSampleComparison, sampleTables } from "../compare-samples.ts";
import { generateModel } from "../generate.ts";
import { written } from "../notes.ts";
import { builtinNamesModel, cyclicModel } from "../samples.ts";
import { forSqlite, trickySqlite } from "../sqlite-samples.ts";
import { sqliteViews } from "../view-samples.ts";

const example = (name: string) =>
  forSqlite(
    parseModel(readFileSync(new URL(`../../examples/${name}.kasasagi.json`, import.meta.url), "utf8")),
  );

let dir: string;
const shared = process.env.TMPDIR;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sqlite-test-"));
  // 並行して動くほかのテストのファイルを数えないよう、受け取ったファイルを置く場所も分ける
  process.env.TMPDIR = dir;
});
afterEach(async () => {
  if (shared === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = shared;
  const left = readdirSync(dir).filter((n) => n.startsWith("kasasagi-sqlite-"));
  await rm(dir, { recursive: true });
  expect(left, "受け取ったファイルが残っている").toEqual([]);
});

const fromSql = (...sql: string[]) =>
  importFiles(
    "sqlite",
    "x",
    sql.map((s) => new File([s], "x.sql")),
  );
/** SQL を流した DB のファイルを作る */
function makeDatabase(sql: string): string {
  const path = join(dir, "x.db");
  const db = new DatabaseSync(path);
  // 1 文ごとにディスクへの書き込みを待つと、文の多い DB では何秒もかかる。できるファイルの中身は同じ
  db.exec("PRAGMA synchronous = OFF");
  db.exec(sql);
  db.close();
  return path;
}
const open = (...paths: string[]) =>
  importFiles(
    "sqlite",
    "x",
    paths.map((p) => new File([readFileSync(p)], "x")),
  );

/** DDL に残らない情報(型ドメイン、多重度の細かい区別、配置)を除いた形 */
function comparableForm(model: Model): string {
  return serializeModel({
    ...model,
    name: "x",
    domains: [],
    layout: {},
    tables: model.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c) => ({
        ...c,
        domain: undefined,
        type: canonicalType(resolveType(model, c)),
        notNull: c.notNull || t.primaryKey?.columns.includes(c.name) || undefined,
      })),
    })),
    relations: model.relations.map((r) => ({ ...r, childCardinality: "0..n" })),
  });
}

test.each<[string, Model]>([
  ["例 shop", example("shop")],
  ["例 library", example("library")],
  ["難しい組み合わせ", trickySqlite()],
  ["循環する参照", forSqlite(cyclicModel())],
  ["組み込みと同じ名前", forSqlite(builtinNamesModel())],
  ["100 テーブル", forSqlite(generateModel(100))],
])("DB のファイルからも .sql からも、元の定義に戻る: %s", async (_title, model) => {
  const ddl = generateDdl(model);
  for (const { model: back, skipped } of [await fromSql(ddl), await open(makeDatabase(ddl))]) {
    expect(comparableForm(back)).toBe(comparableForm(model));
    expect(skipped).toEqual([]);
    expect(differencesFrom(model, back)).toEqual([]);
  }
});

test("人が書いたままの型とデフォルトを、DB が残したものと比べられる", async () => {
  const { model, sql } = sampleTables("sqlite");
  const { model: back, skipped } = await open(makeDatabase(sql));
  expectSampleComparison(model, back, skipped);
});

test("ビューの SELECT 文とコメントは、書いたまま戻る", async () => {
  const model = sqliteViews();
  const ddl = generateDdl(model);
  for (const { model: back, skipped } of [await fromSql(ddl), await open(makeDatabase(ddl))]) {
    expect(skipped).toEqual([]);
    expect(differencesFrom(model, back)).toEqual([]);
    for (const v of model.views) {
      const found = back.views.find((b) => b.name === v.name);
      expect(found?.sql).toEqual(v.sql);
      expect({ ...found, columns: [] }).toEqual({ ...v, columns: [] });
      const plain = (columns: typeof v.columns | undefined) => columns?.map(({ type: _, ...c }) => c);
      if (v.columns.length > 0) expect(plain(found?.columns)).toEqual(plain(v.columns));
    }
    expect(generateDdl(back)).toContain('CREATE VIEW no_columns (\n    n,\n    "last"\n) AS');
  }
});

test("いろいろな書き方のビューを読む", async () => {
  const { model, skipped } = await fromSql(`
CREATE TABLE t (id INTEGER PRIMARY KEY, "as" TEXT);
CREATE VIEW IF NOT EXISTS main.[v 1] ("as") /* x */ AS SELECT 'as' AS "as" FROM t; -- 外
CREATE VIEW plain AS SELECT id -- 番号
FROM t
/* plain(id) */;
CREATE VIEW kept AS SELECT id FROM t /* other(id) */;
CREATE TEMP VIEW hidden AS SELECT 1;
CREATE VIEW endless AS WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT n FROM r;
CREATE VIEW broken AS SELECT * FROM missing;
CREATE VIEW looped AS SELECT * FROM looped;
CREATE VIEW loads AS SELECT load_extension('x') AS x;
`);
  const sql = Object.fromEntries(model.views.map((v) => [v.name, v.sql.join("\n")]));
  expect(sql).toMatchObject({
    "v 1": `SELECT 'as' AS "as" FROM t`,
    plain: "SELECT id -- 番号\nFROM t",
    kept: "SELECT id FROM t /* other(id) */",
    broken: "SELECT * FROM missing",
  });
  expect(model.views.find((v) => v.name === "endless")?.columns).toEqual([{ name: "n" }]);
  expect(written(skipped).map((s) => `${s.kind} ${s.name}`)).toEqual([
    "カラムを読めなかったビュー broken",
    "カラムを読めなかったビュー loads",
    "カラムを読めなかったビュー looped",
    "ビューの誤り broken",
    "ビューの誤り loads",
    "ビューの誤り looped",
    "一時的なビュー hidden",
  ]);
});

const UNSUPPORTED = `
CREATE TABLE parent (id INTEGER PRIMARY KEY, code TEXT UNIQUE);
CREATE TABLE items (
  id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE CHECK (name <> ''), price REAL,
  doubled REAL GENERATED ALWAYS AS (price * 2) STORED, untyped,
  parent_id INT REFERENCES parent, parent_code TEXT REFERENCES Parent(CODE) DEFERRABLE INITIALLY DEFERRED,
  gone INT REFERENCES missing(id), UNIQUE (name, price) ON CONFLICT IGNORE
);
CREATE INDEX items_expr ON items (lower(name));
CREATE INDEX items_part ON items (price) WHERE price > 0;
CREATE INDEX items_collate ON items (price COLLATE NOCASE);
CREATE TABLE keyed (code TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE nullable (code TEXT PRIMARY KEY);
CREATE TABLE exact (id INTEGER PRIMARY KEY, x ANY) STRICT;
CREATE VIEW item_names AS SELECT name FROM items;
CREATE TRIGGER items_trigger AFTER INSERT ON items BEGIN SELECT 1; END;
CREATE VIRTUAL TABLE search USING fts5(body);
CREATE TABLE _cf_KV (key TEXT PRIMARY KEY);
`;

test("取り込めないものを、黙って落とさずに知らせる", async () => {
  const text = ({ model, skipped }: Awaited<ReturnType<typeof open>>) =>
    `${serializeModel(model)}${written(skipped)
      .map((s) => JSON.stringify(s))
      .join("\n")}\n`;
  const database = text(await open(makeDatabase(UNSUPPORTED)));
  await expect(database).toMatchFileSnapshot("../frozen/sqlite/import-unsupported.txt");
  expect(text(await fromSql(UNSUPPORTED))).toBe(database);
});

test("sqlite3 の .dump と、D1 の書き出しの形を読む", async () => {
  const { model, skipped } = await fromSql(
    `PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nPRAGMA defer_foreign_keys=TRUE;
CREATE TABLE IF NOT EXISTS "users" (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
INSERT INTO users VALUES(1,'a;b'),(2,'CREATE TABLE evil(x)');
CREATE TABLE sqlite_sequence(name,seq);
DELETE FROM sqlite_sequence;
INSERT INTO sqlite_sequence VALUES('users',2);
PRAGMA writable_schema=ON;
INSERT INTO sqlite_schema(type,name,tbl_name,rootpage,sql)VALUES('table','f','f',0,'CREATE VIRTUAL TABLE f USING fts5(z)');
CREATE TABLE IF NOT EXISTS '_cf_KV' (key TEXT PRIMARY KEY, value BLOB) WITHOUT ROWID;
ALTER TABLE users ADD COLUMN age INT;
COMMIT;`,
  );
  expect(model.tables).toEqual([
    {
      name: "users",
      columns: [
        { name: "id", type: "integer", notNull: true, identity: "byDefault" },
        { name: "name", type: "text" },
        { name: "age", type: "int" },
      ],
      primaryKey: { columns: ["id"] },
    },
  ]);
  expect(skipped).toEqual([]);
});

test("データの入った大きな .dump からも、定義だけを読む", async () => {
  const rows = "INSERT INTO t VALUES(1,'abc',2.5,NULL);\n".repeat(800_000);
  const { model, skipped } = await fromSql(
    `CREATE TABLE t(a INT, b TEXT, c REAL, d INT);\n${rows}CREATE INDEX t_a ON t(a);`,
  );
  expect(model.tables[0]?.indexes).toHaveLength(1);
  expect(skipped).toEqual([]);
});

test("WAL 形式の DB は、反映前の変更を黙って見落とさない", async () => {
  const path = join(dir, "x.db");
  const db = new DatabaseSync(path);
  db.exec(
    "pragma journal_mode = wal; create table one (a int); pragma wal_checkpoint(truncate); create table two (a int)",
  );
  const alone = await open(path);
  expect(alone.model.tables.map((t) => t.name)).toEqual(["one"]);
  expect(written(alone.skipped)).toEqual([
    expect.objectContaining({ kind: "WAL", detail: expect.stringMatching(/-wal/) }),
  ]);
  const both = await open(`${path}-wal`, path);
  expect(both.model.tables.map((t) => t.name)).toEqual(["one", "two"]);
  expect(both.skipped).toEqual([]);
  await expect(open(`${path}-wal`)).rejects.toThrow(/一緒に選んで/);
  db.close();
});

describe("信頼できないファイル", () => {
  test("ほかのファイルを開く文や、拡張を読み込む文は実行しない", async () => {
    const target = join(dir, "written.db");
    const { model, skipped } = await fromSql(`
      ATTACH '${target}' AS z; VACUUM INTO '${target}'; SELECT load_extension('/tmp/x.so');
      CREATE TABLE ok (a INT);
      CREATE TABLE z.t (a INT);
      CREATE TABLE copied AS SELECT load_extension('/tmp/x.so') AS a;
      CREATE TABLE read AS SELECT readfile('/etc/passwd') AS a;`);
    expect(existsSync(target)).toBe(false);
    expect(model.tables.map((t) => t.name)).toEqual(["ok"]);
    expect(written(skipped).map((s) => s.kind)).toEqual(Array(3).fill("実行できなかった文"));
  });

  test("問い合わせの結果でテーブルを作る文は、大きなデータを作れるので断る", async () => {
    const rows = Array(8).fill("SELECT 1").join(" UNION ALL ");
    const started = Date.now();
    const { model, skipped } = await fromSql(`
      CREATE TABLE ok (a INT);
      CREATE TABLE big AS SELECT randomblob(50000000) b FROM (${rows}) p, (${rows}) q;
      CREATE TEMP TABLE big2 AS SELECT randomblob(50000000) b FROM (${rows}) p, (${rows}) q;`);
    expect(model.tables.map((t) => t.name)).toEqual(["ok"]);
    expect(written(skipped).map((s) => [s.kind, s.name])).toEqual([
      ["実行できなかった文", "big"],
      ["実行できなかった文", "big2"],
    ]);
    // 作り始めてから止まるのではなく、実行する前に断る
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("問い合わせを含むビューやトリガーがあっても、ALTER TABLE まで実行できる", async () => {
    const { model, skipped } = await fromSql(`
      CREATE TABLE a (x INT CHECK (x > 0), d TEXT DEFAULT (lower('A')));
      CREATE INDEX a_x ON a (x);
      CREATE VIEW v AS SELECT x FROM a WHERE x IN (SELECT x FROM a);
      CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET x = (SELECT max(x) FROM a); END;
      ALTER TABLE a RENAME COLUMN x TO y;
      ALTER TABLE a RENAME TO b;
      ALTER TABLE b ADD COLUMN z INT;
      ALTER TABLE b DROP COLUMN d;`);
    expect(model.tables.map((t) => [t.name, t.columns.map((c) => c.name)])).toEqual([["b", ["y", "z"]]]);
    expect(model.tables[0]?.indexes).toEqual([{ name: "a_x", columns: [{ name: "y" }] }]);
    expect(written(skipped).map((s) => s.kind)).toEqual(["CHECK 制約", "トリガー"]);
    // ビューの中の名前も、SQLite が書き換える
    expect(model.views[0]).toEqual({
      name: "v",
      sql: ['SELECT y FROM "b" WHERE y IN (SELECT y FROM "b")'],
      columns: [{ name: "y", type: "int" }],
    });
  });

  test("終わらない文は断る", async () => {
    await expect(
      fromSql(
        "CREATE TABLE t AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT x FROM c",
      ),
    ).rejects.toThrow(/実行できませんでした/);
  });

  test("定義の文が長すぎれば、その文だけを飛ばす", async () => {
    const { model, skipped } = await fromSql(
      `CREATE TABLE a (x INT); CREATE TABLE b (x INT /* ${"x".repeat(1_100_000)} */)`,
    );
    expect(model.tables.map((t) => t.name)).toEqual(["a"]);
    expect(skipped).toHaveLength(1);
  });

  test("壊れた DB や、SQLite でないファイルは、理由を示す", async () => {
    const bytes = readFileSync(makeDatabase(`create table a (x int); ${"create table b (x int);"}`));
    bytes.fill(0x7f, 100, 4096);
    await expect(importFiles("sqlite", "x", [new File([bytes], "x")])).rejects.toThrow(
      /壊れているか、暗号化/,
    );
    await expect(fromSql("\u0000\u0001 PNG")).rejects.toThrow(/CREATE TABLE の文がありません/);
    await expect(fromSql("")).rejects.toThrow(/CREATE TABLE の文がありません/);
    await expect(fromSql("CREATE TABLE public.users (id bigint)")).rejects.toThrow(/実行できませんでした/);
    const path = makeDatabase("create table c (x int)");
    await expect(open(path, path)).rejects.toThrow(/1 つだけ/);
  });
});
