// モデル → DDL → MySQL → 取り込みで、元の定義に戻ることを確かめる。
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import { generateDdl } from "../../../src/core/dialects/index.ts";
import { modelFromDefinition, parseDefinition } from "../../../src/core/dialects/mysql/catalog.ts";
import { QUERY } from "../../../src/core/dialects/mysql/query.ts";
import { canonicalType } from "../../../src/core/dialects/mysql/types.ts";
import { parseModel, serializeModel } from "../../../src/core/file.ts";
import { type Model, resolveType } from "../../../src/core/model.ts";
import { readDefinition } from "../../../src/server/import/mysql.ts";
import { generateModel } from "../../generate.ts";
import { forMysql, trickyMysql } from "../../mysql-samples.ts";
import { builtinNamesModel, cyclicModel } from "../../samples.ts";
import { makeCertificates } from "../certificates.ts";
import { HOSTS, withDatabase } from "./server.ts";
import { UNSUPPORTED } from "./unsupported.ts";

const example = (name: string) =>
  forMysql(
    parseModel(readFileSync(new URL(`../../../examples/${name}.kasasagi.json`, import.meta.url), "utf8")),
  );

/** DDL に残らない情報(型ドメイン、多重度の細かい区別、配置、主キーの名前)を除いた形 */
function comparableForm(model: Model): string {
  return serializeModel({
    ...model,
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
      primaryKey: t.primaryKey && { columns: t.primaryKey.columns },
    })),
    relations: model.relations.map((r) => ({ ...r, childCardinality: "0..n" })),
  });
}

const importFrom = async (host: string, database: string, name = "x") =>
  modelFromDefinition(name, await readDefinition({ host, database, user: "root" }));

describe.each(HOSTS)("%s", (host) => {
  test.each<[string, Model]>([
    ["例 shop", example("shop")],
    ["例 library", example("library")],
    ["難しい組み合わせ", trickyMysql()],
    ["循環する参照", forMysql(cyclicModel())],
    ["組み込みと同じ名前", forMysql(builtinNamesModel())],
    ["100 テーブル", forMysql(generateModel(100))],
  ])("往復すると元の定義に一致する: %s", async (_title, model) => {
    await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(model));
      const { model: back, skipped } = await importFrom(host, database, model.name);
      expect(comparableForm(back)).toBe(comparableForm(model));
      expect(skipped).toEqual([]);
    });
  });

  test("利用者が流した問い合わせの結果のファイルからも、同じ内容を読める", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(trickyMysql()));
      const [rows] = await db.query({
        sql: QUERY,
        rowsAsArray: true,
        typeCast: (field) => field.string("utf8"),
      });
      const definition = parseDefinition(`${(rows as string[][])[0]?.[0]}\n`);
      expect(definition).toBeDefined();
      if (!definition) return;
      expect(modelFromDefinition("x", definition)).toEqual(await importFrom(host, database));
    });
  });

  test("取り込めないものを、黙って落とさずに知らせる", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(UNSUPPORTED.replaceAll("OTHER_DB", `${database}_other`));
      try {
        const { model, skipped } = await importFrom(host, database);
        const lines = skipped.map((s) => JSON.stringify(s).replaceAll(database, "DB")).sort();
        const text = `${serializeModel(model)}${lines.join("\n")}\n`;
        await expect(text).toMatchFileSnapshot("../../frozen/mysql/import-unsupported.txt");
      } finally {
        await db.query(`DROP TABLE items; DROP DATABASE ${database}_other`);
      }
    });
  });

  test.each(["SELECT", "REFERENCES"])("%s の権限だけの利用者でも、外部キーまで読める", async (privilege) => {
    await withDatabase(host, async (db, database) => {
      const user = `reader_${process.pid}`;
      const password = randomBytes(12).toString("hex");
      await db.query(generateDdl(trickyMysql()));
      await db.query(
        `DROP USER IF EXISTS ${user}; CREATE USER ${user} IDENTIFIED BY '${password}'; GRANT ${privilege} ON ${database}.* TO ${user}`,
      );
      const env = { ...process.env };
      try {
        const { model } = modelFromDefinition("x", await readDefinition({ host, database, user, password }));
        if (privilege === "REFERENCES") {
          // 定義は見えても、データは読めない
          const reader = await createConnection({ host, database, user, password });
          await expect(reader.query("SELECT * FROM `order`")).rejects.toThrow(/denied/);
          await reader.end();
        }
        expect(model).toEqual((await importFrom(host, database)).model);
        await expect(readDefinition({ host, database, user, password: "wrong" })).rejects.toThrow(
          "ユーザー名かパスワードが違います",
        );
        await expect(readDefinition({ host, database: "mysql", user, password })).rejects.toThrow(
          "データベースがないか、読む権限がありません",
        );
        await expect(readDefinition({ host, user, password })).rejects.toThrow(
          new RegExp(`データベースを入力してください。あるのは: ${database}$`),
        );
        Object.assign(process.env, {
          MYSQL_HOST: host,
          MYSQL_DATABASE: database,
          MYSQL_USER: user,
          MYSQL_PWD: password,
        });
        await readDefinition({});
      } finally {
        process.env = env;
        await db.query(`DROP USER ${user}`);
      }
    });
  });

  test("取り込みと同じ設定の接続では、管理者でも DDL と書き込みを断られる", async () => {
    await withDatabase(host, async (db) => {
      await db.query("CREATE TABLE t (id int); SET SESSION TRANSACTION READ ONLY");
      await expect(db.query("CREATE TABLE u (id int)")).rejects.toThrow(/READ ONLY/);
      await expect(db.query("INSERT INTO t VALUES (1)")).rejects.toThrow(/READ ONLY/);
      await db.query("SET SESSION TRANSACTION READ WRITE");
    });
  });

  test("つながらないときの説明", async () => {
    const at = (more: object) => readDefinition({ host, user: "root", database: "mysql", ...more });
    await expect(at({ port: "5999" })).rejects.toThrow("接続を断られました");
    await expect(at({ host: "no-such-host.invalid" })).rejects.toThrow("ホストが見つかりません");
    await expect(at({ database: "no_such_db" })).rejects.toThrow("データベースがありません");
    await expect(at({ port: "abc" })).rejects.toThrow("ポート番号が正しくありません");
  });
});

test("専用の認証局を使う DB には、CA 証明書を指定すると、証明書を確かめて接続する", async () => {
  const host = HOSTS[1] as string;
  await withDatabase(host, async (db, database) => {
    const certificates = await makeCertificates(host);
    const dir = await mkdtemp(join(tmpdir(), "ca-"));
    const env = { ...process.env };
    const [[previous]] = (await db.query(
      "SELECT @@ssl_ca AS ca, @@ssl_cert AS cert, @@ssl_key AS `key`",
    )) as never as [[{ ca: string; cert: string; key: string }]];
    const use = async (name: string, certificate: { cert: string; key: string }) => {
      for (const [kind, text] of [["ca", certificates.ca], ...Object.entries(certificate)]) {
        await db.query(`SELECT ? INTO DUMPFILE '/var/lib/mysql-files/${database}-${name}-${kind}.pem'`, [
          text,
        ]);
        await db.query(`SET GLOBAL ssl_${kind} = '/var/lib/mysql-files/${database}-${name}-${kind}.pem'`);
      }
      await db.query("ALTER INSTANCE RELOAD TLS");
    };
    const read = (tls: "" | "off" | "encrypt" | "verify") =>
      readDefinition({ host, database, user: "root", tls });
    const authority = async (text: string) => {
      process.env.MYSQL_SSL_CA = join(dir, "ca.pem");
      await writeFile(process.env.MYSQL_SSL_CA, text);
    };
    try {
      await use("good", certificates.server);
      for (const tls of ["", "off", "encrypt"] as const) await read(tls);
      await expect(read("verify")).rejects.toThrow(/証明書を確かめられません.*MYSQL_SSL_CA/);
      await authority(certificates.ca);
      await read("verify");
      await authority(certificates.other);
      await expect(read("verify")).rejects.toThrow("証明書を確かめられません");

      await use("wrong", certificates.anotherHost);
      await authority(certificates.ca);
      await expect(read("verify")).rejects.toThrow("証明書の名前が、接続先のホスト名と一致しません");
    } finally {
      process.env = env;
      await rm(dir, { recursive: true });
      await db.query(
        `SET GLOBAL ssl_ca = '${previous.ca}'; SET GLOBAL ssl_cert = '${previous.cert}'; SET GLOBAL ssl_key = '${previous.key}'; ALTER INSTANCE RELOAD TLS`,
      );
    }
  });
});
