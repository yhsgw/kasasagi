import { describe, expect, test } from "vitest";
import { generateDdl } from "../../../src/core/dialects/index.ts";
import { MARIADB } from "../../../src/core/dialects/mariadb/product.ts";
import { emptyModel, type Model } from "../../../src/core/model.ts";
import { reference } from "../../mysql-samples.ts";
import { testDdl } from "../mysql/ddl-suite.ts";
import { MARIADB_HOSTS, withDatabase } from "../mysql/server.ts";
import { MARIADB_TARGET } from "../mysql/target.ts";

testDdl(MARIADB_TARGET);

describe.each(MARIADB_HOSTS)("%s", (host) => {
  // KEYWORDS の表には予約語かどうかがないので、1 語ずつ試す
  test("引用符が要る語を、すべて把握している", async () => {
    await withDatabase(host, async (db) => {
      const [rows] = await db.query("SELECT LOWER(WORD) AS word FROM information_schema.KEYWORDS");
      const words = (rows as { word: string }[])
        .map((r) => r.word)
        .filter((w) => /^[a-z_][a-z0-9_]*$/.test(w));
      expect(words.length).toBeGreaterThan(500);
      const failed: string[] = [];
      for (const word of words) {
        // 構文だけを確かめる。テーブルは作らない
        await db.query(`PREPARE s FROM 'CREATE TABLE ${word} (${word} int)'`).catch(() => failed.push(word));
      }
      expect(failed.filter((w) => !MARIADB.reserved.has(w))).toEqual([]);
      expect(failed.length).toBeGreaterThan(200);
    });
  });

  test("外部キーの名前の重複は、注意のとおりに、版によって失敗する", async () => {
    const one = reference("int", "int");
    const child = one.tables?.[1];
    const relation = one.relations?.[0];
    if (!child || !relation) throw new Error("見本がない");
    const model: Model = {
      ...emptyModel("x", "mariadb"),
      tables: [...(one.tables ?? []), { ...child, name: "t2" }],
      relations: [relation, { ...relation, child: { ...relation.child, table: "t2" } }],
    };
    await withDatabase(host, async (db) => {
      const result = db.query(generateDdl(model));
      if (host === "mariadb-123") await result;
      else await expect(result).rejects.toThrow(/errno: 121/);
    });
  });
});
