import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Connection, createConnection } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import { MARIADB_SOURCE } from "../../../src/core/dialects/mariadb/catalog.ts";
import { MYSQL_SOURCE, modelFromDefinition } from "../../../src/core/dialects/mysql/catalog.ts";
import { serializeModel } from "../../../src/core/file.ts";
import { emptyModel } from "../../../src/core/model.ts";
import { readDefinition } from "../../../src/server/import/mysql.ts";
import { testImport } from "../mysql/import-suite.ts";
import { MARIADB_HOSTS, HOSTS as MYSQL_HOSTS, withDatabase } from "../mysql/server.ts";
import { MARIADB_TARGET } from "../mysql/target.ts";

testImport(MARIADB_TARGET);

test("MySQL と MariaDB を取り違えると、選ぶ種類を示して止まる", async () => {
  const [mysql, mariadb] = [MYSQL_HOSTS[0] as string, MARIADB_HOSTS[0] as string];
  await expect(readDefinition(MYSQL_SOURCE, { host: mariadb, user: "root" })).rejects.toThrow(
    /接続先は MariaDB 12\.3\.\d+ です。DB の種類に MariaDB を選んだモデルで/,
  );
  await expect(readDefinition(MARIADB_SOURCE, { host: mysql, user: "root" })).rejects.toThrow(
    /接続先は MySQL 9\.7\.\d+ です。DB の種類に MySQL を選んだモデルで/,
  );
});

/** 別の DB につなぐテーブルを使えるようにする */
const enableLinkedTables = (host: string) =>
  withDatabase(host, async (db) => {
    await db.query("INSTALL SONAME 'ha_federatedx'").catch((e) => {
      if (e.errno !== 1968) throw e;
    });
  });

describe.each(MARIADB_HOSTS)("%s", (host) => {
  test("対応していない認証の方式を、名前を付けて知らせる", async () => {
    await withDatabase(host, async (db, database) => {
      const user = `auth_${process.pid}`;
      const password = randomBytes(12).toString("hex");
      const plugins = host === "mariadb-114" ? ["ed25519"] : ["ed25519", "parsec"];
      for (const plugin of plugins) {
        await db.query(`INSTALL SONAME 'auth_${plugin}'`).catch((e) => {
          if (e.code !== "ER_PLUGIN_INSTALLED" && e.errno !== 1968) throw e;
        });
        await db.query(`CREATE USER ${user} IDENTIFIED VIA ${plugin} USING PASSWORD('${password}')`);
        try {
          await expect(readDefinition(MARIADB_SOURCE, { host, database, user, password })).rejects.toThrow(
            `認証の方式 ${plugin} には対応していません`,
          );
        } finally {
          await db.query(`DROP USER ${user}`);
        }
      }
      await db.query(`CREATE USER ${user} IDENTIFIED VIA unix_socket`);
      try {
        await expect(readDefinition(MARIADB_SOURCE, { host, database, user, password })).rejects.toThrow(
          "パスワードでは接続できません",
        );
      } finally {
        await db.query(`DROP USER ${user}`);
      }
    });
  });

  test("バイト列のデフォルトは、正しく読める版でだけ取り込む", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query("CREATE TABLE t (raw varbinary(9) DEFAULT 0x00ff)");
      const found = await readDefinition(MARIADB_SOURCE, { host, database, user: "root" });
      const { model, skipped } = modelFromDefinition(MARIADB_SOURCE, "x", found);
      const readable = host !== "mariadb-114";
      expect(model.tables[0]?.columns[0]?.default).toBe(readable ? "x'00ff'" : undefined);
      expect(skipped.map((s) => s.name)).toEqual(readable ? [] : ["t.raw"]);
    });
  });

  test("意味の分からないテーブルの指定は、名前だけを知らせる", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query("SET SESSION sql_mode = 'IGNORE_BAD_TABLE_OPTIONS'");
      await db.query(
        `CREATE TABLE t (id int PRIMARY KEY) PAGE_COMPRESSED=1 encryption_key_id=1
           setting='DUMMY \`x\`=DUMMY' quoted='it''s \\\\ DUMMY' closing='DUMMY'`,
      );
      const found = await readDefinition(MARIADB_SOURCE, { host, database, user: "root" });
      const { skipped } = modelFromDefinition(MARIADB_SOURCE, "x", found);
      expect(skipped.map((s) => s.detail)).toEqual([
        expect.stringMatching(/^`PAGE_COMPRESSED`='?1'?$/),
        expect.stringMatching(/^`encryption_key_id`='?1'?$/),
        "`setting`",
        "`quoted`",
        "`closing`",
      ]);
    });
  });

  test("別の DB につなぐテーブルの相手を読めないときは、決まった文で知らせ、DB の文は出さない", async () => {
    await enableLinkedTables(host);
    await withDatabase(host, async (db, database) => {
      await withDatabase(host, async (far, other) => {
        const name = `dummy_${process.pid}`;
        const server = (change: Record<string, string | number> = {}) =>
          Object.entries({
            HOST: "127.0.0.1",
            DATABASE: other,
            USER: name,
            PASSWORD: "DUMMY",
            PORT: 3306,
            ...change,
          })
            .map(([key, value]) => `${key} ${typeof value === "number" ? value : `'${value}'`}`)
            .join(", ");
        await far.query("CREATE TABLE t (id int PRIMARY KEY)");
        await far.query(`CREATE USER ${name} IDENTIFIED BY 'DUMMY'`);
        await far.query(`GRANT ALL ON ${other}.* TO ${name}`);
        await db.query(`CREATE SERVER ${name} FOREIGN DATA WRAPPER mysql OPTIONS (${server()})`);
        try {
          await db.query(`CREATE TABLE linked (id int PRIMARY KEY) ENGINE=FEDERATED CONNECTION='${name}/t'`);
          const read = () =>
            readDefinition(MARIADB_SOURCE, { host, database, user: "root" }).then(
              () => undefined,
              (e) => e.text,
            );
          expect(await read()).toBeUndefined();
          const problems: Record<string, string | number>[] = [
            { HOST: "dummy.invalid" },
            { PORT: 1 },
            { PASSWORD: "x" },
            { DATABASE: "dummy" },
          ];
          for (const problem of problems) {
            await db.query(`ALTER SERVER ${name} OPTIONS (${server(problem)})`);
            await db.query("FLUSH TABLES");
            expect(await read(), JSON.stringify(problem)).toEqual({ key: "source.linkedTable" });
          }
          await db.query(`ALTER SERVER ${name} OPTIONS (${server()})`);
          await far.query("DROP TABLE t");
          await db.query("FLUSH TABLES");
          expect(await read()).toEqual({ key: "source.linkedTable" });
        } finally {
          await db.query(`DROP SERVER ${name}`);
          await far.query(`DROP USER ${name}`);
        }
      });
      // 本人のログインの失敗は、今までどおりの文で知らせる
      await expect(
        readDefinition(MARIADB_SOURCE, { host, database, user: "nobody", password: "x" }),
      ).rejects.toMatchObject({ text: { key: "source.wrongPassword" } });
    });
  });

  test("行をまとめる長さの上限が小さい DB でも、定義が途中で切れない", async () => {
    await withDatabase(host, async (db, database) => {
      const columns = Array.from({ length: 200 }, (_, i) => `c${i} int COMMENT '${"説明".repeat(50)}'`);
      await db.query(`CREATE TABLE a (${columns}); CREATE TABLE b LIKE a`);
      const [[before]] = (await db.query("SELECT @@GLOBAL.group_concat_max_len AS n")) as never as [
        [{ n: number }],
      ];
      await db.query("SET GLOBAL group_concat_max_len = 1024");
      try {
        const found = await readDefinition(MARIADB_SOURCE, { host, database, user: "root" });
        expect(found.columns).toHaveLength(400);
        expect(modelFromDefinition(MARIADB_SOURCE, "x", found).model.tables).toHaveLength(2);
      } finally {
        await db.query(`SET GLOBAL group_concat_max_len = ${before.n}`);
      }
    });
  });
});

test("証明書を確かめる設定では、自動で作られた証明書を断り、専用の認証局なら CA 証明書で接続する", async () => {
  const [automatic, , host] = MARIADB_HOSTS as [string, string, string];
  const read = (at: string, tls: "" | "off" | "encrypt" | "verify") =>
    readDefinition(MARIADB_SOURCE, { host: at, user: "root", database: "test_tls", tls });
  const dir = await mkdtemp(join(tmpdir(), "ca-"));
  const env = { ...process.env };
  const databases = await Promise.all(
    [host, automatic].map((at) => createConnection({ host: at, user: "root" })),
  );
  const [custom] = databases as [Connection, Connection];
  try {
    for (const db of databases) await db.query("CREATE DATABASE IF NOT EXISTS test_tls");
    for (const at of [automatic, host]) {
      for (const tls of ["", "off", "encrypt"] as const) await read(at, tls);
      await expect(read(at, "verify")).rejects.toThrow(/証明書を確かめられません.*MYSQL_SSL_CA/);
    }
    // 証明書は、compose.yaml のコマンドが起動のときに作る
    const [rows] = (await custom.query(
      "SELECT CONVERT(LOAD_FILE('/tmp/tls/ca.pem') USING utf8mb4) AS ca",
    )) as never as [[{ ca: string }]];
    process.env.MYSQL_SSL_CA = join(dir, "ca.pem");
    await writeFile(process.env.MYSQL_SSL_CA, rows[0].ca);
    await read(host, "verify");
    await expect(read(automatic, "verify")).rejects.toThrow("証明書を確かめられません");
    // 画面では、「証明書も確かめる」を選ばなければ、環境変数があっても確かめない
    await read(automatic, "");
    // 同じ DB の別の名前。証明書には書いていない
    await expect(read("mariadb-other-name", "verify")).rejects.toThrow(
      "証明書の名前が、接続先のホスト名と一致しません",
    );
  } finally {
    process.env = env;
    await rm(dir, { recursive: true });
    for (const db of databases) {
      await db.query("DROP DATABASE IF EXISTS test_tls");
      await db.end();
    }
  }
});

test("compare は、MYSQL_SSL_CA がなければ証明書を確かめない。system なら、Node.js が信頼する認証局で確かめる", async () => {
  const host = MARIADB_HOSTS[2] as string;
  await withDatabase(host, async (db, database) => {
    await db.query("CREATE TABLE a (id int PRIMARY KEY)");
    const [rows] = (await db.query(
      "SELECT CONVERT(LOAD_FILE('/tmp/tls/ca.pem') USING utf8mb4) AS ca",
    )) as never as [[{ ca: string }]];
    const dir = await mkdtemp(join(tmpdir(), "ca-"));
    try {
      const [ca, model] = [join(dir, "ca.pem"), join(dir, "x.kasasagi.json")];
      await writeFile(ca, rows[0].ca);
      await writeFile(model, serializeModel(emptyModel("x", "mariadb")));
      const compare = (env: Record<string, string>) => {
        const { status, stderr } = spawnSync(
          process.execPath,
          ["src/cli/main.ts", "compare", model, "--db", "--lang", "ja"],
          {
            env: {
              PATH: process.env.PATH,
              MYSQL_HOST: host,
              MYSQL_USER: "root",
              MYSQL_DATABASE: database,
              ...env,
            },
            encoding: "utf8",
          },
        );
        return { status, refused: stderr.includes("証明書を確かめられませんでした") };
      };
      // 1 は、つながって比べた結果(DB だけにテーブルがある)
      const connected = { status: 1, refused: false };
      const refused = { status: 2, refused: true };
      expect(compare({})).toEqual(connected);
      expect(compare({ MYSQL_SSL_CA: ca })).toEqual(connected);
      expect(compare({ MYSQL_SSL_CA: "system" })).toEqual(refused);
      // Node.js が信頼する認証局に足すと、system でつながる
      expect(compare({ MYSQL_SSL_CA: "system", NODE_EXTRA_CA_CERTS: ca })).toEqual(connected);
      // OS の一覧の場所に置いただけでは、つながらない
      expect(compare({ MYSQL_SSL_CA: "system", SSL_CERT_FILE: ca })).toEqual(refused);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
