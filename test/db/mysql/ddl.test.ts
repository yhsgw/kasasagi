import { describe, expect, test } from "vitest";
import { MYSQL } from "../../../src/core/dialects/mysql/product.ts";
import { testDdl } from "./ddl-suite.ts";
import { HOSTS, withDatabase } from "./server.ts";
import { MYSQL_TARGET } from "./target.ts";

testDdl(MYSQL_TARGET);

describe.each(HOSTS)("%s", (host) => {
  test("引用符が要る語を、すべて把握している", async () => {
    await withDatabase(host, async (db) => {
      const [rows] = await db.query(
        "SELECT LOWER(WORD) AS word FROM information_schema.KEYWORDS WHERE RESERVED = 1",
      );
      expect((rows as { word: string }[]).map((r) => r.word).filter((w) => !MYSQL.reserved.has(w))).toEqual(
        [],
      );
    });
  });
});
