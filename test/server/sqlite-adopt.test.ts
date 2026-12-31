// 本物の SQLite から読んだ相手から、選んで取り入れる。
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, test } from "vitest";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { importFiles } from "../../src/server/import/index.ts";
import {
  adoptionFromDatabase,
  changesKeyKindFromDatabase,
  keepsOrderFromDatabase,
} from "../adopt-samples.ts";
import { forSqlite } from "../sqlite-samples.ts";

const library = forSqlite(
  parseModel(readFileSync(new URL("../../examples/library.kasasagi.json", import.meta.url), "utf8")),
);
const COUNT = Number(process.env.ADOPT_DB_TIMES ?? 10);
const FROM = Number(process.env.ADOPT_SEED ?? 1);

let dir: string;
let serial = 0;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "adopt-"));
});
afterAll(() => rm(dir, { recursive: true }));

/** 空のファイルに DDL を流して、取り込む */
async function roundTrip(m: Model) {
  const path = join(dir, `${serial++}.db`);
  const db = new DatabaseSync(path);
  db.exec(generateDdl(m));
  db.close();
  return importFiles("sqlite", "x", [new File([readFileSync(path)], "x.db")]);
}

test("全部なら違いが 0 になり、一部なら選んだものだけが変わる", { timeout: 3_600_000 }, async () => {
  expect(COUNT).toBeGreaterThan(0);
  await adoptionFromDatabase(library, roundTrip, { from: FROM, count: COUNT });
});

test("キーの並びだけを取り入れても、選んでいないリレーションは変えず、DB に作れる", () =>
  keepsOrderFromDatabase("sqlite", roundTrip));

test("DB でユニーク制約がインデックスに変わったのを取り入れると、DB と同じになる", () =>
  changesKeyKindFromDatabase("sqlite", roundTrip));
