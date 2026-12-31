// 本物の PostgreSQL から読んだ相手から、選んで取り入れる。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { everything, planAll } from "../../src/core/compare/choose.ts";
import { compareWith, NO_RENAMES } from "../../src/core/compare/evaluate.ts";
import { type Pairing, renamesFrom } from "../../src/core/compare/renames.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { modelFromCatalog } from "../../src/core/dialects/postgresql/catalog.ts";
import { parseModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { readCatalog } from "../../src/server/import/postgresql.ts";
import {
  adoptionFromDatabase,
  changesKeyKindFromDatabase,
  expectAdopted,
  keepsOrderFromDatabase,
  otherOf,
} from "../adopt-samples.ts";
import { HOSTS, withDatabase } from "./server.ts";

const library = parseModel(
  readFileSync(new URL("../../examples/library.kasasagi.json", import.meta.url), "utf8"),
);
/** 空の DB に DDL を流して、取り込む */
const roundTrip = (host: string) => (m: Model) =>
  withDatabase(host, async (db, database) => {
    await db.query(generateDdl(m));
    return modelFromCatalog("x", await readCatalog({ host, database, user: "postgres" }, "public"));
  });
const COUNT = Number(process.env.ADOPT_DB_TIMES ?? 6);
const FROM = Number(process.env.ADOPT_SEED ?? 1);

test.each(HOSTS.map((host, i) => [host, FROM + i * COUNT] as const))(
  "全部なら違いが 0 になり、一部なら選んだものだけが変わる: %s",
  { timeout: 3_600_000 },
  async (host, from) => {
    expect(COUNT).toBeGreaterThan(0);
    await adoptionFromDatabase(library, roundTrip(host), { from, count: COUNT });
  },
);

test.each(HOSTS)("キーの並びだけを取り入れても、選んでいないリレーションは変えず、DB に作れる: %s", (host) =>
  keepsOrderFromDatabase("postgresql", roundTrip(host)),
);

test.each(HOSTS)("DB でユニーク制約がインデックスに変わったのを取り入れると、DB と同じになる: %s", (host) =>
  changesKeyKindFromDatabase("postgresql", roundTrip(host)),
);

test.each(HOSTS)(
  "DB で改名したテーブルと、残った主キーの名前を取り入れると、DB と同じになる: %s",
  async (host) => {
    const read = (database: string) =>
      readCatalog({ host, database, user: "postgres" }, "public").then((c) => modelFromCatalog("x", c));
    const { model, skipped } = await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(library));
      await db.query("alter table authors rename to writers");
      return read(database);
    });
    const other = otherOf(model, "database", skipped);
    const pairings: Pairing[] = [{ object: "table", mine: "authors", theirs: "writers" }];
    const plan = planAll(library, other, renamesFrom(pairings, library, model));
    expect([...plan.differences.keys()].sort()).toEqual(["primaryKey:authors:name", "table:authors:name"]);
    const adopted = expectAdopted(plan, pairings, everything(plan));
    expect(compareWith(adopted, other, NO_RENAMES).differences).toEqual([]);

    const back = await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(adopted));
      return read(database);
    });
    expect(back.model.tables).toEqual(model.tables);
  },
);
