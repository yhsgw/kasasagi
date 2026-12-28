import { expect, test } from "vitest";
import * as changes from "../../src/core/changes.ts";
import * as edit from "../../src/core/edit.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { say, sayAll } from "../texts.ts";

const lostByRemoval = (before: Model, after: Model) => sayAll(changes.lostByRemoval(before, after));
const describeChange = (from: Model, to: Model) => {
  const change = changes.describeChange(from, to);
  return { ...change, text: say(change.text) };
};

function sample(): Model {
  let m = emptyModel("t");
  for (const [i, name] of ["members", "orders", "logs"].entries()) {
    m = edit.renameTable(edit.addTable(m, { x: i * 300, y: 0 }).model, "table_1", name);
  }
  m = edit.updateTable(m, "members", { logicalName: "会員" });
  const pairs = [{ parent: "id", child: "member_id", create: true }];
  m = edit.addRelation(m, { parent: "members", child: "orders", pairs }).model;
  return edit.putIndex(m, "orders", 0, { name: "orders_i", columns: [{ name: "member_id" }] });
}

test("変わったテーブルを、名前と一緒に示す", () => {
  const m = sample();
  const changed = edit.updateColumn(m, "members", "id", { comment: "x" });
  expect(describeChange(changed, m)).toEqual({ tables: ["members"], relations: [], text: "会員" });
  expect(describeChange(edit.moveTables(m, { logs: { x: 1, y: 2 } }), m).tables).toEqual(["logs"]);
  const two = edit.moveTables(m, { logs: { x: 1, y: 2 }, orders: { x: 3, y: 4 } });
  expect(describeChange(two, m)).toMatchObject({ tables: ["orders", "logs"], text: "2 テーブル" });
});

test("追加と削除は、もとの編集の名前で示す", () => {
  const m = sample();
  const added = edit.addTable(m, { x: 0, y: 0 }).model;
  expect(describeChange(added, m)).toMatchObject({ tables: [], text: "table_1 の追加" });
  const deleted = edit.deleteTable(m, "members");
  expect(describeChange(deleted, m)).toMatchObject({ tables: ["members"], text: "会員 の削除" });
});

test("改名は、名前が変わった 1 つのテーブルとして示す", () => {
  const m = sample();
  const renamed = edit.renameTable(m, "members", "clients");
  expect(describeChange(renamed, m)).toMatchObject({ tables: ["members"], text: "会員" });
  // 親のカラムの改名で書き換わるリレーションは、相手のテーブルの変更とはみなさない
  expect(describeChange(edit.renameColumn(m, "members", "id", "no"), m).tables).toEqual(["members"]);
});

test("リレーション、型ドメイン、モデルの設定だけの変更", () => {
  const m = sample();
  const key = JSON.stringify(["orders", "orders_member_id_fkey"]);
  const cascade = edit.updateRelation(m, key, { onDelete: "cascade" }).model;
  expect(describeChange(cascade, m)).toEqual({
    tables: [],
    relations: [key],
    text: "リレーション orders_member_id_fkey",
  });
  expect(describeChange(edit.addDomain(m, { name: "金額", type: "integer" }), m).text).toBe("型ドメイン");
  expect(describeChange(edit.updateModelInfo(m, { name: "x" }), m).text).toBe("モデルの設定");
});

test("削除で一緒に消えたものを数える", () => {
  const m = sample();
  expect(lostByRemoval(m, edit.deleteColumn(m, "orders", "member_id"))).toBe(
    "リレーション 1 本、インデックス 1 個",
  );
  expect(lostByRemoval(m, edit.deleteTable(m, "members"))).toBe("リレーション 1 本");
  // 消したテーブルの中にあったインデックスは数えない
  expect(lostByRemoval(m, edit.deleteTable(m, "orders"))).toBe("リレーション 1 本");
  expect(lostByRemoval(m, edit.deleteTable(m, "logs"))).toBeUndefined();
});
