// 本物の MySQL と MariaDB から読んだ相手から、選んで取り入れる。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { choose, planAll } from "../../../src/core/compare/choose.ts";
import { NO_RENAMES } from "../../../src/core/compare/evaluate.ts";
import { generateDdl } from "../../../src/core/dialects/index.ts";
import { modelFromDefinition } from "../../../src/core/dialects/mysql/catalog.ts";
import { parseModel } from "../../../src/core/file.ts";
import { placeAdded } from "../../../src/core/layout.ts";
import { emptyModel, type Model } from "../../../src/core/model.ts";
import { readDefinition } from "../../../src/server/import/mysql.ts";
import { adoptionFromDatabase, expectAdopted, otherOf } from "../../adopt-samples.ts";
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

  /** t (x, y, z) が、p の (a, b) を参照する。child と parent は、カラムを 1 文字ずつ並べたもの */
  const composite = (
    primaryKey: string,
    more: { child?: string; parent?: string; unique?: string } = {},
  ): Model => ({
    ...emptyModel("x", source.product.database),
    tables: [
      {
        name: "p",
        columns: ["a", "b"].map((name) => ({ name, type: "int", notNull: true })),
        primaryKey: { columns: [...primaryKey] },
        ...(more.unique ? { uniques: [{ name: "u", columns: [...more.unique] }] } : {}),
      },
      { name: "t", columns: ["x", "y", "z"].map((name) => ({ name, type: "int" })) },
    ],
    relations: more.parent
      ? [
          {
            name: "f",
            parent: { table: "p", columns: [...more.parent] },
            child: { table: "t", columns: [...(more.child ?? "")] },
            childCardinality: "0..n",
          },
        ]
      : [],
  });
  const mine = composite("ab", { child: "xy", parent: "ab" });
  test.each(
    hosts.flatMap((host) =>
      (
        [
          ["主キーだけを選ぶ。リレーションは DB にない", mine, composite("ba"), "primaryKey:p"],
          [
            "主キーだけを選ぶ。リレーションは別のカラムを使う",
            mine,
            composite("ba", { child: "zx", parent: "ba" }),
            "primaryKey:p",
          ],
          [
            "主キーだけを選ぶ。リレーションはユニーク制約を使う",
            mine,
            composite("ba", { child: "xy", parent: "ab", unique: "ab" }),
            "primaryKey:p",
          ],
          [
            "リレーションだけを選ぶ",
            composite("ab"),
            composite("ba", { child: "yx", parent: "ba" }),
            "relation:t.f",
          ],
        ] as const
      ).map(([name, here, there, id]) => [host, name, here, there, id] as const),
    ),
  )("複合キーの並びの違いの片方だけを選んでも、DDL を流せる: %s %s", async (host, _, here, there, id) => {
    const { model, skipped } = await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(there));
      return modelFromDefinition(source, "x", await readDefinition(source, { host, database, user: "root" }));
    });
    const plan = planAll(placeAdded(here), otherOf(model, "database", skipped), NO_RENAMES);
    expect([...plan.differences.keys()]).toContain(id);
    const adopted = expectAdopted(plan, [], choose(plan, new Set(), [id]));
    await withDatabase(host, (db) => db.query(generateDdl(adopted)));
  });
}
