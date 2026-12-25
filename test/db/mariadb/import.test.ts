import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Connection, createConnection } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import { MARIADB_SOURCE } from "../../../src/core/dialects/mariadb/catalog.ts";
import { MYSQL_SOURCE, modelFromDefinition } from "../../../src/core/dialects/mysql/catalog.ts";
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
