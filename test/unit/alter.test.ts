// 変更を選び、SQL と要約にするところ。DB の代わりに、読んだ結果を手で作る。
import { describe, expect, test } from "vitest";
import type { Facts } from "../../src/core/alter/facts.ts";
import { planAlter } from "../../src/core/alter/plan.ts";
import { writeAlteration } from "../../src/core/alter/write.ts";
import type { Other } from "../../src/core/compare/evaluate.ts";
import { hasCommands } from "../../src/core/compare/safe-text.ts";
import { emptyModel, type Model, type Table } from "../../src/core/model.ts";

const NOTHING: Facts = {
  names: new Set(),
  linked: new Map(),
  replicaIndex: new Set(),
  unusableKeys: new Map(),
  unlogged: new Set(),
  looseCollations: new Map(),
  uses: [],
  sequences: [],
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
const written = (mine: Model, now: Other, facts: Partial<Facts> = {}, transaction = true) => {
  const plan = planAlter(mine, now, { ...NOTHING, ...facts });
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
      expect(text).toContain("RENAME");
      expect(text).toContain("足す文を自分で流すと、次からは候補になりません");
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
  expect(plan.omitted[0]?.reason).toContain("権限が足りず");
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
  const uses = [{ table: "t", kind: "トリガー" as const, name: "g" }];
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
