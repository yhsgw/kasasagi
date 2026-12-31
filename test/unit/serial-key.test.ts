// MySQL と MariaDB は、serial のカラムに、書かなくてもユニーク制約を付ける。
// これを、外部キーの参照先になれるキーに数える。
import { describe, expect, test } from "vitest";
import { adopt } from "../../src/core/compare/adopt.ts";
import { choose, everything, type Plan, planAll } from "../../src/core/compare/choose.ts";
import { NO_RENAMES } from "../../src/core/compare/evaluate.ts";
import { startLineage } from "../../src/core/compare/lineage.ts";
import { type Column, emptyModel, type Model, type Relation, type Table } from "../../src/core/model.ts";
import { otherOf, withSeeds } from "../adopt-samples.ts";
import { serialReference } from "../mysql-samples.ts";
import { checkDesign } from "../texts.ts";
import { Screen } from "../unchecked-screen.ts";

const MYSQL = ["mysql", "mariadb"] as const;
type Database = (typeof MYSQL)[number];
const NUMBERED = { type: "bigint unsigned", notNull: true, identity: "byDefault" } as const;
const PLAIN = { type: "bigint unsigned", notNull: true } as const;
const UNIQUE: Partial<Table> = { uniques: [{ name: "n", columns: ["n"] }] };
const PK = "primaryKey:p";
const F = "relation:t.fk";
const TYPE = "column:p.n:type";

/** t が、p の主キーではないカラム n を参照する */
const design = (database: Database, n: Partial<Column> = {}, more: Partial<Table> = {}): Model => ({
  ...emptyModel("x", database),
  ...serialReference(n, more),
  layout: { p: { x: 0, y: 0 }, t: { x: 400, y: 0 } },
});
const alone = (m: Model): Model => ({ ...m, relations: [] });
const errors = (m: Model) =>
  checkDesign(m)
    .filter((i) => i.severity === "error")
    .map((i) => i.message);
const sorted = (ids: Iterable<string>) => [...ids].sort();
const planned = (mine: Model, theirs: Model, kind: "database" | "model" = "database"): Plan =>
  planAll(mine, otherOf(theirs, kind), NO_RENAMES);
/** 選んだものと、一緒に選ばれたもの。取り入れたあとに、エラーがないことを確かめる */
function together(p: Plan, ...ids: string[]): string[] {
  for (const id of ids) expect([...p.differences.keys()]).toContain(id);
  const chosen = choose(p, new Set(), ids);
  expect(errors(adopt(p, p.mine, chosen, (m) => m).model)).toEqual([]);
  return sorted(chosen);
}

describe.each(MYSQL)("%s", (database) => {
  const make = (n?: Partial<Column>, more?: Partial<Table>) => design(database, n, more);

  test("検査は、主キーではない serial を参照先に認める", () => {
    expect(errors(make())).toEqual([]);
    expect(errors(make({ type: "SERIAL" }, { primaryKey: undefined }))).toEqual([]);
    const domains = [{ name: "号", type: "serial" }];
    expect(errors({ ...make({ type: undefined, domain: "号" }), domains })).toEqual([]);
  });

  test("検査は、自動採番と、serial を含むカラムの組は、参照先に認めない", () => {
    const wrong = [expect.stringContaining("主キーでもユニークでもありません")];
    const index = { indexes: [{ name: "i", columns: [{ name: "n" }] }] };
    expect(errors(make(NUMBERED, index))).toEqual(wrong);
    const m = make();
    const relations = m.relations.map((r) => ({
      ...r,
      parent: { table: "p", columns: ["id", "n"] },
      child: { table: "t", columns: ["id", "p_n"] },
    }));
    expect(errors({ ...m, relations })).toEqual(wrong);
  });

  test("DB で自動採番とユニークになっていても、どの違いを取り入れてもエラーにならない", () => {
    const key = { primaryKey: { columns: ["other"] } };
    const other = { ...make(NUMBERED, { ...UNIQUE, ...key }) };
    const p = planned(make(), other);
    expect(together(p, PK)).not.toContain(F);
    expect(errors(adopt(p, p.mine, p.initial, (m) => m).model)).toEqual([]);
    expect(errors(adopt(p, p.mine, everything(p), (m) => m).model)).toEqual([]);
  });

  test("DB でユニークでなくなったカラムを参照するリレーションの削除は、キーの違いと一緒に選ぶ", () => {
    const index = { indexes: [{ name: "n", columns: [{ name: "n" }] }] };
    const p = planned(make(), alone(make(NUMBERED, index)));
    const lost = [...p.differences.keys()].filter((id) => /^(unique|index):p\.n/.test(id));
    expect(lost).toHaveLength(1);
    expect(together(p, ...lost)).toContain(F);
    expect(sorted(p.initial)).not.toContain(lost[0]);
  });

  test("主キーと自動採番の違いを一緒に選んでも、serial を参照するリレーションの削除は選ばない", () => {
    const mine = make({}, { primaryKey: { columns: ["n"] } });
    const theirs = alone(make(PLAIN, UNIQUE));
    const p = planned(mine, theirs);
    expect(together(p, PK, "column:p.n:identity")).not.toContain(F);
  });

  describe("別のモデルのファイルと比べるとき", () => {
    test("serial でなくす違いは、それを参照するリレーションの削除と一緒に選ぶ", () => {
      const p = planned(make(), alone(make(PLAIN)), "model");
      expect(together(p, TYPE)).toContain(F);
      expect(together(p, F)).toEqual([F]);
      expect(sorted(p.initial)).toEqual([]);
    });
    test("serial にする違いは、それを参照するリレーションに要る", () => {
      const p = planned(alone(make(PLAIN)), make(), "model");
      expect(together(p, F)).toContain(TYPE);
      expect(together(p, TYPE)).not.toContain(F);
    });
    test("serial でなくしても、代わりのユニーク制約があれば、それを一緒に選ぶ", () => {
      const p = planned(make(), make(PLAIN, UNIQUE), "model");
      expect(together(p, TYPE)).toContain("unique:p.n");
      expect(together(p, "unique:p.n")).toEqual(["unique:p.n"]);
    });
    test("主キーが別のカラムに変わっても、serial が残れば、リレーションは選ばない", () => {
      const p = planned(make({}, { primaryKey: { columns: ["n"] } }), alone(make()), "model");
      expect(together(p, PK)).toEqual([PK]);
    });
    test("型ドメインの型と、カラムの型ドメインの、どちらを変えても、参照先を失わない", () => {
      const domains = (...types: [string, string][]) => types.map(([name, type]) => ({ name, type }));
      const named = (domain: string) => make({ type: undefined, domain });
      const mine = { ...named("a"), domains: domains(["a", "serial"], ["b", "serial"]) };
      const both = (a: string, b: string, m: Model) => ({ ...m, domains: domains(["a", a], ["b", b]) });
      const gone = planned(mine, both("bigint unsigned", "serial", alone(named("a"))), "model");
      expect(together(gone, "domain:a:type")).toContain(F);
      // 相手では、別の型ドメインの serial になっている。元の型ドメインの型だけを変えると、参照先を失う
      const moved = planned(mine, both("bigint unsigned", "serial", named("b")), "model");
      expect(together(moved, "domain:a:type")).toContain(TYPE);
      expect(together(moved, TYPE)).toEqual([TYPE]);
      const came = planned(
        both("bigint unsigned", "bigint unsigned", alone(named("a"))),
        both("bigint unsigned", "serial", named("b")),
        "model",
      );
      const ids = together(came, F);
      expect(ids).toContain(TYPE);
      expect(ids).toContain("domain:b:type");
    });
    test("相手でもキーでなければ、途中で serial になるだけの型の違いは選ばず、キーの違いだけを選ぶ", () => {
      const domains = (type: string) => [{ name: "num", type }];
      const mine = {
        ...make({ type: undefined, domain: "num" }, UNIQUE),
        domains: domains("bigint unsigned"),
      };
      const p = planned(mine, { ...make(PLAIN), domains: domains("serial") }, "model");
      expect([...p.differences.keys()]).toEqual(expect.arrayContaining(["domain:num:type", TYPE]));
      expect(sorted(choose(p, new Set(), ["unique:p.n"]))).toEqual(["unique:p.n"]);
    });
  });

  describe("ほかの変更を選んで戻すとき", () => {
    const setType =
      (n: Partial<Column>) =>
      (m: Model): Model => ({
        ...m,
        tables: m.tables.map((t) =>
          t.name === "p"
            ? { ...t, columns: t.columns.map((c) => (c.name === "n" ? { name: "n", ...n } : c)) }
            : t,
        ),
      });
    const { relations } = make();
    test("ほかで serial になったカラムを戻すと、それを参照する自分のリレーションも一緒に戻る", () => {
      const s = new Screen(startLineage(alone(make(PLAIN))))
        .outside(setType({ type: "serial" }))
        .edit((m) => ({ ...m, relations }));
      s.revert((id) => id === TYPE);
      expect(s.present.relations).toEqual([]);
      expect(errors(s.present)).toEqual([]);
    });
    test("ほかで変わった型だけを戻すとき、まだキーでないカラムを参照する自分のリレーションは残る", () => {
      const id = { name: "id", type: "serial" };
      const base = alone(make({ type: "int" }));
      const tables = base.tables.map((t) => ({ ...t, columns: [id, ...t.columns.slice(1)] }));
      const s = new Screen(startLineage({ ...base, tables }))
        .outside(setType({ type: "bigint unsigned" }))
        .edit((m) => ({ ...m, relations }));
      expect(sorted(choose(s.plan(), new Set(), [TYPE]))).toEqual([TYPE]);
      s.revert((id) => id === TYPE);
      expect(s.present.relations).toEqual(relations);
    });
    test("ほかで serial でなくなり、消えたリレーションを戻すと、serial も一緒に戻る", () => {
      const s = new Screen(startLineage(make())).outside((m) => ({ ...setType(PLAIN)(m), relations: [] }));
      s.revert((id) => id === F);
      expect(s.present.relations).toHaveLength(1);
      expect(errors(s.present)).toEqual([]);
    });
  });

  test.each([1, 2])("どれを選んでも、参照先がキーでないリレーションを新しく作らない: %i", async (part) => {
    const broken = (m: Model) => errors(m).filter((e) => /主キーでもユニークでもありません/.test(e));
    let [chosen, more, unkeyed] = [0, 0, 0];
    await withSeeds(part * 1000, 400, (rand) => {
      const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
      const any = (): Model => {
        const column = pick<Partial<Column>>([
          {},
          PLAIN,
          { type: undefined, domain: "a" },
          { type: undefined, domain: "b", notNull: true },
        ]);
        const relation = design(database).relations[0] as Relation;
        return {
          ...design(database, column, {
            primaryKey: pick([undefined, { columns: ["n"] }, { columns: ["id"] }]),
            ...pick([{}, {}, UNIQUE]),
          }),
          domains: ["a", "b"].map((name) => ({ name, type: pick(["serial", "bigint unsigned"]) })),
          relations: pick([[], [relation], [relation, { ...relation, name: "g", onDelete: "cascade" }]]),
        };
      };
      const [mine, theirs] = [any(), any()];
      const p = planAll(mine, otherOf(theirs, pick(["database", "model"] as const)), NO_RENAMES);
      if (broken(mine).length > 0) {
        // 初めからキーでないものは、違いを取り入れてなくすのではないので、リレーションの違いを一緒に選ばない
        for (const d of p.differences.values())
          if (d.object !== "relation")
            expect([...choose(p, new Set(), [d.id])].filter((id) => id.startsWith("relation:"))).toEqual([]);
        unkeyed++;
        return;
      }
      const asked = [...p.differences.keys()].filter((id) => !p.blocked.has(id) && rand() < 0.4);
      const ids = choose(p, new Set(), asked);
      const allowed = new Set(broken(theirs));
      for (const x of [ids, p.initial, everything(p)])
        expect(broken(adopt(p, mine, x, (m) => m).model).filter((e) => !allowed.has(e))).toEqual([]);
      chosen += asked.length;
      if (ids.size > asked.length) more++;
    });
    expect(chosen).toBeGreaterThan(100);
    expect(more).toBeGreaterThan(20);
    expect(unkeyed).toBeGreaterThan(20);
  });
});

test("PostgreSQL の serial は、ユニークにならないので、参照先のキーに数えない", () => {
  const make = (key: string): Model => {
    const m = design("mysql", {}, { primaryKey: { columns: [key] } });
    const typed = (c: Column): Column => (c.type === "bigint unsigned" ? { ...c, type: "integer" } : c);
    return {
      ...m,
      database: "postgresql",
      tables: m.tables.map((t) => ({ ...t, columns: t.columns.map((c) => typed({ ...c, notNull: true })) })),
    };
  };
  expect(errors(make("id"))).toEqual([expect.stringContaining("主キーでもユニークでもありません")]);
  for (const kind of ["database", "model"] as const)
    expect(together(planned(make("n"), alone(make("id")), kind), PK)).toEqual([PK, F]);
});
