// DB を変える SQL を作って流し、変わるべきものだけが変わったことを確かめる。
import type pg from "pg";
import { expect } from "vitest";
import { type Alteration, planAlter } from "../../src/core/alter/plan.ts";
import { writeAlteration } from "../../src/core/alter/write.ts";
import type { Other } from "../../src/core/compare/evaluate.ts";
import { modelFromCatalog } from "../../src/core/dialects/postgresql/catalog.ts";
import type { Model } from "../../src/core/model.ts";
import { readForAlter } from "../../src/server/import/postgresql.ts";
import { dataOf, definitionsOf } from "../alter-samples.ts";

async function planFor(mine: Model, host: string, database: string, schema = "public"): Promise<Alteration> {
  const { catalog, facts } = await readForAlter({ host, database, user: "postgres" }, schema);
  const now: Other = {
    ...modelFromCatalog("x", catalog),
    theirs: { kind: "database", database: "postgresql", schema },
  };
  return planAlter(mine, now, facts);
}
export const idsOf = (a: Alteration) => ({
  included: a.included.map((d) => d.id).sort(),
  omitted: a.omitted.map((o) => o.difference.id).sort(),
});

/** 選んだ変更だけで変わる定義の名前か */
function mayChange(a: Alteration): (name: string) => boolean {
  const changed = new Set(
    a.included.flatMap((d) => {
      if (d.object === "column" && d.field !== undefined) return [`column ${d.table}.${d.name}`];
      return [];
    }),
  );
  // 採番の型を広げても、始まり、増分、今の番号は変わらない
  return (name) => changed.has(name.replaceAll('"', ""));
}

/** 流して、変わるべきものだけが変わったことを確かめる。流した変更の種類を返す */
export async function applyAlter(
  mine: Model,
  db: pg.Client,
  host: string,
  name: string,
): Promise<Alteration> {
  const a = await planFor(mine, host, name);
  const [data, definitions] = [await dataOf(db, a.now.tables), await definitionsOf(db)];
  const { sql } = writeAlteration(a, { transaction: true });
  await db.query(sql).catch((e: Error) => {
    throw new Error(`${e.message}\n${sql}`);
  });
  expect(await dataOf(db, a.now.tables), sql).toEqual(data);

  const now = await definitionsOf(db);
  const allowed = mayChange(a);
  for (const [key, body] of definitions) if (!allowed(key)) expect([key, now.get(key)]).toEqual([key, body]);

  const after = await planFor(mine, host, name);
  const left = idsOf(after);
  expect([...left.included, ...left.omitted].sort(), sql).toEqual(idsOf(a).omitted);
  return a;
}
