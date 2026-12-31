// 選んで取り入れる操作の、場面ごとの決まり。
import { describe, expect, test } from "vitest";
import { adopt as adoptWith, type Effect } from "../../src/core/compare/adopt.ts";
import {
  canAdopt,
  choose,
  everything,
  type Plan,
  planAll,
  planOf,
  settle,
  unchoose,
} from "../../src/core/compare/choose.ts";
import {
  compareWith,
  contentOf,
  type Ignored,
  judge,
  NO_RENAMES,
  type Other,
} from "../../src/core/compare/evaluate.ts";
import { follow, renamesBetween, startLineage } from "../../src/core/compare/lineage.ts";
import { type Pairing, renamesFrom } from "../../src/core/compare/renames.ts";
import type { Skipped } from "../../src/core/dialects/dialect.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { placeAdded } from "../../src/core/layout.ts";
import {
  type Column,
  type Database,
  emptyModel,
  type Index,
  type Model,
  type Relation,
  type Table,
  type View,
} from "../../src/core/model.ts";
import { otherOf } from "../adopt-samples.ts";
import { checkDesign } from "../texts.ts";

/** 画面と同じように、足したものを図に置く */
const adopt = (plan: Plan, mine: Model, chosen: ReadonlySet<string>) =>
  adoptWith(plan, mine, chosen, placeAdded);

const column = (name: string, more: Partial<Column> = {}): Column => ({ name, type: "integer", ...more });
const table = (name: string, columns: (string | Column)[], more: Partial<Table> = {}): Table => ({
  name,
  columns: columns.map((c) => (typeof c === "string" ? column(c) : c)),
  ...more,
});
const relation = (
  name: string,
  child: [string, string],
  parent: [string, string],
  more: Partial<Relation> = {},
): Relation => ({
  name,
  child: { table: child[0], columns: [child[1]] },
  parent: { table: parent[0], columns: [parent[1]] },
  childCardinality: "0..n",
  ...more,
});
const view = (name: string, sql: string, columns: string[], more: Partial<View> = {}): View => ({
  name,
  sql: sql.split("\n"),
  columns: columns.map((c) => ({ name: c })),
  ...more,
});
function model(parts: Partial<Model>, database: Database = "postgresql"): Model {
  const m = { ...emptyModel("x", database), ...parts };
  const names = [...m.tables, ...m.views].map((t) => t.name);
  return { ...m, layout: Object.fromEntries(names.map((n, i) => [n, { x: i * 400, y: 0 }])), ...parts };
}

interface Options {
  kind?: "database" | "file" | "model";
  skipped?: Skipped[];
  partial?: true;
  pairings?: Pairing[];
  reviewed?: string[];
  ignore?: Ignored[];
}
function plan(mine: Model, theirs: Model, o: Options = {}): Plan {
  const other: Other = {
    model: theirs,
    skipped: o.skipped ?? [],
    ...(o.partial ? { partial: true } : {}),
    theirs: { kind: o.kind ?? "database", database: mine.database },
  };
  const renames = renamesFrom(o.pairings ?? [], mine, theirs);
  const found = compareWith(mine, other, renames);
  const reviewed = new Set(o.reviewed);
  const report = judge({
    mine,
    file: "x",
    other,
    renames,
    found,
    recorded: reviewed,
    matched: reviewed,
    reviewedFile: "",
    ignore: o.ignore ?? [],
  });
  return planOf(mine, other, renames, found, report);
}
const pick = (p: Plan, ...ids: string[]) => {
  for (const id of ids) expect([...p.differences.keys()]).toContain(id);
  return choose(p, new Set(), ids);
};
const sorted = (ids: Iterable<string>) => [...ids].sort();
const told = (effects: readonly Effect[], kind: Effect["kind"]) =>
  effects
    .filter((e) => e.kind === kind)
    .map((e) => (e.detail === undefined ? e.name : `${e.name}: ${e.detail}`));

describe("初めの選択", () => {
  test("相手だけにあるものと値の違いだけを選び、手元だけのもの、消える説明、要確認は選ばない", () => {
    const mine = model({
      tables: [
        table("a", [
          "id",
          column("only_mine"),
          column("status", { type: "text", default: "'new'" }),
          column("labelled", { logicalName: "ラベル" }),
          column("both", { logicalName: "前" }),
          column("part", { logicalName: "名前", comment: "手元で書いたコメント" }),
          column("no_default", { default: "1" }),
          column("unsure", { type: "text", default: "trim('  a ')" }),
        ]),
        table("coupons", ["id"]),
      ],
    });
    const theirs = model({
      tables: [
        table("a", [
          "id",
          column("status", { type: "text", default: "'pending'" }),
          column("labelled"),
          column("both", { logicalName: "後" }),
          column("part", { logicalName: "別の名前" }),
          column("no_default"),
          column("unsure", { type: "text", default: "btrim('  a '::text)" }),
          column("added", { type: "text" }),
        ]),
        table("new_table", ["x"]),
      ],
    });
    const p = plan(mine, theirs, { pairings: [] });
    expect(sorted(p.initial)).toEqual([
      "column:a.added",
      "column:a.both:description",
      "column:a.status:default",
      "table:new_table",
    ]);
    expect(p.differences.get("column:a.unsure:default")?.certainty).toBe("review");
  });

  test("要るものが初めの選択に入らないなら、それも入れない", () => {
    // テーブルを消さないと、同じ名前のビューは足せない
    const mine = model({ tables: [table("a", ["id"]), table("x", ["id"])] });
    const theirs = model({ tables: [table("a", ["id"])], views: [view("x", "SELECT id FROM a", ["id"])] });
    const p = plan(mine, theirs);
    expect(sorted(p.initial)).toEqual([]);
    expect(sorted(pick(p, "view:x"))).toEqual(["table:x", "view:x"]);
  });

  test("DB のビューは、SELECT 文と、それに合わせたカラムの一覧を初めには選ばない。ファイルのモデルなら選ぶ", () => {
    const mine = model({ views: [view("v", "SELECT 1 AS a", ["a"])] }, "sqlite");
    const theirs = model({ views: [view("v", "SELECT 1 AS a, 2 AS b", ["a", "b"])] }, "sqlite");
    expect(sorted(plan(mine, theirs).initial)).toEqual([]);
    expect(sorted(plan(mine, theirs, { kind: "model" }).initial)).toEqual(["view:v:columns", "view:v:sql"]);
  });
});

describe("一緒に選ぶもの", () => {
  const mine = model({ tables: [table("a", ["id"])] });
  const theirs = model({
    tables: [
      table("a", ["id", "b_id", "c"], { indexes: [{ name: "i", columns: [{ name: "c" }] }] }),
      table("b", ["id"], { primaryKey: { columns: ["id"] } }),
    ],
    relations: [relation("fk", ["a", "b_id"], ["b", "id"])],
  });
  test("リレーションは、カラムと参照先のテーブルを、インデックスはカラムを一緒に選ぶ", () => {
    const p = plan(mine, theirs);
    expect(sorted(pick(p, "relation:a.fk"))).toEqual(["column:a.b_id", "relation:a.fk", "table:b"]);
    expect(sorted(pick(p, "index:a.i"))).toEqual(["column:a.c", "index:a.i"]);
  });
  test("外すと、それが要るものも外す", () => {
    const p = plan(mine, theirs);
    expect(sorted(unchoose(p, everything(p), ["table:b"]))).toEqual([
      "column:a.b_id",
      "column:a.c",
      "index:a.i",
    ]);
  });
  test("カラムを消すと、それを使うキー、インデックス、リレーションも一緒に選び、消えるものを知らせる", () => {
    const full = model({
      tables: [
        table("a", ["id", "b_id"], {
          primaryKey: { columns: ["id", "b_id"] },
          uniques: [{ name: "u", columns: ["b_id"] }],
          indexes: [{ name: "i", columns: [{ name: "b_id" }] }],
        }),
        table("b", ["id"], { primaryKey: { columns: ["id"] } }),
      ],
      relations: [relation("fk", ["a", "b_id"], ["b", "id"])],
    });
    const less = model({
      tables: [
        table("a", ["id"], { primaryKey: { columns: ["id"] } }),
        table("b", ["id"], { primaryKey: { columns: ["id"] } }),
      ],
    });
    const p = plan(full, less);
    const chosen = pick(p, "column:a.b_id");
    expect(sorted(chosen)).toEqual([
      "column:a.b_id",
      "index:a.i",
      "primaryKey:a",
      "relation:a.fk",
      "unique:a.u",
    ]);
    const { model: next, effects } = adopt(p, full, chosen);
    expect(sorted(told(effects, "removed"))).toEqual(["a.b_id", "a.fk", "a.i", "a.u"]);
    expect(next.tables[0]).toEqual({ ...less.tables[0], uniques: undefined, indexes: undefined });
    expect(next.relations).toEqual([]);
  });
  test("テーブルを消すと、参照しているリレーションも一緒に選ぶ", () => {
    const p = plan(theirs, mine);
    expect(sorted(pick(p, "table:b"))).toEqual(["relation:a.fk", "table:b"]);
  });
  test("手元で使っている名前を使うものは、その名前が空くものと一緒に選ぶ", () => {
    const index = (name: string) => ({ indexes: [{ name: "i", columns: [{ name }] }] });
    const [a, b] = [
      model({ tables: [table("a", ["x"], index("x")), table("b", ["y"])] }),
      model({ tables: [table("a", ["x"]), table("b", ["y"], index("y"))] }),
    ];
    const p = plan(a, b);
    expect(sorted(pick(p, "index:b.i"))).toEqual(["index:a.i", "index:b.i"]);
  });
  test("主キーは、カラムの必須も一緒に変える", () => {
    const [a, b] = [
      model({ tables: [table("a", ["id"])] }),
      model({ tables: [table("a", ["id"], { primaryKey: { columns: ["id"] } })] }),
    ];
    const p = plan(a, b);
    expect(sorted(pick(p, "primaryKey:a"))).toEqual(["column:a.id:notNull", "primaryKey:a"]);
    // 逆向き。主キーだけをなくしても、必須のままにする
    const back = plan(b, a);
    expect(adopt(back, b, pick(back, "primaryKey:a")).model.tables[0]?.columns[0]?.notNull).toBe(true);
    expect(sorted(pick(back, "column:a.id:notNull"))).toEqual(["column:a.id:notNull", "primaryKey:a"]);
  });
});

test.each(["postgresql", "mysql", "mariadb", "sqlite", "bigquery"] as const)(
  "相手の主キーのカラムだけを取り入れても、必須のまま足す。主キーを選ばなくても、新しい違いは出ない: %s",
  (database) => {
    const type = database === "bigquery" ? "INT64" : "integer";
    const keyed = (name: string) =>
      model(
        { tables: [table("t", [column(name, { type })], { primaryKey: { columns: [name] } })] },
        database,
      );
    const [mine, theirs] = [keyed("old_id"), keyed("new_id")];
    for (const kind of ["database", "model"] as const) {
      const other = otherOf(theirs, kind);
      const p = planAll(mine, other, NO_RENAMES);
      const chosen = pick(p, "column:t.new_id");
      expect([...chosen]).toEqual(["column:t.new_id"]);
      const after = adopt(p, mine, chosen).model;
      const left = compareWith(after, other, NO_RENAMES).differences.map((d) => d.id);
      expect(sorted(left)).toEqual(["column:t.old_id", "primaryKey:t"]);
      // 主キーも一緒に選べば、書かなくても必須になるので、相手の書き方のまま
      expect(adopt(p, mine, everything(p)).model.tables[0]?.columns).toEqual(theirs.tables[0]?.columns);
    }
  },
);

describe("取り入れられないもの", () => {
  const mine = model({
    tables: [
      table("a", ["id", "x"], { indexes: [{ name: "i", columns: [{ name: "x" }] }] }),
      table("b", ["id"]),
    ],
  });
  const refuses = (p: Plan, id: string, why: RegExp) => {
    expect(p.blocked.has(id)).toBe(true);
    expect(choose(p, new Set(), [id]).has(id)).toBe(false);
    expect(() => adopt(p, p.mine, new Set([id]))).toThrow(why);
  };

  test("権限が足りずに見えていないかもしれないものは、選べず、適用する部品でも断る", () => {
    const p = plan(mine, model({ tables: [table("a", ["id"])] }), { partial: true });
    for (const id of ["table:b", "column:a.x", "index:a.i"]) {
      expect(p.blocked.get(id)?.reason).toBe("hidden");
      refuses(p, id, /取り入れられない違い/);
    }
    expect(everything(p).size).toBe(0);
  });

  test("相手から読めないものは選べない。それを使うカラムも消せない", () => {
    const skipped: Skipped[] = [{ code: "index", name: "i", detail: "式を使っています" }];
    const p = plan(mine, model({ tables: [table("a", ["id"]), table("b", ["id"])] }), { skipped });
    expect(p.blocked.get("index:a.i")?.reason).toBe("unreadable");
    expect(p.blocked.get("column:a.x")).toMatchObject({ reason: "unreadable", because: { id: "index:a.i" } });
    refuses(p, "column:a.x", /取り入れられない違い/);
  });

  test("確認済みのものと、一覧に出していないものは、選べない。それが要るものも選べない", () => {
    const theirs = model({ tables: [table("a", ["id"]), table("b", ["id"], { comment: "説明" })] });
    const p = plan(mine, theirs, { reviewed: ["index:a.i"], ignore: ["description"] });
    expect(p.blocked.get("index:a.i")).toEqual({ reason: "reviewed" });
    expect(p.blocked.get("column:a.x")).toMatchObject({ reason: "reviewed", because: { id: "index:a.i" } });
    expect(p.blocked.get("table:b:description")).toEqual({ reason: "unlisted" });
    expect(everything(p).size).toBe(0);
  });

  test("決めていない改名の候補は、その組だけを残す。別のものとするか、改名とすれば選べる", () => {
    const a = model({
      tables: [table("t", ["id", column("tel", { type: "text", logicalName: "電話" }), "old"])],
    });
    const b = model({
      tables: [
        table("t", ["id", column("phone", { type: "text", logicalName: "電話" }), "old", "extra", "more"]),
      ],
    });
    const p = plan(a, b);
    expect(p.blocked.get("column:t.tel")).toEqual({ reason: "undecided" });
    expect(p.blocked.get("column:t.phone")).toEqual({ reason: "undecided" });
    expect(sorted(p.initial)).toEqual(["column:t.extra", "column:t.more"]);

    const decided = plan(a, b, {
      pairings: [{ object: "column", table: "t", mine: "tel", theirs: "phone" }],
    });
    expect(decided.initial.has("column:t.tel:name")).toBe(true);
    const next = adopt(decided, a, decided.initial).model;
    expect(next.tables[0]?.columns.map((c) => c.name)).toEqual(["id", "phone", "old", "extra", "more"]);
  });

  test("要るものが足りない選択、知らない id、比べたあとに変わったモデルを断り、元のモデルを変えない", () => {
    const theirs = model({ tables: [table("a", ["id"]), table("b", ["id"])] });
    const p = plan(mine, theirs);
    const before = structuredClone(mine);
    expect(() => adopt(p, mine, new Set(["column:a.x"]))).toThrow(/一緒に要るもの/);
    expect(() => adopt(p, mine, new Set(["column:a.nothing"]))).toThrow(/取り入れられない違い/);
    expect(() => adopt(p, { ...mine }, pick(p, "index:a.i"))).toThrow(/比べたあとに/);
    expect(mine).toEqual(before);
    expect(adopt(p, mine, new Set()).model).toBe(mine);
  });

  test("成り立たないモデルになるなら、理由を出して、何も変えない", () => {
    const broken = model({
      tables: [table("a", ["id", "x"]), table("c", ["id"])],
      relations: [relation("fk", ["c", "id"], ["c", "gone"])],
    });
    const p = plan(broken, model({ tables: [table("a", ["id"]), table("c", ["id"])] }));
    expect(() => adopt(p, broken, pick(p, "column:a.x"))).toThrow(/成り立たなくなる.*fk.*c\.gone/);
  });

  test("開いている間の自分と、衝突した相手からは、取り入れられない", () => {
    expect(
      (["database", "file", "model", "opened", "saved", "disk"] as const).filter((kind) =>
        canAdopt({ kind }),
      ),
    ).toEqual(["database", "file", "model"]);
    const other: Other = { model: mine, skipped: [], theirs: { kind: "disk", database: "postgresql" } };
    const found = compareWith(mine, other, NO_RENAMES);
    expect(() => planOf(mine, other, NO_RENAMES, found, {} as never)).toThrow(/取り入れられません/);
  });
});

describe("選んだあとに一覧が変わったとき", () => {
  const mine = model({ tables: [table("a", ["id", column("x", { default: "1" })])] });
  const to = (initial: string, more: string[] = []) =>
    model({ tables: [table("a", ["id", column("x", { default: initial }), ...more])] });
  const id = "column:a.x:default";
  const choice = (p: Plan, on: boolean) =>
    new Map([[id, { on, content: contentOf(p.differences.get(id) as never) }]]);

  test("内容が同じなら選択を保ち、変わったら選ばずに知らせる。新しいものは初めの選択にする", () => {
    const first = plan(mine, to("2"));
    expect(settle(first, choice(first, false)).chosen.size).toBe(0);
    const same = plan(mine, to("2", ["y"]));
    expect(sorted(settle(same, choice(first, false)).chosen)).toEqual(["column:a.y"]);
    const changed = plan(mine, to("3"));
    expect(settle(changed, choice(first, true))).toEqual({ chosen: new Set(), outdated: [id] });
    expect(settle(changed, choice(first, false))).toEqual({ chosen: new Set(), outdated: [] });
  });
  test("外したものが要るものは、選ばない", () => {
    const more = model({
      tables: [table("a", ["id", "x", "y"], { indexes: [{ name: "i", columns: [{ name: "y" }] }] })],
    });
    const p = plan(model({ tables: [table("a", ["id", "x"])] }), more);
    const content = contentOf(p.differences.get("column:a.y") as never);
    expect(settle(p, new Map([["column:a.y", { on: false, content }]])).chosen.size).toBe(0);
  });
});

describe("残すもの", () => {
  const domains = [{ name: "金額", type: "numeric(12,0)", comment: "円" }];
  const amount = (name: string): Column => ({ name, domain: "金額" });
  const raw = (name: string, type: string): Column => ({ name, type });

  test("使っている全部のカラムが同じ型に変わるなら、型ドメインの型を変える。一部だけなら、そのカラムを外す", () => {
    const mine = model({ domains, tables: [table("a", [amount("x"), amount("y")])] });
    const theirs = model({ tables: [table("a", [raw("x", "numeric(14,0)"), raw("y", "numeric(14,0)")])] });
    const p = plan(mine, theirs);
    const all = adopt(p, mine, everything(p));
    expect(all.model.domains).toEqual([{ ...domains[0], type: "numeric(14,0)" }]);
    expect(all.model.tables[0]?.columns).toEqual(mine.tables[0]?.columns);
    expect(told(all.effects, "domain")).toEqual(["金額: numeric(12,0) → numeric(14,0)"]);

    const one = adopt(p, mine, pick(p, "column:a.x:type"));
    expect(one.model.domains).toBe(mine.domains);
    expect(one.model.tables[0]?.columns).toEqual([raw("x", "numeric(14,0)"), amount("y")]);
    expect(told(one.effects, "detached")).toEqual(["a.x: 金額 → numeric(14,0)"]);
  });

  test("手元だけのテーブルも型ドメインを使っていれば、型を変えずにカラムを外す", () => {
    const mine = model({ domains, tables: [table("a", [amount("x")]), table("only_mine", [amount("z")])] });
    const p = plan(mine, model({ tables: [table("a", [raw("x", "numeric(14,0)")])] }));
    const { model: next, effects } = adopt(p, mine, p.initial);
    expect(next.domains).toBe(mine.domains);
    expect(told(effects, "detached")).toHaveLength(1);
  });

  test("多重度の下限は残し、上限は、ユニーク制約の変化に合わせる", () => {
    const parts = (unique: boolean, childCardinality: Relation["childCardinality"]) =>
      model({
        tables: [
          table("p", ["id"], { primaryKey: { columns: ["id"] } }),
          table("c", ["p_id"], unique ? { uniques: [{ name: "u", columns: ["p_id"] }] } : {}),
        ],
        relations: [relation("fk", ["c", "p_id"], ["p", "id"], { childCardinality })],
      });
    const mine = parts(false, "1..n");
    const p = plan(mine, parts(true, "0..1"));
    const { model: next, effects } = adopt(p, mine, everything(p));
    expect(next.relations[0]?.childCardinality).toBe("1");
    expect(told(effects, "cardinality")).toEqual(["c.fk: 1..n → 1"]);
    const back = plan(parts(true, "1"), parts(false, "0..n"));
    expect(adopt(back, back.mine, everything(back)).model.relations[0]?.childCardinality).toBe("1..n");
  });

  test("残すテーブルは動かさない。新しいテーブルは、関係するテーブルの近くに、重ならないように置く", () => {
    const mine = model({
      tables: [table("a", ["id"]), table("far", ["id"])],
      layout: { a: { x: 0, y: 0 }, far: { x: 9000, y: 5000 } },
    });
    const theirs = model({
      tables: [...mine.tables, table("near_far", ["id"]), table("near_near", ["id"])],
      relations: [
        relation("r2", ["near_near", "id"], ["near_far", "id"]),
        relation("r1", ["near_far", "id"], ["far", "id"]),
      ],
    });
    const p = plan(mine, theirs);
    const { layout } = adopt(p, mine, everything(p)).model;
    expect(layout).toMatchObject(mine.layout);
    for (const name of ["near_far", "near_near"]) {
      expect(Math.abs((layout[name]?.x ?? 0) - 9000)).toBeLessThan(1000);
      expect(Math.abs((layout[name]?.y ?? 0) - 5000)).toBeLessThan(1000);
    }
    expect(new Set(Object.values(layout).map((q) => `${q.x} ${q.y}`)).size).toBe(4);
  });

  test("カラムは、相手で直前にあるカラムの次に入れる。順番も選べば、相手の順にそろえる", () => {
    const mine = model({ tables: [table("a", ["b", "a", "mine", "c"])] });
    const p = plan(mine, model({ tables: [table("a", ["a", "x", "b", "c", "y"])] }), { ignore: [] });
    const names = (m: Model) => m.tables[0]?.columns.map((c) => c.name);
    expect(names(adopt(p, mine, pick(p, "column:a.x", "column:a.y")).model)).toEqual([
      "b",
      "a",
      "x",
      "mine",
      "c",
      "y",
    ]);
    const ordered = pick(p, "column:a.x", "column:a.y", "table:a:columnOrder");
    expect(names(adopt(p, mine, ordered).model)).toEqual(["a", "mine", "x", "b", "c", "y"]);
  });

  test("MySQL の serial は、触らなければそのまま残し、触れば DB に入ったときの形から変える", () => {
    const mine = model({ tables: [table("a", [column("id", { type: "serial" }), "x"])] }, "mysql");
    const stored = (more: Partial<Column>, x = "int"): Model =>
      model(
        {
          tables: [
            table(
              "a",
              [
                column("id", { type: "bigint unsigned", notNull: true, identity: "byDefault", ...more }),
                column("x", { type: x }),
              ],
              {
                uniques: [{ name: "id", columns: ["id"] }],
              },
            ),
          ],
        },
        "mysql",
      );
    const p = plan(mine, stored({}, "text"));
    const kept = adopt(p, mine, everything(p)).model.tables[0];
    expect(kept?.columns[0]?.type).toBe("serial");
    expect(kept?.uniques).toBeUndefined();
    const q = plan(mine, stored({ identity: undefined }));
    const changed = adopt(q, mine, everything(q)).model.tables[0];
    expect(changed?.columns[0]).toMatchObject({ type: "bigint unsigned", notNull: true });
    expect(changed?.uniques).toEqual([{ name: "id", columns: ["id"] }]);
  });
});

describe("改名", () => {
  test("リレーション、キー、インデックス、配置が付いてくる。影響するビューを知らせ、SELECT 文は変えない", () => {
    const mine = startLineage(
      model({
        tables: [
          table("client", ["id", "tel"], {
            primaryKey: { name: "client_pkey", columns: ["id"] },
            indexes: [{ name: "i", columns: [{ name: "tel" }] }],
          }),
          table("orders", ["client_id"]),
        ],
        views: [
          view("v", "SELECT c.tel FROM client c", ["tel"]),
          view("w", "SELECT o.client_id FROM orders o", ["client_id"]),
        ],
        relations: [relation("fk", ["orders", "client_id"], ["client", "id"])],
      }),
    );
    const theirs = model({
      tables: [
        table("customers", ["id", "phone"], {
          primaryKey: { columns: ["id"] },
          indexes: [{ name: "i", columns: [{ name: "phone" }] }],
        }),
        table("orders", ["client_id"]),
      ],
      views: mine.views,
      relations: [relation("fk", ["orders", "client_id"], ["customers", "id"])],
    });
    const p = plan(mine, theirs, {
      pairings: [
        { object: "table", mine: "client", theirs: "customers" },
        { object: "column", table: "client", mine: "tel", theirs: "phone" },
      ],
    });
    // 既定の名前でも、書いてあれば、改名しても残る。相手の既定の名前に変えるのは、1 件の違いになる
    expect(sorted(p.initial)).toEqual([
      "column:client.tel:name",
      "primaryKey:client:name",
      "table:client:name",
    ]);
    let effects: Effect[] = [];
    const next = follow(mine, (m) => {
      const adopted = adopt(p, m, p.initial);
      effects = adopted.effects;
      return adopted.model;
    });
    expect(next.tables[0]).toEqual(theirs.tables[0]);
    expect(next.relations).toEqual(theirs.relations);
    expect(next.layout.customers).toEqual(mine.layout.client);
    expect(next.views).toEqual(mine.views);
    expect(told(effects, "impact")).toEqual(["v: client"]);
    // 開いたときとの比較でも、改名と分かる
    expect([...renamesBetween(next, mine).tables]).toEqual([["customers", "client"]]);
  });
  test("改名した名前で書かれたキーとリレーションを取り入れても、改名を取り入れないなら、手元の名前で書く", () => {
    const mine = model({ tables: [table("a", ["old", "z"]), table("b", ["a_id"])] });
    const theirs = model({
      tables: [
        table("a2", ["new", "z"], { indexes: [{ name: "i", columns: [{ name: "new" }] }] }),
        table("b", ["a_id"]),
      ],
      relations: [relation("fk", ["b", "a_id"], ["a2", "new"])],
    });
    const p = plan(mine, theirs, {
      pairings: [
        { object: "table", mine: "a", theirs: "a2" },
        { object: "column", table: "a", mine: "old", theirs: "new" },
      ],
    });
    const next = adopt(p, mine, pick(p, "index:a.i", "relation:b.fk")).model;
    expect(next.tables[0]?.indexes).toEqual([{ name: "i", columns: [{ name: "old" }] }]);
    expect(next.relations[0]?.parent).toEqual({ table: "a", columns: ["old"] });
  });
});

describe("ビュー", () => {
  test("DB の SELECT 文に置き換えることと、片方だけを変えることを知らせる", () => {
    const mine = model({
      tables: [table("a", ["id", "x"])],
      views: [view("v", "-- 手元のコメント\nSELECT id\nFROM a", ["id"])],
    });
    const theirs = model({
      tables: mine.tables,
      views: [view("v", " SELECT a.id, a.x FROM a", ["id", "x"])],
    });
    const p = plan(mine, theirs);
    const both = adopt(p, mine, everything(p));
    expect(both.model.views[0]).toEqual(theirs.views[0]);
    expect(told(both.effects, "query")).toEqual(["v"]);
    const half = adopt(p, mine, pick(p, "view:v:columns"));
    expect(half.model.views[0]?.sql).toBe(mine.views[0]?.sql);
    expect(told(half.effects, "columnsOnly")).toEqual(["v"]);
    expect(told(adopt(p, mine, pick(p, "view:v:sql")).effects, "queryOnly")).toEqual(["v"]);
  });
  test("マテリアライズドビューを普通のビューにすると、インデックスも一緒に外し、使えなくなる指定を知らせる", () => {
    const v = view("v", "SELECT 1 AS a", ["a"]);
    const mine = model({
      views: [{ ...v, materialized: true, noData: true, indexes: [{ name: "i", columns: [{ name: "a" }] }] }],
    });
    const theirs = model({ views: [{ ...v, security: "invoker" }] });
    const p = plan(mine, theirs);
    expect(sorted(pick(p, "view:v:security"))).toEqual([
      "index:v.i",
      "view:v:materialized",
      "view:v:security",
    ]);
    const { model: next, effects } = adopt(p, mine, everything(p));
    expect(next.views).toEqual(theirs.views);
    expect(told(effects, "dropped")).toEqual(["v: noData"]);
  });
  test("カラムの一覧がないビューにインデックスを足すときは、一覧も入れて知らせる", () => {
    const v = { ...view("v", "SELECT 1 AS a", ["a"]), materialized: true as const };
    const mine = model({ views: [{ ...v, columns: [] }] });
    const theirs = model({ views: [{ ...v, indexes: [{ name: "i", columns: [{ name: "a" }] }] }] });
    const p = plan(mine, theirs);
    const { model: next, effects } = adopt(p, mine, everything(p));
    expect(next.views).toEqual(theirs.views);
    expect(told(effects, "filled")).toEqual(["v"]);
  });
  test("ビューのカラムを入れ替えても、残るカラムの論理名とコメントは手元のまま", () => {
    const mine = model({
      views: [
        { ...view("v", "SELECT 1 AS a", []), columns: [{ name: "a", logicalName: "手元", comment: "メモ" }] },
      ],
    });
    const theirs = model({ views: [view("v", "SELECT 1 AS b, 1 AS a", ["b", "a"])] });
    const p = plan(mine, theirs);
    const next = adopt(p, mine, pick(p, "view:v:columns")).model;
    expect(next.views[0]?.columns).toEqual([
      { name: "b" },
      { name: "a", logicalName: "手元", comment: "メモ" },
    ]);
  });
});

describe("比べ方", () => {
  test("改名したカラムを使うパーティションは、違いにしない", () => {
    const parts = (name: string) =>
      model(
        {
          tables: [
            table("a", [column("id", { type: "INT64" }), column(name, { type: "DATE" })], {
              partitionBy: name,
            }),
          ],
        },
        "bigquery",
      );
    const [mine, theirs] = [parts("old"), parts("new")];
    const p = plan(mine, theirs, {
      pairings: [{ object: "column", table: "a", mine: "old", theirs: "new" }],
    });
    expect([...p.differences.keys()]).toEqual(["column:a.old:name"]);
    expect(adopt(p, mine, p.initial).model.tables).toEqual(theirs.tables);
  });
  test("型も違うなら、どちらの型で見ても同じデフォルトだけを、同じとする", () => {
    const bits = (type: string, initial: string) =>
      model({ tables: [table("a", [column("x", { type, default: initial })])] }, "mysql");
    expect([...plan(bits("bit(3)", "b'101'"), bits("int", "5")).differences.keys()]).toEqual([
      "column:a.x:type",
      "column:a.x:default",
    ]);
  });
});

test("自動で付くインデックスと同じ名前の、別のインデックスが相手にあれば、変更として取り入れられる", () => {
  const model = (columns: string[]): Model => ({
    ...emptyModel("x", "mariadb"),
    tables: [
      { name: "p", columns: [{ name: "id", type: "int", notNull: true }], primaryKey: { columns: ["id"] } },
      {
        name: "c",
        columns: ["a", "b"].map((name) => ({ name, type: "int" })),
        indexes: [{ name: "i", columns: columns.map((name) => ({ name })) }],
      },
    ],
    relations: [
      {
        name: "fk",
        parent: { table: "p", columns: ["id"] },
        child: { table: "c", columns: ["a"] },
        childCardinality: "0..n",
      },
    ],
  });
  // どちらの側が自動のものに当たっても、同じ名前のものは 1 つの違いになる
  for (const [mine, theirs] of [
    [model(["a"]), model(["b"])],
    [model(["b"]), model(["a"])],
  ] as const) {
    const other: Other = { theirs: { kind: "database", database: "mariadb" }, model: theirs, skipped: [] };
    const plan = planAll(mine, other, NO_RENAMES);
    expect([...plan.differences.values()].map((d) => [d.op, d.object, d.name])).toEqual([
      ["change", "index", "i"],
    ]);
    expect(plan.blocked.size).toBe(0);
    const { model: adopted } = adopt(plan, mine, everything(plan));
    expect(adopted.tables[1]?.indexes).toEqual(theirs.tables[1]?.indexes);
  }
});

describe("テーブルの改名と、主キーの名前", () => {
  const keyed = (name: string, key?: string): Model =>
    model({
      tables: [
        table(name, [column("id", { notNull: true })], {
          primaryKey: { ...(key === undefined ? {} : { name: key }), columns: ["id"] },
        }),
      ],
    });
  const pairings: Pairing[] = [{ object: "table", mine: "authors", theirs: "writers" }];
  const [renamed, nameId] = ["table:authors:name", "primaryKey:authors:name"];
  const idsOf = (p: Plan) => sorted(p.differences.keys());
  const again = (m: Model, theirs: Model) => [...plan(m, theirs).differences.values()].map((d) => d.id);

  for (const kind of ["database", "model"] as const) {
    test(`改名しても残った主キーの名前を、一緒に取り入れられる: ${kind}`, () => {
      const [mine, theirs] = [keyed("authors"), keyed("writers", "authors_pkey")];
      const p = plan(mine, theirs, { kind, pairings });
      expect(idsOf(p)).toEqual(sorted([renamed, nameId]));
      const both = adopt(p, mine, everything(p)).model;
      expect(both.tables[0]?.primaryKey).toEqual({ name: "authors_pkey", columns: ["id"] });
      expect(again(both, theirs)).toEqual([]);
      expect(generateDdl(both)).toContain("CONSTRAINT authors_pkey PRIMARY KEY");

      // 改名だけなら、名前は書かないままで、名前の違いが残る
      const only = adopt(p, mine, new Set([renamed])).model;
      expect(only.tables[0]?.primaryKey).toEqual({ columns: ["id"] });
      expect(again(only, theirs)).toEqual(["primaryKey:writers:name"]);
      // 名前だけなら、テーブルの名前は変わらず、名前の違いはなくなる
      const named = adopt(p, mine, new Set([nameId])).model;
      expect(named.tables[0]).toMatchObject({ name: "authors", primaryKey: { name: "authors_pkey" } });
      expect(idsOf(plan(named, theirs, { kind, pairings }))).toEqual([renamed]);
    });

    test(`もとから同じ名前が書いてあれば、改名の前も後も、名前の違いは出ない: ${kind}`, () => {
      const [mine, theirs] = [keyed("authors", "authors_pkey"), keyed("writers", "authors_pkey")];
      const p = plan(mine, theirs, { kind, pairings });
      expect(idsOf(p)).toEqual([renamed]);
      const { model: after } = adopt(p, mine, everything(p));
      expect(after.tables[0]?.primaryKey?.name).toBe("authors_pkey");
      expect(again(after, theirs)).toEqual([]);
    });

    test(`名前の違いを選ばなければ、書いてある名前を消さない: ${kind}`, () => {
      const [mine, theirs] = [keyed("authors", "authors_pkey"), keyed("writers")];
      const p = plan(mine, theirs, { kind, pairings });
      expect(idsOf(p)).toEqual(sorted([renamed, nameId]));
      const only = adopt(p, mine, new Set([renamed])).model;
      expect(only.tables[0]?.primaryKey?.name).toBe("authors_pkey");
      expect(again(only, theirs)).toEqual(["primaryKey:writers:name"]);
      expect(again(adopt(p, mine, everything(p)).model, theirs)).toEqual([]);
    });
  }

  test("開いてからの変更では、取り入れた主キーの名前も出し、書いてある名前のままの改名では出さない", () => {
    const names = (now: Model, before: Model) =>
      compareWith(
        now,
        { model: before, skipped: [], theirs: { kind: "opened", database: "postgresql" } },
        renamesFrom([{ object: "table", mine: "writers", theirs: "authors" }], now, before),
      ).differences.map((d) => d.id);
    expect(names(keyed("writers", "authors_pkey"), keyed("authors"))).toContain("primaryKey:writers:name");
    expect(names(keyed("writers", "authors_pkey"), keyed("authors", "authors_pkey"))).toEqual([
      "table:writers:name",
    ]);
  });
});

describe.each(["mysql", "mariadb"] as const)("複合キーの並び: %s", (database) => {
  /** t のカラムが、p のカラムを参照する。どちらも 1 文字ずつ並べる */
  const composite = (
    keys: Partial<Table>,
    ends: readonly [child: string, parent: string] | undefined,
    db: Database = database,
  ): Model =>
    model(
      {
        tables: [
          table(
            "p",
            ["a", "b"].map((name) => column(name, { type: "int", notNull: true })),
            keys,
          ),
          table(
            "t",
            ["x", "y", "z"].map((name) => column(name, { type: "int" })),
          ),
        ],
        relations: ends
          ? [
              {
                ...relation("f", ["t", ""], ["p", ""]),
                child: { table: "t", columns: [...ends[0]] },
                parent: { table: "p", columns: [...ends[1]] },
              },
            ]
          : [],
      },
      db,
    );
  const key = (columns: string) => ({ primaryKey: { columns: [...columns] } });
  const unique = (columns: string) => ({ uniques: [{ name: "u", columns: [...columns] }] });
  const errors = (m: Model) => checkDesign(m).filter((i) => i.severity === "error");
  const mine = composite(key("ab"), ["xy", "ab"]);
  /** 選んだものと、一緒に選ばれたもの。取り入れたモデルに、設計のエラーがないことも確かめる */
  const together = (here: Model, there: Model, id: string): [string[], Model] => {
    expect([errors(here), errors(there)]).toEqual([[], []]);
    const p = plan(here, there);
    const chosen = pick(p, id);
    const after = adopt(p, here, chosen).model;
    expect(errors(after)).toEqual([]);
    return [sorted(chosen), after];
  };

  test("主キーの並びを取り入れると、それを参照するリレーションの並びも、相手と同じになる", () => {
    const theirs = composite(key("ba"), ["yx", "ba"]);
    const p = plan(mine, theirs);
    const { model: after } = adopt(p, mine, everything(p));
    expect(after.relations).toEqual(theirs.relations);
    expect(errors(after)).toEqual([]);
  });

  test("元の並びのキーが残るなら、リレーションは変えない", () => {
    const p = plan(mine, composite({ ...key("ab"), ...unique("ba") }, ["yx", "ba"]));
    const { model: after } = adopt(p, mine, everything(p));
    expect(after.tables[0]?.uniques).toHaveLength(1);
    expect(after.relations[0]).toBe(mine.relations[0]);
    expect(errors(after)).toEqual([]);
  });

  test("キーの並びだけを選ぶと、並びの合わなくなるリレーションの違いも、一緒に選ぶ", () => {
    const [gone, after] = together(mine, composite(key("ba"), undefined), "primaryKey:p");
    expect(gone).toEqual(["primaryKey:p", "relation:t.f"]);
    expect(after.relations).toEqual([]);

    const other = composite(key("ba"), ["zx", "ba"]);
    const [changed, now] = together(mine, other, "primaryKey:p");
    expect(changed).toEqual(["primaryKey:p", "relation:t.f"]);
    expect(now.relations).toEqual(other.relations);

    const byUnique = composite(unique("ab"), ["xy", "ab"]);
    expect(together(byUnique, composite(unique("ba"), undefined), "unique:p.u")[0]).toEqual([
      "relation:t.f",
      "unique:p.u",
    ]);
  });

  test("キーの並びだけを選ぶと、リレーションが参照する別のキーも、一緒に選ぶ", () => {
    const [chosen, after] = together(
      mine,
      composite({ ...key("ba"), ...unique("ab") }, ["xy", "ab"]),
      "primaryKey:p",
    );
    expect(chosen).toEqual(["primaryKey:p", "unique:p.u"]);
    expect(after.relations).toEqual(mine.relations);
  });

  test("リレーションだけを選ぶと、参照するキーの並びも、一緒に選ぶ", () => {
    const both = ["primaryKey:p", "relation:t.f"];
    expect(
      together(composite(key("ab"), undefined), composite(key("ba"), ["yx", "ba"]), "relation:t.f")[0],
    ).toEqual(both);
    expect(together(mine, composite(key("ba"), ["zx", "ba"]), "relation:t.f")[0]).toEqual(both);
  });

  test("消えるリレーションが要るキーの並びは、初めは選ばない。リレーションを残すなら、選べない", () => {
    const theirs = composite(key("ba"), undefined);
    expect([...plan(mine, theirs).initial]).toEqual([]);
    const kept = plan(mine, theirs, { reviewed: ["relation:t.f"] });
    expect(kept.blocked.get("primaryKey:p")).toMatchObject({
      reason: "reviewed",
      because: { id: "relation:t.f" },
    });
  });

  test("外部キーを支えるキーが残るなら、ほかのインデックスは 1 つだけ選べる", () => {
    const index = (name: string, columns: string) => ({
      name,
      columns: [...columns].map((c) => ({ name: c })),
    });
    const there = composite({ ...key("ab"), indexes: [index("i", "a"), index("j", "b")] }, ["xy", "ab"]);
    expect(together(mine, there, "index:p.i")[0]).toEqual(["index:p.i"]);
    const here = composite({ ...key("ab"), indexes: [index("m", "a")] }, ["xy", "ab"]);
    const other = composite({ ...key("ab"), indexes: [index("o", "ba")] }, ["xy", "ab"]);
    expect(together(here, other, "index:p.o")[0]).toEqual(["index:p.o"]);
    expect(together(here, other, "index:p.m")[0]).toEqual(["index:p.m"]);
  });

  test("動作だけを取り入れるなら、手元の主キーとリレーションの並びは、そのまま残す", () => {
    const here = composite(key("ba"), ["yx", "ba"]);
    const [f] = mine.relations;
    const there = { ...mine, relations: [{ ...(f as Relation), onDelete: "cascade" as const }] };
    const [chosen, after] = together(here, there, "relation:t.f");
    expect(chosen).toEqual(["relation:t.f"]);
    expect(after.relations).toEqual([{ ...(here.relations[0] as Relation), onDelete: "cascade" }]);
    expect(after.tables).toEqual(here.tables);
  });

  test("並びの違いではなく、参照先のキーがなくなるときも、リレーションの違いを一緒に選ぶ", () => {
    const [chosen] = together(mine, composite({ primaryKey: { columns: ["a"] } }, undefined), "primaryKey:p");
    expect(chosen).toEqual(["primaryKey:p", "relation:t.f"]);
  });

  test("並びに関わらないものは、これまでどおり、1 つだけ選べる", () => {
    // 主キーがほかの並びになっても、参照している並びのユニーク制約が残る
    const here = composite({ ...key("ab"), ...unique("ba") }, ["yx", "ba"]);
    const there = composite({ primaryKey: { columns: ["a"] }, ...unique("ba") }, undefined);
    expect(together(here, there, "primaryKey:p")[0]).toEqual(["primaryKey:p"]);
    // 相手のリレーションの並びは、今のキーのままで参照できる
    expect(
      together(composite(key("ab"), undefined), composite(key("ab"), ["xy", "ab"]), "relation:t.f")[0],
    ).toEqual(["relation:t.f"]);
  });

  test.each(["postgresql", "sqlite", "bigquery"] as const)(
    "並びを問わない DB では、一緒に選ばない: %s",
    (db) => {
      const [here, there] = [composite(key("ab"), ["xy", "ab"], db), composite(key("ba"), undefined, db)];
      const p = plan(here, there);
      expect([...pick(p, "primaryKey:p")]).toEqual(["primaryKey:p"]);
      expect([...p.initial]).toEqual(["primaryKey:p"]);
      const added = plan(composite(key("ab"), undefined, db), composite(key("ba"), ["yx", "ba"], db));
      expect([...pick(added, "relation:t.f")]).toEqual(["relation:t.f"]);
    },
  );
});

describe.each(["postgresql", "sqlite", "mysql", "mariadb"] as const)(
  "同じ名前のまま、ユニーク制約がインデックスに変わったとき: %s",
  (database) => {
    const make = (keys: Partial<Table>) => model({ tables: [table("t", ["a", "b"], keys)] }, database);
    const mine = make({ uniques: [{ name: "k", columns: ["a"] }] });
    const isSame = database === "mysql" || database === "mariadb";

    test.each([
      ["ユニークでないもの", { name: "k", columns: [{ name: "b" }] }, undefined],
      // MySQL と MariaDB では、ユニークなインデックスとユニーク制約は同じものなので、手元の形のままにする
      ["ユニークなもの", { name: "k", unique: true, columns: [{ name: "b" }] }, ["b"]],
    ] as const)("%s を取り入れると、相手と同じになる", (_, index, columns) => {
      const theirs = make({ indexes: [structuredClone(index) as unknown as Index] });
      for (const kind of ["database", "model"] as const) {
        const other = otherOf(theirs, kind);
        const p = planAll(mine, other, NO_RENAMES);
        expect([...p.initial]).toEqual(["unique:t.k"]);
        const after = adopt(p, mine, p.initial).model;
        expect(compareWith(after, other, NO_RENAMES).differences).toEqual([]);
        const { uniques, indexes } = after.tables[0] as Table;
        const kept = isSame && columns !== undefined;
        expect(uniques).toEqual(kept ? [{ name: "k", columns }] : undefined);
        expect(indexes).toEqual(kept ? undefined : [index]);
      }
    });
  },
);

test("中身が同じインデックスが相手に 2 つあるとき、片方を取り入れると、残りは改名として出る", () => {
  const indexed = (...names: string[]) =>
    model({
      tables: [table("t", ["a"], { indexes: names.map((name) => ({ name, columns: [{ name: "a" }] })) })],
    });
  const [mine, theirs] = [indexed("old"), indexed("new_1", "new_2")];
  const p = plan(mine, theirs);
  expect(sorted(p.differences.keys())).toEqual(["index:t.new_1", "index:t.new_2", "index:t.old"]);
  const after = adopt(p, mine, pick(p, "index:t.new_1")).model;
  expect(after.tables).toEqual(indexed("old", "new_1").tables);
  expect([...plan(after, theirs).differences.keys()]).toEqual(["index:t.old:name"]);
});

describe("選んでいないリレーションの、カラムの並び", () => {
  const named = (names: string) => [...names].map((name) => column(name, { type: "INTEGER" }));
  /** t の (x, y) が、p の (a, b) を参照する。keys は p のキー、order は書く並び */
  const design = (
    database: Database,
    keys: Partial<Table>,
    order: "ab" | "ba",
    more: Partial<Relation> = {},
  ): Model =>
    model(
      {
        tables: [table("p", named("ab"), keys), table("t", named("xy"))],
        relations: [
          {
            ...relation("f", ["t", ""], ["p", ""]),
            child: { table: "t", columns: order === "ab" ? ["x", "y"] : ["y", "x"] },
            parent: { table: "p", columns: [...order] },
            ...more,
          },
        ],
      },
      database,
    );
  const key = (columns: string) => ({ primaryKey: { columns: [...columns] } });
  const cascade = { onDelete: "cascade" } as const;

  test.each(["postgresql", "sqlite"] as const)(
    "並びを問わない DB では、参照先のキーの並びだけを取り入れても、変えない: %s",
    (database) => {
      const mine = design(database, key("ab"), "ab");
      for (const more of [{}, cascade]) {
        const theirs = design(database, key("ba"), "ba", more);
        const p = plan(mine, theirs);
        const after = adopt(p, mine, pick(p, "primaryKey:p")).model;
        expect(after.tables).toEqual(theirs.tables);
        expect(after.relations).toEqual(mine.relations);
        expect(checkDesign(after).filter((i) => i.severity === "error")).toEqual([]);
      }
    },
  );

  test.each(["postgresql", "sqlite", "bigquery", "mysql", "mariadb"] as const)(
    "参照先のキーがなくなるだけなら、どの DB でも、変えない: %s",
    (database) => {
      const mine = design(database, key("ab"), "ab");
      const p = plan(mine, design(database, {}, "ba", cascade));
      const after = adopt(p, mine, new Set(["primaryKey:p"])).model;
      expect(after.relations).toEqual(mine.relations);
    },
  );

  test.each(["postgresql", "sqlite", "bigquery", "mysql", "mariadb"] as const)(
    "キーが変わらないなら、参照先の説明だけを取り入れても、変えない: %s",
    (database) => {
      const described = (m: Model): Model => ({
        ...m,
        tables: m.tables.map((t) => (t.name === "p" ? { ...t, comment: "説明" } : t)),
      });
      // MySQL と MariaDB では、両方の並びのキーがあるので、どちらの並びでも作れる
      const needs = database === "mysql" || database === "mariadb";
      const keys = { ...key("ab"), ...(needs ? { uniques: [{ name: "u", columns: ["b", "a"] }] } : {}) };
      const mine = design(database, keys, "ba");
      const p = plan(mine, described(design(database, keys, "ab", cascade)));
      const after = adopt(p, mine, pick(p, "table:p:description")).model;
      expect(after).toEqual(described(mine));
    },
  );

  test("並びが合わないと作れない DB では、初めから参照先がキーでなくても、足すキーの並びに合わせる", () => {
    const mine = design("mysql", {}, "ab");
    const theirs = design("mysql", { uniques: [{ name: "u", columns: ["b", "a"] }] }, "ba", cascade);
    const p = plan(mine, theirs);
    const after = adopt(p, mine, pick(p, "unique:p.u")).model;
    expect(after.relations).toEqual(theirs.relations.map((r) => ({ ...r, onDelete: undefined })));
  });

  test("BigQuery では、同じカラムの組のキーの並びが変わったら、これまでどおり合わせる", () => {
    const mine = design("bigquery", key("ab"), "ab");
    const theirs = design("bigquery", key("ba"), "ba");
    const p = plan(mine, theirs);
    expect(adopt(p, mine, everything(p)).model.relations).toEqual(theirs.relations);
  });
});

test("MariaDB で、外部キーに自動で付くインデックスを頼るリレーションがあれば、一緒に選ぶ", () => {
  const ints = (names: string) => [...names].map((name) => column(name, { type: "int", notNull: true }));
  const link = (name: string, [child, from]: [string, string], [parent, to]: [string, string]): Relation => ({
    ...relation(name, [child, ""], [parent, ""]),
    child: { table: child, columns: [...from] },
    parent: { table: parent, columns: [...to] },
  });
  const build = (relations: Relation[]) =>
    model(
      {
        tables: [
          table("p", ints("ab"), { primaryKey: { columns: ["a", "b"] } }),
          table("q", ints("ba"), { primaryKey: { columns: ["b", "a"] } }),
          table("t", ints("xyz")),
        ],
        relations,
      },
      "mariadb",
    );
  // f は、g のために p に自動で付くインデックス (b, a) がないと作れない
  const here = build([link("g", ["p", "ba"], ["q", "ba"]), link("f", ["t", "yx"], ["p", "ba"])]);
  const there = build([link("f", ["t", "xz"], ["p", "ab"])]);
  const errors = (m: Model) => checkDesign(m).filter((i) => i.severity === "error");
  expect([errors(here), errors(there)]).toEqual([[], []]);
  const p = plan(here, there);
  const chosen = pick(p, "relation:p.g");
  expect(sorted(chosen)).toEqual(["relation:p.g", "relation:t.f"]);
  expect(errors(adopt(p, here, chosen).model)).toEqual([]);
  expect([...pick(p, "relation:t.f")]).toEqual(["relation:t.f"]);
});

test("MariaDB で主キーがなく、代わりに使われるキーが変わるときも、作れなくなるリレーションを一緒に選ぶ", () => {
  const build = (first: string, linked: boolean) =>
    model(
      {
        tables: [
          table(
            "p",
            [..."abcd"].map((name) =>
              column(name, { type: "int", ...(name === "d" ? {} : { notNull: true }) }),
            ),
            {
              uniques: [first, "ca", "abc"].map((columns, i) => ({ name: `u${i}`, columns: [...columns] })),
              indexes: [{ name: "i", columns: [{ name: "b" }] }],
            },
          ),
          table(
            "t",
            [..."xyz"].map((name) => column(name, { type: "int" })),
          ),
        ],
        relations: linked
          ? [
              {
                ...relation("f", ["t", ""], ["p", ""]),
                child: { table: "t", columns: [..."xyz"] },
                parent: { table: "p", columns: [..."bca"] },
              },
            ]
          : [],
      },
      "mariadb",
    );
  // インデックス (b) の後ろに、初めの必須のユニーク (c, a) が付くので、(b, c, a) を参照できる
  const [here, there] = [build("d", true), build("ab", false)];
  const errors = (m: Model) => checkDesign(m).filter((i) => i.severity === "error");
  expect([errors(here), errors(there)]).toEqual([[], []]);
  const p = plan(here, there);
  const chosen = pick(p, "unique:p.u0");
  expect(sorted(chosen)).toEqual(["relation:t.f", "unique:p.u0"]);
  expect(errors(adopt(p, here, chosen).model)).toEqual([]);
});
