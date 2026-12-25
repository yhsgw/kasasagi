// 本物の PostgreSQL から読んだ相手から、選んで取り入れる。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { modelFromCatalog } from "../../src/core/dialects/postgresql/catalog.ts";
import { parseModel } from "../../src/core/file.ts";
import { readCatalog } from "../../src/server/import/postgresql.ts";
import { adoptionFromDatabase } from "../adopt-samples.ts";
import { HOSTS, withDatabase } from "./server.ts";

const library = parseModel(
  readFileSync(new URL("../../examples/library.kasasagi.json", import.meta.url), "utf8"),
);
const COUNT = Number(process.env.ADOPT_DB_TIMES ?? 6);
const FROM = Number(process.env.ADOPT_SEED ?? 1);

test.each(HOSTS.map((host, i) => [host, FROM + i * COUNT] as const))(
  "全部なら違いが 0 になり、一部なら選んだものだけが変わる: %s",
  { timeout: 3_600_000 },
  async (host, from) => {
    expect(COUNT).toBeGreaterThan(0);
    await adoptionFromDatabase(
      library,
      (m) =>
        withDatabase(host, async (db, database) => {
          await db.query(generateDdl(m));
          return modelFromCatalog("x", await readCatalog({ host, database, user: "postgres" }, "public"));
        }),
      { from, count: COUNT },
    );
  },
);
