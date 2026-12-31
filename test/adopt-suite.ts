// 選んで取り入れる操作が、どんな違いと選択でも守る性質。失敗したら、理由に出る種で繰り返せる。
// 並べて動かせるように、相手の種類ごとに、別のファイルから呼ぶ。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parseModel } from "../src/core/file.ts";
import type { Model } from "../src/core/model.ts";
import { asImported, otherOf, referable, scramble, tryAdoption, withSeeds } from "./adopt-samples.ts";
import { trickyBigQuery } from "./bigquery-samples.ts";
import { forMariadb } from "./mariadb-samples.ts";
import { forMysql, trickyMysql } from "./mysql-samples.ts";
import { trickyModel } from "./samples.ts";
import { trickySqlite } from "./sqlite-samples.ts";
import { bigqueryViews, mysqlViews, postgresqlViews, sqliteViews } from "./view-samples.ts";

const example = (name: string) =>
  parseModel(readFileSync(new URL(`../examples/${name}.kasasagi.json`, import.meta.url), "utf8"));

export const BASES: [string, () => Model][] = [
  ["library", () => example("library")],
  ["難しい PostgreSQL", () => trickyModel()],
  ["PostgreSQL のビュー", () => postgresqlViews()],
  ["難しい MySQL", () => trickyMysql()],
  ["MySQL のビュー", () => mysqlViews(forMysql)],
  ["MariaDB のビュー", () => mysqlViews(forMariadb)],
  ["難しい SQLite", () => trickySqlite()],
  ["SQLite のビュー", () => sqliteViews()],
  ["難しい BigQuery", () => trickyBigQuery()],
  ["BigQuery のビュー", () => bigqueryViews()],
];

/** 多い回数で確かめるときだけ、環境変数で増やす */
export const TIMES = Number(process.env.ADOPT_TIMES ?? 40);
const FROM = Number(process.env.ADOPT_SEED ?? 1);

export function adoptionSuite(kind: "model" | "database"): void {
  test.each(BASES)(
    "全部なら違いが 0 になり、一部なら選んだものだけが変わる: %s",
    { timeout: 3_600_000 },
    async (_, base) => {
      let chosen = 0;
      Object.assign(referable, { plans: 0, keys: 0 });
      await withSeeds(FROM, TIMES, (rand) => {
        const s = scramble(base(), rand, 1 + Math.floor(rand() * 9));
        const theirs = kind === "model" ? s.theirs : asImported(s.theirs);
        chosen += tryAdoption(s, otherOf(theirs, kind), rand).chosen;
      });
      expect(chosen).toBeGreaterThan(TIMES);
      expect(referable.plans).toBeGreaterThan(TIMES);
      expect(referable.keys).toBeGreaterThan(0);
    },
  );
}
