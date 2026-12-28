// でたらめに作った、データのある DB を、モデルに合わせる。
// 流した違いは 0 になり、流さなかった違い、データ、図にできない定義は、そのまま残る。
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { Alteration } from "../../src/core/alter/plan.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { scramble, withPlainViews, withSeeds } from "../adopt-samples.ts";
import { decorate, fill, narrowed, withoutTable } from "../alter-samples.ts";
import { checkDesign } from "../texts.ts";
import { applyAlter } from "./alter-run.ts";
import { HOSTS, withDatabase } from "./server.ts";

const library = parseModel(
  readFileSync(new URL("../../examples/library.kasasagi.json", import.meta.url), "utf8"),
);
const COUNT = Number(process.env.ALTER_DB_TIMES ?? 20);
const FROM = Number(process.env.ALTER_SEED ?? 1);

const hasErrors = (m: Model) => checkDesign(m).some((i) => i.severity === "error");
const kindsOf = (a: Alteration) =>
  a.included.map((d) => (d.op === "remove" ? `add ${d.object}` : `${d.object}.${d.field}`));

test.each(HOSTS.map((host, i) => [host, FROM + i * COUNT] as const))(
  "でたらめな DB でも、流した違いは 0 になり、ほかは変わらない: %s",
  { timeout: 3_600_000 },
  async (host, from) => {
    const kinds = new Map<string, number>();
    await withSeeds(from, COUNT, async (rand) => {
      const s = scramble(withPlainViews(library), rand, Math.floor(rand() * 6), (m) =>
        hasErrors(m) ? undefined : m,
      );
      // 向きも混ぜる。取り込んだものを消していくと、足す変更が多くなる
      const [mine, base] = rand() < 0.5 ? [s.mine, s.theirs] : [s.theirs, s.mine];
      const old = withoutTable(narrowed(base, rand), rand);
      if (hasErrors(old)) return;
      await withDatabase(host, async (db, name) => {
        // 元のテーブルがないビューは、作れない
        const created = await db.query(generateDdl(old)).then(
          () => true,
          () => db.query("rollback").then(() => false),
        );
        if (!created) await db.query(generateDdl({ ...old, views: [] }));
        await fill(db, old);
        await decorate(db, old, rand);
        for (const kind of kindsOf(await applyAlter(mine, db, host, name)))
          kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      });
    });
    if (process.env.ALTER_SHOW) console.log(host, [...kinds].map(([k, n]) => `${k}: ${n}`).join(", "));
    if (COUNT < 20) return;
    // 試したつもりで、1 つも試していないものがないように
    for (const kind of ["table", "column", "index", "relation"])
      expect([...kinds.keys()]).toContain(`add ${kind}`);
    for (const field of ["type", "notNull", "default"])
      expect([...kinds.keys()]).toContain(`column.${field}`);
  },
);
