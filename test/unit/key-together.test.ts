// リレーションと、その参照先のキーを、選んで取り入れる操作と選んで戻す操作で、一緒に選ぶ決まり。
// 片方だけだと「参照先がキーでない」エラーになる組だけを、一緒に選ぶ。
import { describe, expect, test } from "vitest";
import { adopt } from "../../src/core/compare/adopt.ts";
import {
  choose,
  everything,
  type Plan,
  planAll,
  planOf,
  settle,
  unchoose,
} from "../../src/core/compare/choose.ts";
import { compareWith, contentOf, judge, NO_RENAMES, type Other } from "../../src/core/compare/evaluate.ts";
import { startLineage } from "../../src/core/compare/lineage.ts";
import { type Pairing, renamesFrom } from "../../src/core/compare/renames.ts";
import { type Database, emptyModel, type Model, type Relation, type Table } from "../../src/core/model.ts";
import { otherOf, withSeeds } from "../adopt-samples.ts";
import { checkDesign } from "../texts.ts";
import { patchTable, Screen, tableOf } from "../unchecked-screen.ts";

const DATABASES = ["postgresql", "mysql", "mariadb", "sqlite", "bigquery"] as const;
/** ユニーク制約を書ける DB */
const UNIQUE = ["postgresql", "mysql", "mariadb", "sqlite"] as const;
const TYPES = { postgresql: "integer", mysql: "int", mariadb: "int", sqlite: "INTEGER", bigquery: "INT64" };

type Keys = Pick<Table, "primaryKey" | "uniques" | "indexes">;
const pk = (...columns: string[]): Keys => ({ primaryKey: { columns } });
const uniques = (keys: Record<string, string[]>): Keys => ({
  uniques: Object.entries(keys).map(([name, columns]) => ({ name, columns })),
});
/** t が p を参照する。parent は、参照する p のカラム */
const fk = (name: string, parent: string[], more: Partial<Relation> = {}): Relation => ({
  name,
  parent: { table: "p", columns: parent },
  child: { table: "t", columns: parent.map((c) => `${name}_${c}`) },
  childCardinality: "0..n",
  ...more,
});
function design(database: Database, keys: Keys, relations: Relation[] = []): Model {
  const column = (name: string) => ({ name, type: TYPES[database], notNull: true });
  return {
    ...emptyModel("x", database),
    tables: [
      { name: "p", columns: ["a", "b", "c"].map(column), ...keys },
      { name: "t", columns: ["f", "g"].flatMap((r) => ["a", "b", "c"].map((c) => column(`${r}_${c}`))) },
    ],
    relations,
    layout: { p: { x: 0, y: 0 }, t: { x: 400, y: 0 } },
  };
}
const errors = (m: Model) => checkDesign(m).filter((i) => i.severity === "error");
const sorted = (ids: Iterable<string>) => [...ids].sort();

function plan(mine: Model, theirs: Model, reviewed: string[] = [], pairings: Pairing[] = []): Plan {
  const other: Other = { model: theirs, skipped: [], theirs: { kind: "database", database: mine.database } };
  const renames = renamesFrom(pairings, mine, theirs);
  const found = compareWith(mine, other, renames);
  const ids = new Set(reviewed);
  const report = judge({
    mine,
    file: "x",
    other,
    renames,
    found,
    recorded: ids,
    matched: ids,
    reviewedFile: "",
    ignore: [],
  });
  return planOf(mine, other, renames, found, report);
}
/** 選んだものと、一緒に選ばれたもの。両側にエラーがなければ、取り入れたあとにもないことを確かめる */
function together(mine: Model, theirs: Model, ...ids: string[]): string[] {
  expect([errors(mine), errors(theirs)]).toEqual([[], []]);
  const p = plan(mine, theirs);
  for (const id of ids) expect([...p.differences.keys()]).toContain(id);
  const chosen = choose(p, new Set(), ids);
  expect(errors(adopt(p, mine, chosen, (m) => m).model)).toEqual([]);
  return sorted(chosen);
}

const PK = "primaryKey:p";
const F = "relation:t.f";

describe.each(DATABASES)("主キーとリレーション: %s", (database) => {
  const make = (keys: Keys, relations: Relation[] = []) => design(database, keys, relations);
  const mine = make(pk("a"), [fk("f", ["a"])]);

  test("リレーションを選ぶと、参照先に要る主キーも一緒に選び、主キーを外すと、リレーションも外す", () => {
    const [here, there] = [make({}), make(pk("a"), [fk("f", ["a"])])];
    expect(together(here, there, F)).toEqual([PK, F]);
    expect(together(here, there, PK)).toEqual([PK]);
    const p = plan(here, there);
    expect(sorted(p.initial)).toEqual([PK, F]);
    expect(sorted(unchoose(p, p.initial, [PK]))).toEqual([]);
    expect(sorted(unchoose(p, p.initial, [F]))).toEqual([PK]);
  });

  test("主キーが消えるか、別のカラムに変わる違いを選ぶと、消えるリレーションも一緒に選ぶ", () => {
    for (const keys of [{}, pk("b"), pk("a", "b")]) {
      expect(together(mine, make(keys), PK)).toEqual([PK, F]);
      expect(together(mine, make(keys), F)).toEqual([F]);
      const p = plan(mine, make(keys));
      expect(sorted(unchoose(p, everything(p), [F]))).toEqual([]);
      expect(sorted(unchoose(p, everything(p), [PK]))).toEqual([F]);
    }
  });

  test("リレーションの削除は初めの選択に入らないので、参照先がなくなる主キーの違いも入れない", () => {
    const p = plan(mine, make(pk("b")));
    expect(sorted(p.initial)).toEqual([]);
    // 使うものがなければ、今までどおり初めから選ぶ
    expect(sorted(plan(make(pk("a")), make(pk("b"))).initial)).toEqual([PK]);
  });

  test("主キーと一緒に参照先のカラムが変わったリレーションは、どちらを選んでも、両方を選ぶ", () => {
    const there = make(pk("b"), [fk("f", ["b"])]);
    expect(together(mine, there, PK)).toEqual([PK, F]);
    expect(together(mine, there, F)).toEqual([PK, F]);
    expect(sorted(plan(mine, there).initial)).toEqual([PK, F]);
  });

  test("消えるリレーションと、別のカラムを参照するリレーションが、主キーを通してつながる", () => {
    const there = make(pk("b"), [fk("g", ["b"])]);
    expect(together(mine, there, "relation:t.g")).toEqual([PK, F, "relation:t.g"]);
    expect(sorted(plan(mine, there).initial)).toEqual([]);
  });

  test("主キーがそのままか、並びだけが変わるなら、別々に選べる", () => {
    const cascade = make(pk("a"), []);
    expect(together(mine, cascade, F)).toEqual([F]);
    if (database === "mysql" || database === "mariadb") return;
    const [here, there] = [make(pk("a", "b"), [fk("f", ["a", "b"])]), make(pk("b", "a"))];
    expect(together(here, there, PK)).toEqual([PK]);
  });

  test("確認済みのリレーションの削除が要る主キーの違いは、理由を付けて選べなくする", () => {
    const p = plan(mine, make(pk("b")), [F]);
    expect(p.blocked.get(PK)).toMatchObject({ reason: "reviewed", because: { id: F } });
    const added = plan(make({}), make(pk("a"), [fk("f", ["a"])]), [PK]);
    expect(added.blocked.get(F)).toMatchObject({ reason: "reviewed", because: { id: PK } });
    expect(everything(added).size).toBe(0);
  });

  test("足りない選択は、取り入れる部品でも断る", () => {
    const p = plan(mine, make(pk("b")));
    expect(() => adopt(p, mine, new Set([PK]), (m) => m)).toThrow();
  });

  test("主キーのカラムを消すと、主キーと、それを参照するリレーションまで一緒に選ぶ", () => {
    const here = make(pk("a", "b"), [fk("f", ["a", "b"])]);
    const there = make(pk("a"));
    const less = patchTable("p", (t) => ({ columns: t.columns.toSpliced(1, 1) }))(there);
    expect(together(here, less, "column:p.b")).toEqual(["column:p.b", PK, F]);
  });

  test("改名したテーブルとカラムでも、同じ組を一緒に選ぶ", () => {
    const base = make(pk("c"), [fk("f", ["c"])]);
    const there: Model = {
      ...base,
      tables: base.tables.map((t) =>
        t.name === "p"
          ? {
              ...t,
              name: "q",
              columns: t.columns.map((c) => (c.name === "c" ? { ...c, name: "d" } : c)),
              primaryKey: { columns: ["d"] },
            }
          : t,
      ),
      relations: [{ ...fk("f", ["c"]), parent: { table: "q", columns: ["d"] } }],
      layout: {},
    };
    const pairs: Pairing[] = [
      { object: "table", mine: "p", theirs: "q" },
      { object: "column", table: "p", mine: "c", theirs: "d" },
    ];
    const p = plan(make(pk("a")), there, [], pairs);
    expect(sorted(choose(p, new Set(), [F]))).toEqual([PK, F]);
  });

  test("相手でも参照先がキーでないなら、今までどおり、相手と同じにできる", () => {
    const there = make({}, [fk("f", ["a"])]);
    const p = plan(mine, there);
    expect(p.blocked.size).toBe(0);
    expect(sorted(choose(p, new Set(), [PK]))).toEqual([PK]);
    expect(adopt(p, mine, everything(p), (m) => m).model.tables).toEqual(there.tables);
  });
});

describe.each(UNIQUE)("ユニーク制約とインデックス: %s", (database) => {
  const make = (keys: Keys, relations: Relation[] = []) => design(database, keys, relations);
  const U = "unique:p.u";

  test("リレーションが参照するユニーク制約も、一緒に選ぶ", () => {
    const there = make({ ...pk("a"), ...uniques({ u: ["b"] }) }, [fk("f", ["b"])]);
    expect(together(make(pk("a")), there, F)).toEqual([F, U]);
    expect(together(there, make(pk("a")), U)).toEqual([F, U]);
    expect(together(there, make({ ...pk("a"), ...uniques({ u: ["c"] }) }), U)).toEqual([F, U]);
  });

  test("ユニークなインデックスも、参照先のキーとして一緒に選ぶ。ユニークでないものは別々に選べる", () => {
    const index = (unique: boolean): Keys => ({
      ...pk("a"),
      indexes: [{ name: "i", ...(unique ? { unique } : {}), columns: [{ name: "b" }] }],
    });
    const there = make(index(true), [fk("f", ["b"])]);
    const id = database === "mysql" || database === "mariadb" ? "unique:p.i" : "index:p.i";
    expect(together(make(pk("a")), there, F)).toEqual(sorted([F, id]));
    // 同じ名前のまま、ユニークでなくなる
    const [changed] = [...plan(there, make(index(false))).differences.keys()].filter((x) =>
      x.includes("p.i"),
    );
    expect(together(there, make(index(false)), changed as string)).toEqual(sorted([F, changed as string]));
    const plain = make(index(false), [fk("f", ["a"])]);
    expect(together(make(pk("a")), plain, F)).toEqual([F]);
  });

  test("同じカラムのキーがほかに残るなら、片方ずつは別々に選べ、両方を選ぶと、リレーションも選ぶ", () => {
    const here = make({ ...pk("a"), ...uniques({ u: ["a"] }) }, [fk("f", ["a"])]);
    const there = make(pk("b"));
    expect(together(here, there, U)).toEqual([U]);
    expect(together(here, there, PK)).toEqual([PK]);
    expect(together(here, there, U, PK)).toEqual([PK, F, U]);
    const p = plan(here, there);
    const step = choose(p, choose(p, new Set(), [U]), [PK]);
    expect(sorted(step)).toEqual([PK, F, U]);
    expect(sorted(unchoose(p, step, [U]))).toEqual([PK, F]);
    expect(sorted(unchoose(p, step, [F]))).toEqual([]);
    expect(sorted(p.initial)).toEqual([PK]);
  });

  test("リレーションの削除を選べないなら、キーを 1 つは残す。ほかのキーは選べる", () => {
    const here = make({ ...pk("a"), ...uniques({ u: ["a"] }) }, [fk("f", ["a"])]);
    const p = plan(here, make(pk("b")), [F]);
    expect(p.blocked.get(PK)).toMatchObject({ reason: "reviewed", because: { id: F } });
    expect(sorted(everything(p))).toEqual([U]);
  });

  test("残るリレーションの参照先が別のキーに替わるなら、新しいキーを一緒に選び、リレーションは変えない", () => {
    const here = make(pk("a"), [fk("f", ["a"])]);
    const there = make({ ...pk("b"), ...uniques({ u: ["a"] }) }, [fk("f", ["a"])]);
    expect(together(here, there, PK)).toEqual([PK, U]);
    expect(together(here, there, U)).toEqual([U]);
    const p = plan(here, there);
    expect(sorted(p.initial)).toEqual([PK, U]);
    expect(sorted(unchoose(p, p.initial, [U]))).toEqual([]);
    // 消えるリレーションでも、代わりのキーがあれば、消すものを増やさない
    const gone = make({ ...pk("b"), ...uniques({ u: ["a"] }) });
    expect(together(here, gone, PK)).toEqual([PK, U]);
    expect(together(here, gone, PK, F)).toContain(F);
  });

  test("増えるリレーションの参照先に、今のキーが使えるなら、キーの違いは選ばない。そのキーもなくすなら選ぶ", () => {
    const there = make({ ...pk("b"), ...uniques({ u: ["a"] }) }, [fk("f", ["a"])]);
    expect(together(make(pk("a")), there, F)).toEqual([F]);
    expect(together(make(pk("a")), there, PK)).toEqual([PK]);
    expect(together(make(pk("a")), there, PK, F)).toEqual([PK, F, U]);
  });

  test("使えるキーが相手に 2 つあれば、1 つだけを一緒に選び、もう 1 つを選んであれば、足さない", () => {
    const there = make({ ...pk("a"), ...uniques({ u: ["a"] }) }, [fk("f", ["a"])]);
    const p = plan(make({}), there);
    expect(sorted(choose(p, new Set(), [F]))).toEqual([PK, F]);
    expect(sorted(choose(p, new Set([U]), [F]))).toEqual([F, U]);
    const all = everything(p);
    expect(sorted(unchoose(p, all, [PK]))).toEqual([F, U]);
    expect(sorted(unchoose(p, unchoose(p, all, [PK]), [U]))).toEqual([]);
    expect(sorted(everything(plan(make({}), there, [PK])))).toEqual([F, U]);
  });

  test("動作だけの違いは、参照先のキーと別々に選べる", () => {
    const here = make({ ...pk("a"), ...uniques({ u: ["b"] }) }, [fk("f", ["b"])]);
    const there = make({ ...pk("a"), ...uniques({ u: ["b"], v: ["c"] }) }, [
      fk("f", ["b"], { onDelete: "cascade" }),
    ]);
    expect(together(here, there, F)).toEqual([F]);
    expect(together(here, there, "unique:p.v")).toEqual(["unique:p.v"]);
  });

  test("リレーションの削除を外したままにすると、読み直しても、キーの違いを選ばない", () => {
    const here = make({ ...pk("c"), ...uniques({ u: ["a"] }) }, [fk("f", ["a"])]);
    const p = plan(here, make(pk("c")));
    const choice = (id: string, on: boolean) => [
      id,
      { on, content: contentOf(p.differences.get(id) as never) },
    ];
    const { chosen } = settle(p, new Map([choice(U, true), choice(F, false)] as never));
    expect(sorted(chosen)).toEqual([]);
  });
});

describe("DB ごとの、参照先になれるキー", () => {
  test("BigQuery では、同じカラムのユニーク制約が残っても、主キーが要る", () => {
    const make = (keys: Keys, relations: Relation[] = []) => design("bigquery", keys, relations);
    const both = make({ ...pk("a"), ...uniques({ u: ["a"] }) }, [fk("f", ["a"])]);
    expect(together(both, make(pk("b")), PK)).toEqual([PK, F]);
    expect(sorted(plan(both, make(pk("b"))).initial)).toEqual([]);
    expect(together(make(uniques({ u: ["a"] })), make(pk("a"), [fk("f", ["a"])]), F)).toEqual([PK, F]);
    // ユニーク制約だけの違いは、リレーションと関わらない
    expect(together(both, make(pk("a")), "unique:p.u")).toEqual(["unique:p.u"]);
  });

  test.each(["mysql", "mariadb"] as const)(
    "モデルに書いていない、serial に付くユニーク制約も、残るキーに数える: %s",
    (database) => {
      const typed = (m: Model, more: Partial<Model["tables"][number]["columns"][number]>): Model =>
        patchTable("p", (t) => ({ columns: t.columns.map((c, i) => (i === 0 ? { ...c, ...more } : c)) }))(m);
      const mine = typed(design(database, pk("a"), [fk("f", ["a"])]), { type: "serial" });
      const child = (m: Model): Model => ({
        ...m,
        tables: m.tables.map((t) => ({
          ...t,
          columns: t.columns.map((c) => (c.name === "f_a" ? { ...c, type: "bigint unsigned" } : c)),
        })),
      });
      const theirs = typed(design(database, { ...pk("b"), ...uniques({ a: ["a"] }) }), {
        type: "bigint unsigned",
        identity: "byDefault",
      });
      expect(together(child(mine), child(theirs), PK)).toEqual([PK]);
      // 相手で、同じ名前の、ユニークでないインデックスに変わっていれば、そのキーもなくす違いを選んだときだけ、一緒に選ぶ
      const plain = patchTable("p", () => ({
        uniques: undefined,
        indexes: [{ name: "k", columns: [{ name: "a" }] }],
      }))(theirs);
      expect(together(child(mine), child(plain), PK)).toEqual([PK]);
    },
  );
});

describe.each(UNIQUE)("ほかの変更を選んで戻すとき: %s", (database) => {
  const base = startLineage(design(database, pk("a"), []));
  const keys = (change: Keys) => patchTable("p", () => change);
  const relate = (r: Relation) => (m: Model) => ({ ...m, relations: [...m.relations, r] });
  const isKey = (id: string) => id === PK || id.startsWith("unique:");
  const same = (m: Model) => ({ tables: m.tables, relations: m.relations });

  test("ほかで主キーと一緒に増えたリレーションは、主キーを戻すと、一緒に戻る", () => {
    const s = new Screen(base).outside((m) => relate(fk("f", ["b"]))(keys(pk("b"))(m)));
    s.edit(patchTable("p", () => ({ comment: "人の編集" }))).revert(isKey);
    expect(s.present.relations).toEqual([]);
    expect(tableOf(s.present, "p")).toMatchObject({ ...pk("a"), comment: "人の編集" });
    expect(errors(s.present)).toEqual([]);
  });

  test("ほかで消えたリレーションを戻すと、参照先のキーも戻り、関係のない自分の編集は残る", () => {
    const start = startLineage(design(database, { ...pk("a"), ...uniques({ u: ["b"] }) }, [fk("f", ["b"])]));
    const s = new Screen(start)
      .outside((m) => ({
        ...keys(pk("a"))(patchTable("p", () => ({ uniques: undefined }))(m)),
        relations: [],
      }))
      .edit(keys({ ...pk("a"), ...uniques({ mine: ["c"] }) }))
      .edit(relate(fk("g", ["c"])));
    const chosen = sorted(choose(s.plan(), new Set(), [F]));
    expect(chosen).toEqual([F, "unique:p.u"]);
    s.revert((id) => id === F);
    expect(s.present.relations.map((r) => r.name).sort()).toEqual(["f", "g"]);
    expect(
      tableOf(s.present, "p")
        .uniques?.map((u) => u.name)
        .sort(),
    ).toEqual(["mine", "u"]);
    expect(errors(s.present)).toEqual([]);
  });

  test("ほかで増えたキーを戻すとき、そのキーを使う自分のリレーションだけを、一緒に戻す", () => {
    const s = new Screen(base)
      .outside(keys({ ...pk("a"), ...uniques({ u: ["b"] }) }))
      .edit(relate(fk("f", ["b"])))
      .edit(relate(fk("g", ["a"])));
    expect(sorted(choose(s.plan(), new Set(), ["unique:p.u"]))).toEqual([F, "unique:p.u"]);
    s.revert((id) => id === "unique:p.u");
    expect(s.present.relations.map((r) => r.name)).toEqual(["g"]);
    expect(errors(s.present)).toEqual([]);
  });

  test("自分のリレーションが使う別のキーが残るなら、ほかで増えたキーだけを戻す", () => {
    const s = new Screen(base)
      .outside(keys({ ...pk("a"), ...uniques({ u: ["b"] }) }))
      .edit(patchTable("p", (t) => ({ uniques: [...(t.uniques ?? []), { name: "v", columns: ["b"] }] })))
      .edit(relate(fk("f", ["b"])));
    expect(sorted(choose(s.plan(), new Set(), ["unique:p.u"]))).toEqual(["unique:p.u"]);
  });

  test("動作はほかで、参照先は自分で変えたリレーションも、参照先のキーを戻すと、確認したときの内容に戻る", () => {
    const start = startLineage(design(database, pk("a"), [fk("f", ["a"])]));
    const s = new Screen(start)
      .outside(keys({ ...pk("a"), ...uniques({ u: ["b"] }) }))
      .outside((m) => ({ ...m, relations: m.relations.map((r) => ({ ...r, onDelete: "cascade" as const })) }))
      .edit((m) => ({ ...m, relations: [fk("f", ["b"], { onDelete: "cascade" })] }));
    // 動作だけを戻すなら、参照先の自分の編集は残る
    const actions = new Screen(s.present);
    actions.unchecked = s.unchecked;
    actions.revert((id) => id === F);
    expect(actions.present.relations).toEqual([fk("f", ["b"])]);
    s.revert((id) => id === "unique:p.u");
    expect(same(s.present)).toEqual(same(start));
  });

  test("動作だけを戻すとき、自分で変えた参照先がまだキーでなくても、自分の編集は残る", () => {
    const start = startLineage(design(database, pk("a"), [fk("f", ["a"])]));
    const s = new Screen(start)
      .outside((m) => ({ ...m, relations: [fk("f", ["a"], { onDelete: "cascade" })] }))
      .edit((m) => ({ ...m, relations: [fk("f", ["b"], { onDelete: "cascade" })] }))
      .revert((id) => id === F);
    expect(s.present.relations).toEqual([fk("f", ["b"])]);
  });

  test("確認したときの参照先のキーもほかで消えていれば、それも一緒に戻す", () => {
    const start = startLineage(design(database, { ...pk("c"), ...uniques({ k: ["a"] }) }, [fk("f", ["a"])]));
    const s = new Screen(start)
      .outside(keys({ ...pk("c"), ...uniques({ k: ["a"], u: ["b"] }) }))
      .outside((m) => ({ ...m, relations: m.relations.map((r) => ({ ...r, onDelete: "cascade" as const })) }))
      .edit((m) => ({ ...m, relations: [fk("f", ["b"], { onDelete: "cascade" })] }))
      .outside(keys({ ...pk("c"), ...uniques({ u: ["b"] }) }))
      .revert((id) => id === "unique:p.u");
    expect(same(s.present)).toEqual(same(start));
  });
});

/** t から p への、でたらめなキーとリレーション */
function anyDesign(rand: () => number, database: Database): Model {
  const sets = [["a"], ["b"], ["a", "b"], ["b", "a"], ["b", "c"]];
  const set = () => sets[Math.floor(rand() * sets.length)] as string[];
  const some = <T>(items: T[], rate: number) => items.filter(() => rand() < rate);
  const keys: Keys = {
    ...(rand() < 0.8 ? pk(...set()) : {}),
    uniques: some(["u", "v"], 0.4).map((name) => ({ name, columns: set() })),
    indexes:
      database === "bigquery"
        ? []
        : some(["i"], 0.4).map((name) => ({
            name,
            ...(rand() < 0.7 ? { unique: true } : {}),
            columns: set().map((c) => ({ name: c })),
          })),
  };
  const cascade = (): Partial<Relation> => (rand() < 0.3 ? { onDelete: "cascade" } : {});
  return design(
    database,
    keys,
    some(["f", "g"], 0.6).map((name) => fk(name, set(), cascade())),
  );
}
const TIMES = Number(process.env.ADOPT_TIMES ?? 40) * 10;
const FROM = Number(process.env.ADOPT_SEED ?? 1);
/** 混んだ環境でも時間切れにならないよう、種を 2 つに分ける */
const PARTS = DATABASES.flatMap((database) => [0, 1].map((part) => [database, part + 1, part] as const));

/** 参照先がキーでないという、設計の検査のエラーがあるリレーション */
const broken = (m: Model): string[] =>
  errors(m)
    .filter((i) => /主キーでもユニークでもありません|主キーではありません/.test(i.message))
    .map((i) => i.relation as string);
function validDesign(rand: () => number, database: Database): Model {
  for (;;) {
    const m = anyDesign(rand, database);
    if (broken(m).length === 0) return m;
  }
}
/** 一緒に選ばれたもののうち、それだけを外しても問題が起きないもの */
function needless(p: Plan, asked: readonly string[], ids: ReadonlySet<string>): string[] {
  const loose: Plan = { ...p, rules: [] };
  return [...ids].filter((id) => {
    if (asked.includes(id)) return false;
    const fewer = new Set([...ids].filter((x) => x !== id));
    if ([...fewer].some((x) => p.needs.get(x)?.includes(id))) return false;
    return broken(adopt(loose, p.mine, fewer, (m) => m).model).length === 0;
  });
}

test.each(PARTS)(
  "どれを選んでも、参照先がキーでないリレーションを新しく作らない: %s %i",
  async (database, _, part) => {
    let [chosen, together, alone] = [0, 0, 0];
    await withSeeds(FROM + (part * TIMES) / 2, TIMES / 2, (rand) => {
      const mine = validDesign(rand, database);
      const theirs = rand() < 0.8 ? validDesign(rand, database) : anyDesign(rand, database);
      const p = planAll(mine, otherOf(theirs, rand() < 0.5 ? "database" : "model"), NO_RENAMES);
      expect(p.blocked.size).toBe(0);
      const allowed = new Set(broken(theirs));
      const wrong = (ids: ReadonlySet<string>) =>
        broken(adopt(p, mine, ids, (m) => m).model).filter((r) => !allowed.has(r));
      const asked = [...p.differences.keys()].filter(() => rand() < 0.4);
      const ids = choose(p, new Set(), asked);
      const fewer = unchoose(
        p,
        ids,
        [...ids].filter(() => rand() < 0.3),
      );
      for (const x of [ids, fewer, p.initial, everything(p)]) expect(wrong(x)).toEqual([]);
      expect(everything(p).size).toBe(p.differences.size);
      // MySQL と MariaDB では、キーの並びのために選ぶものもある
      if (allowed.size === 0 && !["mysql", "mariadb"].includes(database))
        expect(needless(p, asked, ids)).toEqual([]);
      if (allowed.size === 0 && asked.length === 1) {
        if (ids.size > 1) together++;
        else alone++;
      }
      chosen += asked.length;
    });
    expect(chosen).toBeGreaterThan(TIMES / 4);
    expect(together).toBeGreaterThan(0);
    expect(alone).toBeGreaterThan(0);
  },
);

test.each(PARTS)(
  "ほかの変更をどれだけ戻しても、参照先のキーがなくならず、余分に戻さない: %s %i",
  async (database, _, part) => {
    let [reverted, more] = [0, 0];
    await withSeeds(FROM + (part * TIMES) / 4, TIMES / 4, (rand) => {
      /** 一部だけを、別の設計のものに変える */
      const change = (m: Model): Model => {
        for (;;) {
          const other = anyDesign(rand, database);
          const [mine, theirs] = [tableOf(m, "p"), tableOf(other, "p")];
          const next = patchTable("p", () => ({
            primaryKey: rand() < 0.4 ? theirs.primaryKey : mine.primaryKey,
            uniques: rand() < 0.4 ? theirs.uniques : mine.uniques,
            indexes: rand() < 0.4 ? theirs.indexes : mine.indexes,
          }))({ ...m, relations: rand() < 0.5 ? other.relations : m.relations });
          if (broken(next).length === 0) return next;
        }
      };
      const s = new Screen(startLineage(validDesign(rand, database)))
        .outside(change)
        .edit(change)
        .outside(change);
      if (!s.remaining) return;
      const p = s.plan();
      const asked = [...p.differences.keys()].filter((id) => !p.blocked.has(id) && rand() < 0.3);
      const ids = choose(p, new Set(), asked);
      if (ids.size === 0) return;
      expect(broken(adopt(p, s.present, ids, (m) => m).model)).toEqual([]);
      if (!["mysql", "mariadb"].includes(database)) expect(needless(p, asked, ids)).toEqual([]);
      reverted++;
      if (ids.size > asked.length) more++;
    });
    expect(reverted).toBeGreaterThan(TIMES / 20);
    expect(more).toBeGreaterThan(0);
  },
);
