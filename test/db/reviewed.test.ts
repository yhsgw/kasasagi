// 以前の版で付けた「確認済み」が、そのまま効くことを確かめる。説明の一部は、DB に流す問い合わせが決めている。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { run } from "../../src/cli/command.ts";
import { parseModel } from "../../src/core/file.ts";
import { importModel } from "../../src/server/import/index.ts";
import { expectContents } from "../reviewed-contents.ts";
import { EVERY_DETAIL, RECENT_DETAILS } from "./reviewed-samples.ts";
import { HOSTS, withDatabase } from "./server.ts";

const at = (path: string) => fileURLToPath(new URL(`../frozen/reviewed/${path}`, import.meta.url));

afterEach(() => vi.unstubAllEnvs());

describe.each(HOSTS)("%s", (host) => {
  test.each([
    ["postgresql", EVERY_DETAIL, 0, 55],
    ["postgresql-18", RECENT_DETAILS, 180000, 3],
  ])("%s", async (name, sql, oldest, count) => {
    await withDatabase(host, async (db, database) => {
      const { rows } = await db.query("select current_setting('server_version_num')::int as version");
      if (rows[0].version < oldest) return;
      await db.query(sql);
      const model = at(`${name}/model.kasasagi.json`);
      const mine = parseModel(readFileSync(model, "utf8"));
      const found = await importModel({
        ...{ database: "postgresql", name: mine.name, schema: "public" },
        connection: { host, database, user: "postgres" },
      });
      expect(await expectContents(mine, found, "database", at(`${name}/contents.jsonl`))).toBe(count);

      // 隣に置いた、以前の版で作った記録を読む
      for (const [key, value] of Object.entries({ PGHOST: host, PGUSER: "postgres", PGDATABASE: database }))
        vi.stubEnv(key, value);
      const written = { out: "", err: "" };
      const code = await run(["compare", model, "--db", "--format", "json"], {
        stdout: (t) => {
          written.out += t;
        },
        stderr: (t) => {
          written.err += t;
        },
      });
      expect(JSON.parse(written.out)).toMatchObject({
        result: "same",
        differences: [],
        notCompared: [],
        reviewed: count,
        unusedReviews: [],
      });
      expect({ code, err: written.err }).toEqual({ code: 0, err: "" });
    });
  });

  test("表領域を指定したマテリアライズドビュー", async () => {
    await withDatabase(host, async (db, database) => {
      const space = `space_${database}`;
      await db.query("set allow_in_place_tablespaces = on");
      await db.query(`create tablespace ${space} location ''`);
      try {
        await db.query(`create materialized view cached tablespace ${space} as select 1 as id`);
        const found = await importModel({
          ...{ database: "postgresql", name: "x", schema: "public" },
          connection: { host, database, user: "postgres" },
        });
        const mine = structuredClone(found.model);
        await expectContents(mine, found, "database", at("postgresql/tablespace.jsonl"));
      } finally {
        await db.query("drop materialized view if exists cached");
        await db.query(`drop tablespace ${space}`);
      }
    });
  });
});
