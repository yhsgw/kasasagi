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
import { LANGUAGES, type Language } from "../../src/i18n/languages.ts";
import { MARIADB_HOSTS, HOSTS as MYSQL_HOSTS, withDatabase as withMysql } from "./mysql/server.ts";
import { HOSTS, withDatabase } from "./server.ts";

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "command-db-"));
  path = join(dir, "x.kasasagi.json");
});
afterEach(async () => {
  language = "ja";
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

const compare = (env: Record<string, string>, ...args: string[]) => command("compare", env, ...args);
/** コマンドの言語 */
let language: Language = "ja";
async function command(name: string, env: Record<string, string>, ...args: string[]) {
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
  const code = await run([name, path, "--db", ...args], output, language);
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

test.each(["docs/agent-guide.md", "docs/en/agent-guide.md"])(
  "%s の例は、そのまま流せて、ビューのカラムも DB と同じになる",
  async (file) => {
    const guide = await readFile(new URL(`../../${file}`, import.meta.url), "utf8");
    const example = guide.match(/^```json\n([\s\S]*?)^```$/m)?.[1] as string;
    await writeFile(path, example);
    await withDatabase(HOSTS[0] as string, async (db, name) => {
      await db.query(generateDdl(parseModel(example)));
      const env = { PGHOST: HOSTS[0] as string, PGUSER: "postgres", PGDATABASE: name };
      const { code, out, err } = await compare(env, "--accept", "view:new_orders:sql");
      // DB が書き直すビューの文のほかに、違いも要確認もない
      expect({ code, err }, out).toMatchObject({ code: 0 });
    });
  },
);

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
      // 止めずに変える手順は、出力と同じ言語のものを案内する
      language = "en";
      const inEnglish = await command("alter", env, ...args);
      language = "ja";
      for (const [{ out, err }, guide] of [
        [made, "docs/safe-changes.md"],
        [inEnglish, "docs/en/safe-changes.md"],
      ] as const)
        for (const text of [out, err])
          expect(
            text.match(/\bdocs\/\S+\.md\b/g)?.filter((x) => x !== guide),
            text,
          ).toEqual([]);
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
      // 英語でも、終了コードと、流す SQL の行の数が同じ
      language = "en";
      const [english, json, report] = [
        await command("alter", env, ...args),
        await command("alter", env, ...args, "--format", "json"),
        await compare(env, ...args),
      ];
      expect([english.code, json.code, report.code]).toEqual([3, 3, 1]);
      expect(english.err).toContain("t.gone: ");
      expect(english.out.split("\n").length).toBe(left.out.split("\n").length);
      const more = [english, json, report].flatMap((x) => [x.out, x.err]);
      for (const text of [made.out, made.err, file.err, left.out, left.err, ...more])
        for (const word of [env.PGHOST, user, name]) expect(text).not.toContain(word);
    } finally {
      await db.query(`drop role ${user}`);
    }
  });
});

test("alter: 案内された指定を、そのまま足していける。終了コードと、JSON と、ファイル", async () => {
  const odd = "注文 '明細' $HOME";
  const column = (name: string, type: string) => ({ name, type });
  const wanted: Model = {
    ...emptyModel("x"),
    tables: [
      {
        name: "clients",
        columns: [column("id", "integer"), column("full name", "text"), column("n", "integer")],
      },
      { name: "a", columns: [column("id", "integer")] },
    ],
  };
  await writeFile(path, serializeModel(wanted));
  const output = join(dir, "change.sql");
  await withDatabase(HOSTS[0] as string, async (db, name) => {
    await db.query(`create table customers (id integer, name text, n text); insert into customers values (1, 'x', '7');
      create table a (id integer, "${odd}" text); create view v as select 1 as x`);
    await db.query("drop view v");
    const env = { PGHOST: HOSTS[0] as string, PGUSER: "postgres", PGDATABASE: name };
    const alter = (...args: string[]) => command("alter", env, ...args);
    const renames = ["--rename", "clients=customers", "--rename", 'clients."full name"=customers.name'];

    const refused = async (words: RegExp, ...args: string[]) => {
      const found = await alter("--output", output, ...args);
      expect(found).toMatchObject({ code: 2, out: "" });
      expect(found.err).toMatch(words);
      await expect(readFile(output)).rejects.toThrow();
    };
    await refused(/モデルにありません/, "--rename", "nothing=customers");
    await refused(/相手にありません/, "--rename", "clients=nothing");
    await refused(/2 回使っています/, "--rename", "clients=customers", "--rename", "a=customers");
    await refused(/この id はありません/, "--include", "column:a.nothing");
    // 1 つでもだめなら、ほかも出さない
    await refused(
      /この id はありません/,
      ...renames,
      "--include",
      "column:clients.n:type",
      "--include",
      "table:zzz",
    );
    // 改名した後の名前で呼ぶ
    await refused(/この id はありません/, ...renames, "--include", "column:customers.n:type");

    const first = await alter(...renames, "--format", "json");
    expect(first).toMatchObject({ code: 3, err: "" });
    const found = JSON.parse(first.out);
    expect(found).toMatchObject({ result: "partial", renameCandidates: [] });
    expect(found.included.map((i: { id: string }) => i.id)).toEqual([
      "table:clients:name",
      'column:clients."full name":name',
    ]);
    const ids = found.omitted.flatMap((o: { include: string[] }) => o.include);
    expect(ids).toEqual(expect.arrayContaining(["column:clients.n:type", `column:a.${JSON.stringify(odd)}`]));

    const options = ids.flatMap((id: string) => ["--include", id]);
    const text = await alter(...renames, ...options, ...options);
    expect(text.code).toBe(0);
    expect(text.err).toContain("確かめる SELECT 文");
    const both = await alter(...renames, ...options, "--format", "json", "--output", output);
    expect(both).toMatchObject({ code: 0, err: "" });
    expect(JSON.parse(both.out)).toMatchObject({ result: "complete", sql: text.out, omitted: [] });
    expect(await readFile(output, "utf8")).toBe(text.out);
    await db.query(text.out);
    expect(await alter("--format", "json")).toMatchObject({ code: 0 });
    expect((await db.query('select n, "full name" as f from clients')).rows).toEqual([{ n: 7, f: "x" }]);

    // 命令として読まれる文字があれば、文字のままでは出さない。JSON なら出せる
    await db.query('alter table a add "::add-mask::x" text');
    await db.query('alter table a rename "::add-mask::x" to "##[group]x"');
    expect(await alter()).toMatchObject({ code: 2, out: "" });
    expect((await alter("--format", "json")).code).toBe(3);
  });
});

test.each(LANGUAGES)("つながらないときも、パスワード、利用者の名前、ホストを出さない: %s", async (given) => {
  language = given;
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

      // system は、公的な認証局で確かめる。テスト用の DB の証明書は、自分で作ったものなので断る
      const verified = await compare({ ...env, MYSQL_SSL_CA: "system" });
      expect(verified).toMatchObject({ code: 2, out: "" });
      expect(verified.err).toContain("証明書を確かめられません");
    } finally {
      await clean();
    }
  });
});
