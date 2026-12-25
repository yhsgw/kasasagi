// 本物の MySQL と MariaDB から読んだ相手から、選んで取り入れる。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { generateDdl } from "../../../src/core/dialects/index.ts";
import { modelFromDefinition } from "../../../src/core/dialects/mysql/catalog.ts";
import { parseModel } from "../../../src/core/file.ts";
import { readDefinition } from "../../../src/server/import/mysql.ts";
import { adoptionFromDatabase } from "../../adopt-samples.ts";
import { withDatabase } from "./server.ts";
import type { Target } from "./target.ts";

const COUNT = Number(process.env.ADOPT_DB_TIMES ?? 6);
const FROM = Number(process.env.ADOPT_SEED ?? 1);

export function testAdoption({ source, hosts, convert }: Target): void {
  const library = convert(
    parseModel(readFileSync(new URL("../../../examples/library.kasasagi.json", import.meta.url), "utf8")),
  );
  test.each(hosts.map((host, i) => [host, FROM + i * COUNT] as const))(
    "全部なら違いが 0 になり、一部なら選んだものだけが変わる: %s",
    { timeout: 3_600_000 },
    async (host, from) => {
      expect(COUNT).toBeGreaterThan(0);
      await adoptionFromDatabase(
        library,
        (m) =>
          withDatabase(host, async (db, database) => {
            await db.query(generateDdl(m));
            return modelFromDefinition(
              source,
              "x",
              await readDefinition(source, { host, database, user: "root" }),
            );
          }),
        { from, count: COUNT },
      );
    },
  );
}
