// 変更を選び、SQL と要約にするところ。DB の代わりに、読んだ結果を手で作る。

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { lineIdent } from "../../src/core/alter/checks.ts";
import { castKey, type Facts } from "../../src/core/alter/facts.ts";
import { includeOption, normalId, renameOption } from "../../src/core/alter/options.ts";
import { type Choices, NOTHING_CHOSEN, planAlter } from "../../src/core/alter/plan.ts";
import { inOrder } from "../../src/core/alter/renames.ts";
import { sequenceName } from "../../src/core/alter/sequences.ts";
import { idFor } from "../../src/core/compare/diff.ts";
import type { Other } from "../../src/core/compare/evaluate.ts";
import { renamesFrom } from "../../src/core/compare/renames.ts";
import { hasCommands, safeJson } from "../../src/core/compare/safe-text.ts";
import { parseModel } from "../../src/core/file.ts";
import { emptyModel, type Model, type Table } from "../../src/core/model.ts";
import { scramble } from "../adopt-samples.ts";
import { random } from "../generate.ts";
import { alterationJson, omittedOf, problemsOf, writeAlteration } from "../texts.ts";

const NOTHING: Facts = {
  names: new Set(),
  linked: new Map(),
  replicaIndex: new Set(),
  unusableKeys: new Map(),
  unlogged: new Set(),
  looseCollations: new Map(),
  uses: [],
  collatedIndexes: [],
  sequences: [],
  fallout: [],
  owners: new Map(),
  constraints: new Map(),
  references: [],
  privileges: [],
  rowSecurity: new Set(),
  casts: new Map(),
};
const id = { name: "id", type: "integer", notNull: true };
const table = (name: string, ...columns: Table["columns"]): Table => ({
  name,
  columns: [id, ...columns],
  primaryKey: { columns: ["id"] },
});
const model = (...tables: Table[]): Model => ({ ...emptyModel("shop"), tables });
const other = (m: Model, more: Partial<Other> = {}): Other => ({
  model: m,
  skipped: [],
  theirs: { kind: "database", database: "postgresql", schema: "public" },
  ...more,
});
const written = (
  mine: Model,
  now: Other,
  facts: Partial<Facts> = {},
  transaction = true,
  choices: Partial<Choices> = {},
) => {
  const plan = planAlter(mine, now, { ...NOTHING, ...facts }, { ...NOTHING_CHOSEN, ...choices });
  return { plan, ...writeAlteration(plan, { transaction }) };
};

test("違いがなければ、文を書かない", () => {
  const { plan, sql, summary } = written(model(table("t")), other(model(table("t"))));
  expect(plan.omitted).toEqual([]);
  expect(sql).toContain("SQL にした変更はありません");
  expect(sql.split("\n").filter((l) => l !== "" && !l.startsWith("--"))).toEqual([]);
  expect(summary).toContain("ほかに違いはありません");
});

test("DB をモデルに合わせる向きになる。残る違いは、先頭と末尾と要約に書く", () => {
  const mine = model(table("t", { name: "added", type: "text", logicalName: "追加" }));
  const { sql, summary } = written(mine, other(model(table("t", { name: "gone", type: "integer" }))));
  expect(sql).toContain("-- DB を、モデル shop に合わせる SQL");
  expect(sql).toContain("この SQL を DB に流していません");
  expect(sql).toContain("含めていない変更が 1 件");
  expect(sql).toContain(
    "ALTER TABLE public.t ADD COLUMN added text;\nCOMMENT ON COLUMN public.t.added IS '追加';",
  );
  expect(sql).toMatch(/COMMIT;\n\n-- 含めていない変更 1 件\n-- {3}\[失う\] t\.gone: カラムを消す/);
  expect(sql).not.toMatch(/^[^-].*(DROP|CASCADE)/m);
  expect(summary).toContain("t.gone: カラムを消す。中のデータが消えます");
});

test("BEGIN と COMMIT は、外せる", () => {
  const mine = model(table("t", { name: "a", type: "text" }));
  const now = other(model(table("t")));
  expect(written(mine, now).sql).toMatch(/\nBEGIN;\n[\s\S]*\nCOMMIT;\n/);
  expect(written(mine, now, {}, false).sql).not.toMatch(/BEGIN|COMMIT/);
});

test("表が止まる時間を、SQL と要約の両方に書く", () => {
  const mine = model({
    ...table("t", { name: "a", type: "bigint" }),
    indexes: [{ name: "i", columns: [{ name: "id" }] }],
  });
  const now = other(model(table("t", { name: "a", type: "integer" })));
  for (const text of [written(mine, now).sql, written(mine, now).summary]) {
    expect(text).toMatch(/\[時間\] 表の全部の行を書き直します/);
    expect(text).toMatch(/\[時間\] 作り終わるまで、この表に書き込めません/);
    expect(text).toContain("docs/safe-changes.md");
  }
});

describe("改名の候補", () => {
  const mine = model(table("customers", { name: "tel", type: "text" }));
  const now = other(model(table("customers", { name: "phone", type: "text" })));
  test("足す側も消す側も SQL にせず、決め方を書く", () => {
    const { plan, sql, summary } = written(mine, now);
    expect(plan.included).toEqual([]);
    expect(plan.omitted.map((o) => o.risk)).toEqual(["rename", "rename"]);
    for (const text of [sql, summary]) {
      expect(text).toContain("改名なら --rename customers.tel=customers.phone");
      expect(text).toContain(
        "別のものなら --include column:customers.tel --include column:customers.phone(片方だけでもよい)",
      );
    }
  });
  test("案内のとおりに足すと、候補でなくなる", () => {
    const next = other(
      model(table("customers", { name: "phone", type: "text" }, { name: "tel", type: "text" })),
    );
    expect(written(mine, next).plan.omitted.map((o) => [o.risk, o.difference.id])).toEqual([
      ["loses", "column:customers.phone"],
    ]);
  });
});

test("権限が足りずに見えないかもしれないものからは、作らない", () => {
  const mine = model(table("t"), table("u"));
  const now = other(model(table("t")), { partial: true });
  const { plan } = written(mine, now);
  expect(plan.included).toEqual([]);
  expect(plan.omitted.map((o) => [o.risk, o.difference.id])).toEqual([["unsure", "table:u"]]);
  expect(omittedOf(plan)[0]?.reason).toContain("権限が足りず");
});

test("型ドメインのカラムは、もとの型で書く。使っているものがあれば、型は変えない", () => {
  const mine: Model = {
    ...model(table("t", { name: "a", domain: "金額" }, { name: "b", domain: "金額" })),
    domains: [{ name: "金額", type: "numeric(12,0)" }],
  };
  const now = other(model(table("t", { name: "a", type: "numeric(8,0)" })));
  expect(written(mine, now).sql).toMatch(
    /ADD COLUMN b numeric\(12,0\);[\s\S]*ALTER COLUMN a TYPE numeric\(12,0\);/,
  );
  const uses = [{ table: "t", kind: "trigger" as const, name: "g" }];
  const { plan, summary } = written(mine, now, { uses });
  expect(plan.included.map((d) => d.id)).toEqual(["column:t.b"]);
  expect(summary).toContain("トリガー g");
  expect(summary).toContain("docs/safe-changes.md");
});

test("名前やコメントが、SQL の文やコマンドとして働かない", () => {
  const evil = "x\n\\! touch /tmp/a\n::set-output name=a::b\n--";
  const mine = {
    ...model(table(evil, { name: `"; DROP TABLE t; --`, type: "text", comment: "'; DROP TABLE t; --" })),
    name: evil,
  };
  const { sql, summary } = written(
    { ...mine, tables: [...mine.tables, table("t", { name: evil, type: "text" })] },
    other(model(table("t"), table("gone\n\\! ls"))),
  );
  expect(sql).toContain(`"""; DROP TABLE t; --" text`);
  // 論理名のないコメントは、改行から始まる
  expect(sql).toContain("IS '\n''; DROP TABLE t; --'");
  // 注釈に改行が入ると、続きが SQL になってしまう
  expect(sql.match(/^-- .*gone.*$/gm)?.length).toBeGreaterThan(0);
  expect(sql).not.toMatch(/^\\! ls/m);
  expect(hasCommands(summary)).toBe(false);
});

/** 端末や CI で特別な意味を持つ文字を含む名前 */
const NAMES = [
  "a b",
  "注文 明細",
  "a.b",
  "a:b",
  "it's",
  'say "hi"',
  "$HOME",
  "`id`",
  "a\\b",
  "!x",
  "*",
  "~",
  "a;b",
  "a|b&c",
  "-p",
  "--db",
  "a=b",
  "(x)",
  "#x",
  "a\nb",
  "a\tb",
  "\u200bzero",
  "\u202eabc",
  "postgres://u@h/d",
  "##[error]x",
  "::add-mask::x",
  "😀",
  "é",
  "%s",
];

describe("案内する指定", () => {
  /** 端末が読んだあとの引数 */
  const read = (options: string) =>
    execFileSync("sh", ["-c", `for a in ${options}; do printf '%s\\0' "$a"; done`], { encoding: "utf8" })
      .split("\0")
      .slice(0, -1);

  test.each(NAMES)("%j を含む id と改名を、貼ったまま渡せる", (name) => {
    for (const d of [
      { object: "column" as const, table: name, name: "x", field: "type" },
      { object: "relation" as const, table: "t", name },
    ]) {
      const option = includeOption(idFor(d));
      expect(hasCommands(option)).toBe(false);
      const [flag, value, ...rest] = read(option);
      expect([flag, rest]).toEqual(["--include", []]);
      expect(normalId(value as string)).toBe(idFor(d));
      // 起動スクリプトが、パスワードや接続先と間違えて断らない
      expect(value).not.toMatch(/^-|:\/\//);
    }
    const [flag, value, ...rest] = read(renameOption({ table: undefined, mine: name, theirs: "b" }));
    expect([flag, rest]).toEqual(["--rename", []]);
    expect(value).not.toMatch(/^-|:\/\//);
    expect(JSON.parse(/^".*"=b$/.test(value as string) ? (value as string).slice(0, -2) : `"${name}"`)).toBe(
      name,
    );
  });

  test("名前の書き方が違っても、同じ id とみなす", () => {
    expect(normalId('column:t."a b":type')).toBe('column:t."a b":type');
    expect(normalId('column:"t".x')).toBe("column:t.x");
    expect(normalId('column:t."a\\u200bb"')).toBe(idFor({ object: "column", table: "t", name: "a\u200bb" }));
    expect(normalId('column:t."\\q"')).toBe('column:t."\\q"');
  });
});

test("ビューの改名は、SQL にできないので案内しない", () => {
  const view = (name: string) => ({ name, sql: ["SELECT 1 AS x"], columns: [{ name: "x" }] });
  const { plan, summary } = written(
    { ...model(table("t")), views: [view("a")] },
    other({ ...model(table("t")), views: [view("b")] }),
  );
  expect(plan.omitted).toHaveLength(2);
  expect(summary).not.toMatch(/--rename|--include/);
});

describe("確かめる SELECT 文", () => {
  test("名前に改行などがあっても、コメントの外に出ない", () => {
    expect(lineIdent("a b")).toBe('"a b"');
    expect(lineIdent('a\n"b\\')).toBe('U&"a\\+00000a""b\\\\"');
    const name = "x\n; drop table t; --";
    const { sql } = written(model(table("t")), other(model(table("t", { name, type: "text" }))), {}, true, {
      include: new Set([idFor({ object: "column", table: "t", name })]),
    });
    expect(sql).toMatch(/^-- {3}SELECT count\(\*\) FROM public\.t WHERE U&".*IS NOT NULL;$/m);
    expect(sql.split("\n").filter((l) => l.startsWith("; drop"))).toHaveLength(1);
  });

  test("行レベルセキュリティのある表では、見えない行があることを書く", () => {
    const given = { include: new Set(["column:t.x"]) };
    const now = other(model(table("t", { name: "x", type: "text" })));
    const { sql } = written(model(table("t")), now, { rowSecurity: new Set(["t"]) }, true, given);
    expect(sql).toContain("SET row_security = off;");
    expect(written(model(table("t")), now, {}, true, given).sql).not.toContain("row_security");
  });
});

describe("指定した変更", () => {
  const now = other(
    model(table("t", { name: "x", type: "text" }), table("u", { name: "t_id", type: "integer" })),
    {
      model: {
        ...model(table("t", { name: "x", type: "text" })),
        views: [{ name: "v", sql: ["SELECT 1"], columns: [] }],
      },
    },
  );
  const problems = (mine: Model, ...include: string[]) =>
    problemsOf(planAlter(mine, now, NOTHING, { ...NOTHING_CHOSEN, include: new Set(include) }));

  test("ない id、作れない id は、理由を付けて返す", () => {
    expect(problems(model(table("t")), "column:t.y")).toEqual([
      { id: "column:t.y", reason: expect.stringContaining("ありません"), needs: [] },
    ]);
    expect(problems(model(table("t")), "view:v")).toEqual([
      { id: "view:v", reason: expect.stringContaining("ビュー"), needs: [] },
    ]);
    expect(problems(model(table("t")), "column:t.x")).toEqual([]);
  });

  test("見えないだけかもしれないものは、指定しても SQL にしない", () => {
    const partial = other(model(table("t", { name: "x", type: "text" })), { partial: true });
    const mine = model(table("t", { name: "x", type: "text" }, { name: "y", type: "text" }));
    const plan = planAlter(mine, partial, NOTHING, { ...NOTHING_CHOSEN, include: new Set(["column:t.y"]) });
    expect(plan.included).toEqual([]);
    expect(problemsOf(plan)).toEqual([
      { id: "column:t.y", reason: expect.stringContaining("権限"), needs: [] },
    ]);
  });

  test("何も指定しなくても入る変更を指定しても、同じ SQL になる", () => {
    const mine = model(table("t", { name: "x", type: "text" }, { name: "y", type: "text" }));
    const given = written(mine, now, {}, true, { include: new Set(["column:t.y"]) });
    expect(given.plan.problems).toEqual([]);
    expect(given.sql).toBe(written(mine, now).sql);
  });

  test("ほかの変更が要るときは、足さずに id を返す", () => {
    const uniques = [{ name: "k", columns: ["code"] }];
    const code = { name: "code", type: "integer" };
    const relation = {
      name: "fk",
      parent: { table: "p", columns: ["code"] },
      child: { table: "c", columns: ["code"] },
      childCardinality: "0..n" as const,
    };
    const p = table("p", code);
    const before = other({ ...model({ ...p, uniques }, table("c", code)), relations: [relation] });
    const facts: Facts = {
      ...NOTHING,
      references: [{ child: "c", name: "fk", parent: "p", key: "k" }],
    };
    const plan = (...include: string[]) =>
      planAlter(model(p, table("c", code)), before, facts, { ...NOTHING_CHOSEN, include: new Set(include) });
    expect(problemsOf(plan("unique:p.k"))).toEqual([
      { id: "unique:p.k", reason: expect.any(String), needs: ["relation:c.fk"] },
    ]);
    expect(plan("unique:p.k").included).toEqual([]);
    expect(plan("unique:p.k", "relation:c.fk").problems).toEqual([]);
    expect(plan().omitted.find((o) => o.difference.id === "unique:p.k")?.include).toEqual([
      "unique:p.k",
      "relation:c.fk",
    ]);
  });
});

test("JSON には、SQL、含めた変更の危険、含めるための id が入る。見えない文字は番号になる", () => {
  const mine = model(table("t", { name: "x\u200b", type: "integer" }));
  const now = other(model(table("t", { name: "x\u200b", type: "text" }, { name: "gone", type: "text" })));
  const { plan, sql } = written(mine, now, {}, true, { include: new Set(["column:t.gone"]) });
  const text = safeJson(alterationJson(plan, sql, "shop.kasasagi.json"));
  expect(hasCommands(text)).toBe(false);
  expect(JSON.parse(text)).toMatchObject({
    outputVersion: 1,
    result: "partial",
    theirs: { kind: "database", database: "postgresql", schema: "public" },
    sql,
    included: [
      { id: "column:t.gone", risk: "loses", checks: [{ sql: expect.stringContaining("SELECT count(*)") }] },
    ],
    omitted: [
      { risk: "loses", include: [idFor({ object: "column", table: "t", name: "x\u200b", field: "type" })] },
    ],
    renameCandidates: [],
    notCompared: [],
  });
});

test("名前は、空いてから使う。輪になるものだけ、仮の名前を通る", () => {
  const move = (from: string, to: string) => ({
    id: from,
    object: "table" as const,
    table: to,
    from,
    to,
    slots: ["relation"],
  });
  const shown = (moves: ReturnType<typeof move>[]) =>
    inOrder(moves, (n) => n === "kasasagi_tmp_1").map((m) => `${m.from}>${m.to}`);
  expect(shown([move("a", "b"), move("b", "c")])).toEqual(["b>c", "a>b"]);
  expect(shown([move("a", "b"), move("b", "a")])).toEqual(["a>kasasagi_tmp_2", "b>a", "kasasagi_tmp_2>b"]);
});

test("自動採番の名前は、PostgreSQL と同じところで切る", () => {
  const free = () => false;
  expect(sequenceName("a", "id", free)).toBe("a_id_seq");
  expect(sequenceName("a", "id", (n) => n === "a_id_seq")).toBe("a_id_seq1");
  expect(sequenceName("t".repeat(63), "id", free)).toBe(`${"t".repeat(56)}_id_seq`);
  expect(sequenceName("あ".repeat(21), "id", free)).toBe(`${"あ".repeat(18)}_id_seq`);
});

describe("外部キーの相手の型が変わらないとき", () => {
  const shop = (parent: string, child: string): Model =>
    model(
      {
        ...table("p", { name: "a", type: parent, notNull: true }),
        uniques: [{ name: "p_a_key", columns: ["a"] }],
      },
      table("c", { name: "a", type: child }),
      table("z"),
    );
  const now = shop("integer", "integer");
  now.tables[2]?.columns.push({ name: "x", type: "integer" });
  now.relations.push({
    name: "c_a_fkey",
    parent: { table: "p", columns: ["a"] },
    child: { table: "c", columns: ["a"] },
    childCardinality: "0..n",
  });
  const casts: Facts["casts"] = new Map([[castKey("integer", "numeric"), "i"]]);
  const [gone, x] = ["relation:c.c_a_fkey", "column:z.x"];

  test.each([
    ["column:p.a:type", shop("text", "integer")],
    ["column:c.a:type", shop("integer", "numeric(20,0)")],
  ])("要る外部キーの指定を示し、関係のない指定は通す: %s", (id, mine) => {
    const planned = (...include: string[]) =>
      written(mine, other(now), { casts }, true, { include: new Set(include) }).plan;
    const unrelated = planned(x);
    expect(unrelated.problems).toEqual([]);
    expect(unrelated.included.map((d) => d.id)).toEqual([x]);
    expect(planned(id, x).problems).toMatchObject([{ id, needs: [gone] }]);
    const all = planned(id, gone, x);
    expect([all.problems, all.omitted]).toEqual([[], []]);
  });
  test("何も指定していなくても、要るものをすべて並べて案内する", () => {
    const { plan } = written(shop("text", "integer"), other(now));
    expect(plan.omitted.find((o) => o.difference.id === "column:p.a:type")?.include?.toSorted()).toEqual([
      "column:p.a:type",
      gone,
    ]);
  });
});

describe("自動採番のあるカラムに、デフォルトを付けるとき", () => {
  // 自動採番を外したあとでないと、デフォルトは付けられない
  const x = { name: "x", type: "text" };
  const mine = model(table("t", { name: "v", type: "integer", notNull: true, default: "1" }, x));
  const now = other(
    model(
      table("t", { name: "v", type: "integer", notNull: true, identity: "always" }, { ...x, notNull: true }),
    ),
  );
  const planned = (...include: string[]) => written(mine, now, {}, true, { include: new Set(include) }).plan;

  test("何も指定しなければ、そのテーブルの変更をすべてやめる", () => {
    expect(planned().included).toEqual([]);
    expect(planned().omitted).toHaveLength(3);
  });
  test("自動採番を外すと指定すれば、デフォルトも、ほかの安全な変更も入る", () => {
    const plan = planned("column:t.v:identity");
    expect(problemsOf(plan)).toEqual([]);
    expect(plan.omitted).toEqual([]);
  });
});

test("使っているものがある型の変更では、件数で分からないことを、SELECT 文の下と JSON に書く", () => {
  const mine = model(table("t", { name: "a", type: "integer" }));
  const now = other(model(table("t", { name: "a", type: "text" })));
  const uses: Facts["uses"] = [
    { table: "t", column: "a", kind: "check", name: "a\nDROP TABLE t;" },
    { table: "t", kind: "trigger", name: "g" },
  ];
  const include = new Set(["column:t.a:type"]);
  const { plan, sql, summary } = written(mine, now, { uses }, true, { include });
  const lines = sql.split("\n");
  const at = lines.findIndex((l) => l.startsWith("--   SELECT count(*)"));
  expect(lines[at - 1]).toMatch(/^-- 確かめる\(0 件でも、下の注意が残ります\): /);
  expect(lines[at + 1]).toMatch(/^-- 注意: CHECK 制約 .*が、新しい型で使えるかは、件数では確かめられません/);
  expect(lines[at + 2]).toMatch(/^-- 注意: トリガー g の関数が、新しい型で動くかは/);
  expect(lines.filter((l) => l.startsWith("DROP"))).toEqual([]);
  expect(summary).toContain("件数では確かめられないことも");
  expect(alterationJson(plan, sql, "x")).toMatchObject({
    included: [
      { checks: [{}], notes: [expect.stringContaining("CHECK 制約"), expect.stringContaining("トリガー g")] },
    ],
  });
  // 使っているものがなければ、前と同じ
  const plain = written(mine, now, {}, true, { include });
  expect(plain.sql).toContain("-- 確かめる(0 件ならよい): ");
  expect(plain.sql).not.toContain("注意: CHECK");
});

const EXAMPLES = readdirSync("examples", { recursive: true, encoding: "utf8" }).filter((f) =>
  f.endsWith(".json"),
);

test.each(EXAMPLES)("例のモデルでも、日英で同じ SQL になる: %s", (file) => {
  const example = parseModel(readFileSync(`examples/${file}`, "utf8"));
  let changes = 0;
  for (let seed = 1; seed <= 4; seed++) {
    const { mine, theirs } = scramble(example, random(seed), 6);
    for (const [to, from] of [
      [mine, theirs],
      [theirs, mine],
    ] as const) {
      const first = planAlter(to, other(from), NOTHING, NOTHING_CHOSEN);
      const include = new Set(first.omitted.flatMap((o) => o.include ?? []));
      const renames = renamesFrom(first.candidates, to, from);
      for (const choices of [
        NOTHING_CHOSEN,
        { ...NOTHING_CHOSEN, include },
        { ...NOTHING_CHOSEN, renames },
      ]) {
        const plan = planAlter(to, other(from), NOTHING, choices);
        // 同じことは、書く関数の中で確かめる
        for (const transaction of [true, false])
          alterationJson(plan, writeAlteration(plan, { transaction }).sql, file);
        changes += plan.included.length;
      }
    }
  }
  expect(changes).toBeGreaterThan(20);
});
