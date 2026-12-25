import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { MYSQL_SOURCE } from "../../../src/core/dialects/mysql/catalog.ts";
import { readDefinition } from "../../../src/server/import/mysql.ts";
import { makeCertificates } from "../certificates.ts";
import { testImport } from "./import-suite.ts";
import { HOSTS, withDatabase } from "./server.ts";
import { MYSQL_TARGET } from "./target.ts";

testImport(MYSQL_TARGET);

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
      readDefinition(MYSQL_SOURCE, { host, database, user: "root", tls });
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
