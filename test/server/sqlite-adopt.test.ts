// 本物の SQLite から読んだ相手から、選んで取り入れる。
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel } from "../../src/core/file.ts";
import { importFiles } from "../../src/server/import/index.ts";
import { adoptionFromDatabase } from "../adopt-samples.ts";
import { forSqlite } from "../sqlite-samples.ts";

const library = forSqlite(
  parseModel(readFileSync(new URL("../../examples/library.kasasagi.json", import.meta.url), "utf8")),
);
const COUNT = Number(process.env.ADOPT_DB_TIMES ?? 10);
const FROM = Number(process.env.ADOPT_SEED ?? 1);

test("全部なら違いが 0 になり、一部なら選んだものだけが変わる", { timeout: 3_600_000 }, async () => {
  expect(COUNT).toBeGreaterThan(0);
  const dir = await mkdtemp(join(tmpdir(), "adopt-"));
  let serial = 0;
  try {
    await adoptionFromDatabase(
      library,
      async (m) => {
        const path = join(dir, `${serial++}.db`);
        const db = new DatabaseSync(path);
        db.exec(generateDdl(m));
        db.close();
        return importFiles("sqlite", "x", [new File([readFileSync(path)], "x.db")]);
      },
      { from: FROM, count: COUNT },
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});
