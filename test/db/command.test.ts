// compare --db と alter --db。接続の情報を環境変数から読み、失敗しても出力に残さないことを、本物の DB で確かめる。
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { run } from "../../src/cli/command.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { MARIADB_HOSTS, HOSTS as MYSQL_HOSTS, withDatabase as withMysql } from "./mysql/server.ts";
import { HOSTS, withDatabase } from "./server.ts";

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "command-db-"));
  path = join(dir, "x.kasasagi.json");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

const compare = (env: Record<string, string>, ...args: string[]) => command("compare", env, ...args);
async function command(name: string, env: Record<string, string>, ...args: string[]) {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  let [out, err] = ["", ""];
  const code = await run([name, path, "--db", ...args], {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}
const secret = () => randomBytes(12).toString("hex");

test("PostgreSQL: 例のファイルを流した DB と比べる", async () => {
  const example = await readFile(
    new URL("../../examples/library-views.kasasagi.json", import.meta.url),
    "utf8",
  );
  await writeFile(path, example);
  const model = parseModel(example);
  await withDatabase(HOSTS[0] as string, async (db, name) => {
    const env = { PGHOST: HOSTS[0] as string, PGUSER: "postgres", PGDATABASE: name };
    // 空のスキーマは、差分ではなく、指定の誤りとみなす
    expect((await compare(env)).code).toBe(2);
    await db.query(generateDdl(model));
    const clean = await compare(env);
    // ビューの文は DB が書き直すので、確認するまでは 0 にならない
    expect(clean).toMatchObject({ code: 3, err: "" });
    const ids = [...clean.out.matchAll(/ {2}id=(\S+)/g)].map((m) => m[1] as string);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => /^view:.*:sql$/.test(id))).toBe(true);
    expect((await compare(env, ...ids.flatMap((id) => ["--accept", id]))).code).toBe(0);
    expect((await compare(env)).code).toBe(0);
    const reviewed = await readFile(join(dir, "x.kasasagi-reviewed.json"), "utf8");
    for (const word of [env.PGHOST, env.PGUSER, env.PGDATABASE]) expect(reviewed).not.toContain(word);

    // ビューが変わると、また出る。CHECK 制約は、図にできなくても知らせる
    const view = model.views[0]?.name;
    await db.query(`create or replace view "${view}" as select * from "${view}_old"`).catch(() => undefined);
    await db.query("alter table books add check (id > 0)");
    const changed = await compare(env);
    expect(changed.code).toBe(3);
    expect(changed.out).toContain("CHECK 制約");
    await db.query("alter table books drop column isbn cascade");
    expect((await compare(env)).code).toBe(1);
    expect((await compare(env, "--schema", "nothing")).code).toBe(2);
    for (const text of [clean, changed]) {
      expect(text.out + text.err).not.toMatch(new RegExp(`${env.PGHOST}|postgres\\b`));
    }
  });
});

test("alter: 読み取りだけの利用者で SQL を作り、流すと違いがなくなる", async () => {
  const wanted: Model = {
    ...emptyModel("x"),
    tables: [
      {
        name: "t",
        columns: [
          { name: "a", type: "bigint" },
          { name: "b", type: "text" },
        ],
      },
    ],
  };
  await writeFile(path, serializeModel(wanted));
  const output = join(dir, "change.sql");
  await withDatabase(HOSTS[0] as string, async (db, name) => {
    const user = `alter_${process.pid}`;
    await db.query(
      `create schema s; create table s.t (a integer); insert into s.t values (1); create role ${user} login`,
    );
    try {
      const env = { PGHOST: HOSTS[0] as string, PGUSER: user, PGDATABASE: name };
      // 空のスキーマに、全部を足す SQL は作らない
      expect(await command("alter", env, "--output", output)).toMatchObject({ code: 2, out: "" });
      const args = ["--schema", "s"];
      const made = await command("alter", env, ...args);
      expect(made.code).toBe(0);
      expect(made.err).toContain("[時間] 表の全部の行を書き直します");
      const file = await command("alter", env, ...args, "--no-transaction", "--output", output);
      expect(file).toMatchObject({ code: 0, out: "" });
      expect(file.err).toContain("change.sql に書きました。DB には流していません");
      expect(await readFile(output, "utf8")).toBe(made.out.replace(/\n(BEGIN|COMMIT);\n/g, ""));
      // まだ、何も変わっていない
      expect((await compare(env, ...args)).code).toBe(1);
      await db.query(made.out);
      expect((await compare(env, ...args)).code).toBe(0);
      expect(await command("alter", env, ...args)).toMatchObject({ code: 0 });

      await db.query("alter table s.t add column gone text");
      const left = await command("alter", env, ...args);
      expect(left.code).toBe(3);
      expect(left.err).toContain("t.gone: カラムを消す");
      for (const text of [made.out, made.err, file.err, left.out, left.err])
        for (const word of [env.PGHOST, user, name]) expect(text).not.toContain(word);
    } finally {
      await db.query(`drop role ${user}`);
    }
  });
});

test("つながらないときも、パスワード、利用者の名前、ホストを出さない", async () => {
  const [host, mysql, mariadb] = [HOSTS[0], MYSQL_HOSTS[0], MARIADB_HOSTS[0]] as [string, string, string];
  const password = secret();
  const login = { user: "dare_no_user", password };
  const cases: [Model["database"], Record<string, string>][] = [
    ["postgresql", { PGHOST: host, PGUSER: login.user, PGPASSWORD: password, PGDATABASE: "postgres" }],
    ["postgresql", { PGHOST: "no-such-host", PGUSER: login.user, PGPASSWORD: password }],
    ["postgresql", { PGHOST: host, PGPORT: "9", PGUSER: login.user, PGPASSWORD: password }],
    ["mysql", { MYSQL_HOST: mysql, MYSQL_USER: login.user, MYSQL_PWD: password, MYSQL_DATABASE: "x" }],
    ["mysql", { MYSQL_HOST: "no-such-host", MYSQL_USER: login.user, MYSQL_PWD: password }],
    ["mariadb", { MYSQL_HOST: mariadb, MYSQL_USER: login.user, MYSQL_PWD: password, MYSQL_DATABASE: "x" }],
    ["mariadb", { MYSQL_HOST: mysql, MYSQL_USER: "root" }],
  ];
  for (const [database, env] of cases) {
    await writeFile(path, serializeModel(emptyModel("x", database)));
    vi.unstubAllEnvs();
    const { code, out, err } = await compare(env);
    expect({ database, env: Object.keys(env), code, out }).toEqual({
      database,
      env: Object.keys(env),
      code: 2,
      out: "",
    });
    expect(err).not.toBe("");
    for (const word of [password, login.user, host, mysql, mariadb, "no-such-host"])
      expect(err).not.toContain(word);
  }
});

test.each([
  ["mysql", MYSQL_HOSTS[0] as string],
  ["mariadb", MARIADB_HOSTS[0] as string],
] as const)("%s: 権限の足りない利用者では、「モデルだけにある」と断定しない", async (database, host) => {
  const model: Model = {
    ...emptyModel("x", database),
    tables: ["seen", "unseen"].map((name) => ({ name, columns: [{ name: "id", type: "int" }] })),
  };
  await writeFile(path, serializeModel(model));
  await withMysql(host, async (db, name) => {
    await db.query(generateDdl(model));
    const user = `command_${process.pid}`;
    const password = secret();
    const env = { MYSQL_HOST: host, MYSQL_USER: user, MYSQL_PWD: password, MYSQL_DATABASE: name };
    const clean = () => db.query(`DROP USER IF EXISTS ${user}`);
    try {
      await clean();
      await db.query(
        `CREATE USER ${user} IDENTIFIED BY '${password}'; GRANT SELECT ON ${name}.seen TO ${user}`,
      );
      const partial = await compare(env);
      expect(partial.code).toBe(3);
      expect(partial.out).toMatch(/unseen テーブル: DB で見つかりません。権限が足りず/);
      expect(partial.out).not.toContain("モデルだけにある 1");
      const json = JSON.parse((await compare(env, "--format", "json")).out);
      expect(json.theirs.partial).toBe(true);
      expect(json.differences).toMatchObject([{ id: "table:unseen", certainty: "unreadable", hidden: true }]);
      // 見えていないものは、確認済みにできない
      expect((await compare(env, "--accept", "table:unseen")).code).toBe(2);
      for (const word of [user, password, host]) expect(partial.out + partial.err).not.toContain(word);

      await db.query(`GRANT SELECT ON ${name}.* TO ${user}`);
      expect(await compare(env)).toMatchObject({ code: 0, err: "" });
      await db.query("DROP TABLE unseen");
      expect((await compare(env)).code).toBe(1);
    } finally {
      await clean();
    }
  });
});
