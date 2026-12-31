// 同じカラムの組を、別の並びで持つキーと、それを参照するリレーションの、でたらめな組。
// 両側とも作れる設計なら、どの違いを選んでも、並びの合わない外部キーを作らない。
import { expect, test } from "vitest";
import { adopt } from "../../src/core/compare/adopt.ts";
import { choose, planAll } from "../../src/core/compare/choose.ts";
import { NO_RENAMES } from "../../src/core/compare/evaluate.ts";
import { dialectOf } from "../../src/core/dialects/index.ts";
import { type Database, emptyModel, type Model, type Relation } from "../../src/core/model.ts";
import { otherOf, withSeeds } from "../adopt-samples.ts";
import { checkDesign } from "../texts.ts";

type Rand = () => number;
const TIMES = Number(process.env.ADOPT_TIMES ?? 40) * 20;
const FROM = Number(process.env.ADOPT_SEED ?? 1);

const ORDERS = ["ab", "ba", "a", "b", "bc", "cb", "abc", "bca", "cab"];
const some = (rand: Rand, names: string, rate: number) => [...names].filter(() => rand() < rate);

/** t から p への外部キー。selfish なら、p から p へのものも混ぜる */
function design(rand: Rand, database: Database, selfish: boolean): Model {
  const order = () => [...(ORDERS[Math.floor(rand() * ORDERS.length)] as string)];
  const relation = (name: string): Relation => {
    const self = selfish && rand() < 0.15;
    const [start, columns] = [Math.floor(rand() * 3), order()];
    return {
      name,
      parent: { table: "p", columns },
      child: {
        table: self ? "p" : "t",
        columns: columns.map((_, i) => (self ? "abc" : "xyz")[(i + start) % 3] as string),
      },
      childCardinality: "0..n",
      ...(rand() < 0.3 ? { onDelete: "cascade" } : {}),
    };
  };
  const columns = (names: string) => [...names].map((name) => ({ name, type: "int", notNull: true }));
  return {
    ...emptyModel("x", database),
    tables: [
      {
        name: "p",
        columns: columns("abc"),
        ...(rand() < 0.9 ? { primaryKey: { columns: order() } } : {}),
        uniques: some(rand, "uv", 0.4).map((name) => ({ name, columns: order() })),
        indexes: some(rand, "ij", 0.3).map((name) => ({
          name,
          ...(rand() < 0.5 ? { unique: true } : {}),
          columns: order().map((c) => ({ name: c })),
        })),
      },
      { name: "t", columns: columns("xyz") },
    ],
    relations: some(rand, "fg", 0.6).map(relation),
    layout: { p: { x: 0, y: 0 }, t: { x: 400, y: 0 } },
  };
}

// MariaDB では、自分自身を参照する外部キーに自動で付くインデックスも、参照先に使える。それだけを頼りに
// 作れるリレーションは、頼る相手を 1 つに決められないので、ここでは試さない
test.each([
  ["mysql", true],
  ["mariadb", false],
] as const)("片方だけを選んでも、キーとリレーションの並びは食い違わない: %s", async (database, selfish) => {
  let [chosen, together] = [0, 0];
  await withSeeds(FROM, TIMES, (rand) => {
    const valid = (): Model => {
      for (;;) {
        const m = design(rand, database, selfish);
        if (!checkDesign(m).some((i) => i.severity === "error")) return m;
      }
    };
    const [mine, theirs] = [valid(), valid()];
    const plan = planAll(mine, otherOf(theirs, rand() < 0.5 ? "database" : "model"), NO_RENAMES);
    const asked = [...plan.differences.keys()].filter(() => rand() < 0.4);
    const ids = choose(plan, new Set(), asked);
    chosen += asked.length;
    together += ids.size - asked.length;
    const { model } = adopt(plan, mine, ids, (m) => m);
    const { isOutOfOrder } = dialectOf(model);
    expect(model.relations.filter((r) => isOutOfOrder?.(model, r))).toEqual([]);
  });
  // 何も選ばないか、いつも全部を一緒に選ぶなら、確かめたことにならない
  expect(chosen).toBeGreaterThan(TIMES);
  expect(together).toBeGreaterThan(0);
  expect(together).toBeLessThan(chosen);
});
