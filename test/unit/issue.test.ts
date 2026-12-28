// 設計の誤りの符号と文が、1 対 1 になることを確かめる。変更用の SQL は、符号で同じ誤りかを見分ける。
import { expect, test } from "vitest";
import { identityOf } from "../../src/core/alter/plan.ts";
import * as dialects from "../../src/core/dialects/index.ts";
import { writeIssue } from "../../src/core/issue.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { brokenModel } from "../broken.ts";
import { checkDesign, say } from "../texts.ts";
import { REJECTED_MATERIALIZED, REJECTED_VIEWS, shopTables } from "../view-samples.ts";

/** 文にしたものも添える */
const findIssues = (model: Model) =>
  dialects.findIssues(model).map((issue) => ({ ...issue, message: writeIssue(issue, "ja").message }));

const parent = { name: "長い名前".repeat(6), columns: [{ name: "id", type: "integer", notNull: true }] };
const DEFAULTS = ["(1", "1; select 2", "1 -- x", "'a", "/* a", "\\", "/* a */", "\u0001"];

const MODELS: Model[] = [
  brokenModel(),
  { ...emptyModel("x"), schema: "pg_x" },
  ...[...REJECTED_VIEWS, ...REJECTED_MATERIALIZED].map(([, views]) => ({ ...shopTables(), views })),
  ...DEFAULTS.map((text) => ({
    ...emptyModel("x"),
    tables: [{ ...parent, columns: [{ name: "id", type: "text", default: text }] }],
  })),
  // テーブルとリレーションの名前が、同じで長い
  {
    ...emptyModel("x"),
    tables: [{ ...parent, primaryKey: { columns: ["id"] } }],
    relations: [
      {
        name: parent.name,
        child: { table: parent.name, columns: ["id"] },
        parent: { table: parent.name, columns: ["id"] },
        childCardinality: "0..n",
      },
    ],
  },
];

test("PostgreSQL の誤りは、文が違えば符号も違い、文が同じなら符号も同じ", () => {
  const texts = new Map<string, string>();
  const identities = new Map<string, string>();
  for (const issue of MODELS.flatMap(findIssues)) {
    expect(issue.id, issue.message).toBeDefined();
    const identity = identityOf(issue);
    expect(texts.get(identity) ?? issue.message).toBe(issue.message);
    expect(identities.get(issue.message) ?? identity).toBe(identity);
    texts.set(identity, issue.message);
    identities.set(issue.message, identity);
  }
  expect(texts.size).toBeGreaterThan(50);
});

test("場所と本文をつなぐと、画面とコマンドに出す文になる。その結果に、符号は入れない", () => {
  for (const model of MODELS) {
    const found = findIssues(model);
    expect(found.map((i) => [...i.path, say(i.text)].join(": "))).toEqual(found.map((i) => i.message));
    for (const issue of checkDesign(model))
      expect(["severity", "message", "table", "relation"]).toEqual(
        expect.arrayContaining(Object.keys(issue)),
      );
  }
});
