// 取り込みの結果が 1 文字も変わらないことを、保存しておいた結果と比べて確かめる。
import { describe, expect, test } from "vitest";
import { modelFromCatalog } from "../../src/core/dialects/postgresql/catalog.ts";
import { generateDdl } from "../../src/core/dialects/postgresql/ddl.ts";
import { serializeModel } from "../../src/core/file.ts";
import { readCatalog } from "../../src/server/import/postgresql.ts";
import { written } from "../notes.ts";
import { trickyModel } from "../samples.ts";
import { HOSTS, withDatabase } from "./server.ts";
import { UNSUPPORTED } from "./unsupported.ts";

describe.each(HOSTS)("%s", (host) => {
  test.each([
    ["unsupported", UNSUPPORTED],
    ["tricky", generateDdl(trickyModel())],
  ])("取り込みの結果: %s", async (name, sql) => {
    await withDatabase(host, async (db, database) => {
      await db.query(sql);
      const { model, skipped } = modelFromCatalog(
        "imported",
        await readCatalog({ host, database, user: "postgres" }, "public"),
      );
      // 15 は、ビューのカラムにテーブルの名前を付けて返す
      for (const v of model.views) v.sql = v.sql.map((line) => line.replace("SELECT items.", "SELECT "));
      const text = `${serializeModel(model)}${written(skipped)
        .map((s) => JSON.stringify(s))
        .join("\n")}\n`;
      await expect(text).toMatchFileSnapshot(`../frozen/postgresql/import-${name}.txt`);
    });
  });
});
