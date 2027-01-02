// import --db。どの DB でも、画面で取り込んで保存したものと同じファイルになり、DB には何も書かないことを、本物の DB で確かめる。
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { run } from "../../src/cli/command.ts";
import type { Skipped } from "../../src/core/dialects/dialect.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel } from "../../src/core/file.ts";
import type { Database, Model } from "../../src/core/model.ts";
import { notImportedPathOf } from "../../src/core/not-imported.ts";
import { LANGUAGES, type Language } from "../../src/i18n/languages.ts";
import { forMariadb } from "../mariadb-samples.ts";
import { forMysql } from "../mysql-samples.ts";
import { trickyModel } from "../samples.ts";
import { openApp } from "../server/opened.ts";
import { mysqlViews, postgresqlViews } from "../view-samples.ts";
import { MARIADB_HOSTS, HOSTS as MYSQL_HOSTS, withDatabase as withMysql } from "./mysql/server.ts";
import { MARIADB_TARGET, MYSQL_TARGET } from "./mysql/target.ts";
import { HOSTS, withDatabase } from "./server.ts";
import { UNSUPPORTED } from "./unsupported.ts";

/** 明らかなダミーの秘密を書いた、つなぐための定義 */
const DUMMIES = ["zzhostzz", "zzuserzz", "zzpasszz"];

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "import-db-"));
  path = join(dir, "new.kasasagi.json");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

async function command(env: Record<string, string>, args: string[], language: Language = "ja") {
  vi.unstubAllEnvs();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  let [out, err] = ["", ""];
  const output = {
    stdout: (t: string) => {
      out += t;
    },
    stderr: (t: string) => {
      err += t;
    },
  };
  const code = await run(args, output, language);
  return { code, out, err };
}
const create = (env: Record<string, string>, database: Database, ...args: string[]) =>
  command(env, ["import", path, "--database", database, "--db", ...args]);

/** 画面で、接続先を何も入力しないとき */
const EMPTY = { host: "", port: "", database: "", user: "", password: "", tls: "" };
/** 画面で取り込み、そのまま保存したファイル。接続先は、コマンドと同じく環境変数から */
async function fromScreen(database: Database, schema: string) {
  const file = join(dir, "screen.kasasagi.json");
  const { app, id } = await openApp(file, { token: "t", publicPort: 5178, database });
  const [url, host] = ["http://127.0.0.1:5178/api", "127.0.0.1:5178"];
  const headers = { host, origin: `http://${host}`, "x-kasasagi-token": "t" };
  const send = (method: string, to: string, body: unknown) =>
    app.request(`${url}${to}`, { method, headers, body: JSON.stringify(body) });
  const res = await send("POST", "/import", { database, name: "new", schema, connection: EMPTY });
  expect(res.status).toBe(200);
  const { model, skipped } = (await res.json()) as { model: Model; skipped: Skipped[] };
  const saved = await send("PUT", `/models/${id}/model`, { model, baseRevision: null });
  expect(saved.status).toBe(200);
  const text = await readFile(file, "utf8");
  await rm(file);
  return { text, skipped };
}

/** 作り、画面の取り込みと比べ、整っていて読めることを確かめる */
async function expectSame(env: Record<string, string>, database: Database, schema = "public") {
  const args = database === "postgresql" && schema !== "public" ? ["--schema", schema] : [];
  const found = await create(env, database, ...args, "--format", "json");
  expect(found.err).toBe("");
  const text = await readFile(path, "utf8");
  const screen = await fromScreen(database, schema);
  expect(text).toBe(screen.text);
  expect(text).not.toContain('"layout"');
  expect((await command({}, ["format", path, "--check"])).code).toBe(0);
  expect((await command({}, ["check", path])).code).not.toBe(2);
  const report = JSON.parse(found.out);
  // 画面に出るものは、1 つも落とさない
  const kinds = new Set([...report.notImported, ...report.information].map((n) => n.kind));
  expect(kinds).toEqual(new Set(screen.skipped.map((s) => s.code)));
  expect(found.code).toBe(report.result === "review" ? 3 : 0);
  // 同じ内容を compare にかけると、違いはなく、同じものを知らせる
  const compared = await command(env, ["compare", path, "--db", "--format", "json"]);
  const { differences, notCompared } = JSON.parse(compared.out);
  expect(differences).toEqual([]);
  expect(notCompared).toEqual(report.notImported);
  for (const word of [env.PGHOST, env.MYSQL_HOST, env.PGPASSWORD, env.MYSQL_PWD])
    if (word) expect(found.out + text).not.toContain(word);
  // 記録には定義の文がそのまま入る(MariaDB の nextval のように、データベースの名前を含むものもある)。
  // つなぐホスト、利用者の名前、パスワードは入らない
  const record = notImportedPathOf(path);
  expect(existsSync(record)).toBe(report.notImportedFile !== undefined);
  if (existsSync(record)) {
    const kept = await readFile(record, "utf8");
    expect(JSON.parse(kept).notImported.length).toBeGreaterThan(0);
    for (const word of [env.PGHOST, env.PGUSER, env.MYSQL_HOST, env.MYSQL_USER, env.MYSQL_PWD])
      if (word) expect(kept).not.toMatch(new RegExp(`\\b${word}\\b`));
  } else expect(report.notImported).toEqual([]);
  await rm(path);
  return { ...found, report };
}

test.each(HOSTS)("PostgreSQL %s: 画面の取り込みと同じになり、DB は変わらない", async (host) => {
  await withDatabase(host, async (db, name) => {
    const env = { PGHOST: host, PGUSER: "postgres", PGDATABASE: name };
    await db.query(generateDdl(trickyModel()));
    await expectSame(env, "postgresql");
    await db.query("drop schema public cascade; create schema public");
    await db.query(generateDdl(postgresqlViews("販売 部")));
    await expectSame(env, "postgresql", "販売 部");
    // 図にできないものがあれば 3
    await db.query(UNSUPPORTED);
    const look = async () =>
      (
        await db.query(
          `select (select count(*) from pg_class) as classes, (select count(*) from pg_attribute) as columns,
                  (select is_called from items_id_seq) as used, (select count(*) from items) as rows`,
        )
      ).rows;
    const was = await look();
    const { code, report } = await expectSame(env, "postgresql");
    expect(code).toBe(3);
    expect(report.source).toEqual({ kind: "database", database: "postgresql", schema: "public" });
    expect(await look()).toEqual(was);
  });
});

test.each([
  ...MYSQL_HOSTS.map((host) => ["mysql", host, MYSQL_TARGET, forMysql] as const),
  ...MARIADB_HOSTS.map((host) => ["mariadb", host, MARIADB_TARGET, forMariadb] as const),
])("%s %s: 画面の取り込みと同じになる", async (database, host, target, convert) => {
  for (const ddl of [generateDdl(target.tricky()), generateDdl(mysqlViews(convert)), target.unsupported]) {
    await withMysql(host, async (db, name) => {
      const env = { MYSQL_HOST: host, MYSQL_USER: "root", MYSQL_DATABASE: name };
      const other = ddl === target.unsupported ? `${name}_other` : undefined;
      try {
        await db.query(other ? ddl.replaceAll("OTHER_DB", other) : ddl);
        const { code } = await expectSame(env, database);
        if (other) expect(code).toBe(3);
      } finally {
        if (other) await db.query(`DROP TABLE IF EXISTS items; DROP DATABASE IF EXISTS ${other}`);
      }
    });
  }
});

test.each([
  ["mysql", MYSQL_HOSTS[0] as string],
  ["mariadb", MARIADB_HOSTS[0] as string],
] as const)("%s: 権限が足りずに見えていないものがあれば、3 で知らせる", async (database, host) => {
  await withMysql(host, async (db, name) => {
    await db.query("CREATE TABLE seen (id int); CREATE TABLE unseen (id int)");
    const [user, password] = [`importer_${process.pid}`, randomBytes(12).toString("hex")];
    const env = { MYSQL_HOST: host, MYSQL_USER: user, MYSQL_PWD: password, MYSQL_DATABASE: name };
    try {
      await db.query(`DROP USER IF EXISTS ${user}`);
      await db.query(`CREATE USER ${user} IDENTIFIED BY '${password}'; GRANT USAGE ON *.* TO ${user}`);
      // データベースそのものが見えない
      const hidden = await create(env, database);
      expect(hidden).toMatchObject({ code: 2, out: "" });
      expect(existsSync(path)).toBe(false);

      await db.query(`GRANT SELECT ON ${name}.seen TO ${user}`);
      const { code, report } = await expectSame(env, database);
      expect(code).toBe(3);
      expect(report).toMatchObject({
        result: "review",
        source: { partial: true },
        imported: { tables: 1 },
        notImported: [],
      });
      const text = await create(env, database);
      expect(text.code).toBe(3);
      expect(text.out).toContain("権限があることを確かめられませんでした");
      expect(text.out).toContain("見えていないテーブルやビューが、モデルに入っていないかもしれません");
      for (const word of [user, password, host])
        expect(text.out + text.err + (await readFile(path, "utf8"))).not.toContain(word);
      await rm(path);

      await db.query(`GRANT SELECT ON ${name}.* TO ${user}`);
      const all = await create(env, database);
      expect(all).toMatchObject({ code: 0, err: "" });
      expect(parseModel(await readFile(path, "utf8")).tables).toHaveLength(2);
    } finally {
      await db.query(`DROP USER IF EXISTS ${user}`);
    }
  });
});

test("読み取れるものがなければ、作らない", async () => {
  await withDatabase(HOSTS[0] as string, async (db, name) => {
    const env = { PGHOST: HOSTS[0] as string, PGUSER: "postgres", PGDATABASE: name };
    const empty = await create(env, "postgresql");
    expect(empty).toMatchObject({ code: 2, out: "" });
    expect(empty.err).toContain("見えるテーブルとビューが 1 つもありません");
    await db.query("create table t (id int)");
    const missing = await create(env, "postgresql", "--schema", "nothing");
    expect(missing).toMatchObject({ code: 2, out: "" });
    expect(missing.err).toContain("スキーマ「nothing」がありません");
    expect(readdirSync(dir)).toEqual([]);
  });
});

test.each(LANGUAGES)(
  "つながらないときも、パスワード、利用者の名前、ホストを出さない: %s",
  async (language) => {
    const [host, mysql, mariadb] = [HOSTS[0], MYSQL_HOSTS[0], MARIADB_HOSTS[0]] as [string, string, string];
    const [user, password] = ["dare_no_user", randomBytes(12).toString("hex")];
    const cases: [Database, Record<string, string>][] = [
      ["postgresql", { PGHOST: host, PGUSER: user, PGPASSWORD: password, PGDATABASE: "postgres" }],
      ["postgresql", { PGHOST: "no-such-host", PGUSER: user, PGPASSWORD: password }],
      ["postgresql", { PGHOST: host, PGPORT: "9", PGUSER: user, PGPASSWORD: password }],
      ["postgresql", { PGHOST: host, PGUSER: "postgres", PGDATABASE: "no_such_database" }],
      ["postgresql", { PGHOST: host, PGUSER: "postgres", PGSSLMODE: "verify-full" }],
      ["mysql", { MYSQL_HOST: mysql, MYSQL_USER: user, MYSQL_PWD: password, MYSQL_DATABASE: "x" }],
      ["mysql", { MYSQL_HOST: "no-such-host", MYSQL_USER: user, MYSQL_PWD: password }],
      ["mysql", { MYSQL_HOST: mysql, MYSQL_USER: "root", MYSQL_DATABASE: "mysql", MYSQL_SSL_CA: "system" }],
      ["mariadb", { MYSQL_HOST: mariadb, MYSQL_USER: user, MYSQL_PWD: password, MYSQL_DATABASE: "x" }],
      ["mariadb", { MYSQL_HOST: mysql, MYSQL_USER: "root", MYSQL_DATABASE: "mysql" }],
    ];
    for (const [database, env] of cases) {
      const found = await command(env, ["import", path, "--database", database, "--db"], language);
      expect({ env: Object.keys(env), code: found.code, out: found.out }).toEqual({
        ...{ env: Object.keys(env), code: 2, out: "" },
      });
      expect(found.err).not.toBe("");
      for (const word of [password, user, host, mysql, mariadb, "no-such-host"])
        expect(found.err).not.toContain(word);
      expect(readdirSync(dir)).toEqual([]);
    }
  },
);

/** import、compare、ddl、check の標準出力と標準エラー、モデルと記録の中身を、全部つなげて返す */
async function everything(env: Record<string, string>, database: Database): Promise<string> {
  const texts: string[] = [];
  const keep = async (args: string[], language: Language) => {
    const { code, out, err } = await command(env, args, language);
    expect(code).not.toBe(2);
    texts.push(out, err);
  };
  for (const language of LANGUAGES) {
    for (const format of ["text", "json"]) {
      await keep(["import", path, "--database", database, "--db", "--format", format], language);
      await keep(["compare", path, "--db", "--format", format], language);
      await keep(["check", path, "--format", format], language);
      await keep(["ddl", path], language);
      for (const file of [path, notImportedPathOf(path)]) {
        texts.push(await readFile(file, "utf8"));
        await rm(file);
      }
    }
  }
  return texts.join("\n");
}

test.each(HOSTS)("%s: つなぐための定義に書いた秘密と、権限の相手の名前を、どこにも出さない", async (host) => {
  await withDatabase(host, async (db, database) => {
    const role = `zzuserzz_${process.pid}`;
    await db.query(`
      create table t (id int primary key, a text); create role ${role};
      grant select on t to ${role}; alter default privileges grant select on tables to ${role};
      create extension postgres_fdw;
      create server srv foreign data wrapper postgres_fdw options (host 'zzhostzz');
      create user mapping for current_user server srv options (user 'zzuserzz', password 'zzpasszz');
      create publication pub for table t where (a <> 'zzpasszz')`);
    await db.query(
      "create subscription sub connection 'host=zzhostzz user=zzuserzz password=zzpasszz' publication p with (connect = false, slot_name = none)",
    );
    try {
      const text = await everything({ PGHOST: host, PGUSER: "postgres", PGDATABASE: database }, "postgresql");
      for (const shown of ["postgres_fdw", "TABLES", "pub"]) expect(text).toContain(shown);
      expect(DUMMIES.filter((d) => text.includes(d))).toEqual([]);
    } finally {
      await db.query(`drop subscription sub; drop owned by ${role}; drop role ${role}`);
    }
  });
});

test.each([
  ...MYSQL_HOSTS.map((host): [string, Database] => [host, "mysql"]),
  ...MARIADB_HOSTS.map((host): [string, Database] => [host, "mariadb"]),
])("%s: 権限の相手の名前とホストを、どこにも出さない", async (host, kind) => {
  await withMysql(host, async (db, database) => {
    const user = `zzuserzz_${process.pid}@'zzhostzz'`;
    await db.query(`CREATE TABLE t (id int PRIMARY KEY); CREATE USER ${user} IDENTIFIED BY 'zzpasszz'`);
    try {
      await db.query(`GRANT SELECT ON ${database}.t TO ${user}`);
      const env = { MYSQL_HOST: host, MYSQL_USER: "root", MYSQL_PWD: "", MYSQL_DATABASE: database };
      const text = await everything(env, kind);
      expect(text).toContain("TABLES");
      expect(DUMMIES.filter((d) => text.includes(d))).toEqual([]);
    } finally {
      await db.query(`DROP USER ${user}`);
    }
  });
});
