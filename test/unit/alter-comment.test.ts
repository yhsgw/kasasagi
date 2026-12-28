// SQL のコメントに入る訳と名前が、コメントの外に出て、SQL として動かないことを確かめる。
import { expect, test, vi } from "vitest";
import type { Facts } from "../../src/core/alter/facts.ts";
import { NOTHING_CHOSEN, planAlter } from "../../src/core/alter/plan.ts";
import { stepsOf } from "../../src/core/alter/steps.ts";
import { alterationJson, comment, writeAlteration } from "../../src/core/alter/write.ts";
import type { Other } from "../../src/core/compare/evaluate.ts";
import { hasCommands } from "../../src/core/compare/safe-text.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { withoutComments } from "../sql-comments.ts";

const { EVIL, spoil } = vi.hoisted(() => {
  const EVIL = "\n; DROP TABLE evil; */ /* \r\n\u2028\u2029\u0085\v\f\0$$ ' \" \u001b[2J\n::error::x";
  /** 訳のファイルのすべての文を、終わりに命令の付いたものに置き換える */
  const spoil = async (original: () => Promise<Record<string, Record<string, unknown>>>, name: string) => {
    const texts = Object.entries((await original())[name] ?? {}).map(([key, text]) => [
      key,
      typeof text === "string"
        ? text + EVIL
        : Object.fromEntries(Object.entries(text as object).map(([form, t]) => [form, t + EVIL])),
    ]);
    return { [name]: Object.fromEntries(texts) };
  };
  return { EVIL, spoil };
});
vi.mock("../../src/i18n/ja.ts", (original) => spoil(original as never, "ja"));
vi.mock("../../src/i18n/en.ts", (original) => spoil(original as never, "en"));

/** DB の名前には、番号 0 の文字だけは入らない */
const ODD = EVIL.replace("\0", "");
const name = `a${ODD}`;
const model = (type: string, ...more: Model["tables"]): Model => ({
  ...emptyModel(`shop${ODD}`),
  tables: [
    {
      name,
      columns: [
        { name: "id", type: "integer", notNull: true },
        { name: `c${ODD}`, type },
      ],
      primaryKey: { columns: ["id"] },
    },
    ...more,
  ],
});
const now: Other = {
  model: model("text", { name: `gone${ODD}`, columns: [{ name: `x${ODD}`, type: "integer" }] }),
  skipped: [{ kind: "view", table: `v${ODD}`, name: `v${ODD}`, detail: ODD }] as never,
  theirs: { kind: "database", database: "postgresql", schema: `s${ODD}` },
};
const facts: Facts = {
  names: new Set([name]),
  linked: new Map(),
  replicaIndex: new Set(),
  unusableKeys: new Map(),
  unlogged: new Set(),
  looseCollations: new Map(),
  uses: [{ table: name, column: `c${ODD}`, kind: "function", name: `f${ODD}` }],
  collatedIndexes: [],
  sequences: [],
  fallout: [{ table: `gone${ODD}`, fate: "goes", kind: "trigger", name: `t${ODD}` }],
  owners: new Map(),
  constraints: new Map(),
  references: [],
  privileges: [],
  rowSecurity: new Set([name]),
  casts: new Map(),
};

test("コメントは、どんな文字が入っていても 1 行に収まる", () => {
  expect(comment(EVIL)).toMatch(/^-- [^\p{Cc}\p{Zl}\p{Zp}]*$/u);
  expect(withoutComments(comment(EVIL))).toBe("");
});

test.each(LANGUAGES)("訳と名前に改行や */ が入っていても、SQL として動くのは手順の文だけ: %s", (language) => {
  const mine = model("integer", { name: `new${ODD}`, columns: [{ name: "id", type: "integer" }] });
  const first = planAlter(mine, { ...now, skipped: [] }, facts, NOTHING_CHOSEN);
  const include = new Set(first.omitted.flatMap((o) => o.include ?? []));
  expect(include.size).toBeGreaterThan(0);
  const plans = [first, planAlter(mine, { ...now, skipped: [] }, facts, { ...NOTHING_CHOSEN, include })];
  expect(plans[1]?.problems).toEqual([]);
  for (const plan of plans) {
    const { sql, summary } = writeAlteration(plan, { transaction: true, guide: `x${EVIL}`, language });
    expect(sql).toContain("DROP TABLE evil");
    const steps = ["BEGIN;", ...stepsOf(plan, true).flatMap((s) => s.sql), "COMMIT;"].join("\n");
    expect(withoutComments(sql)).toBe(withoutComments(steps));
    expect(hasCommands(summary)).toBe(false);
    expect(JSON.stringify(alterationJson(plan, sql, "x", language))).toContain("DROP TABLE evil");
  }
});
