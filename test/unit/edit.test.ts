import { describe, expect, test } from "vitest";
import * as edit from "../../src/core/edit.ts";
import { integrityIssues, parseModel, serializeModel } from "../../src/core/file.ts";
import { record, redo, startHistory, undo } from "../../src/core/history.ts";
import { emptyModel, type Model, parentCardinality, relationKey } from "../../src/core/model.ts";
import { generateModel } from "../generate.ts";

const table = (m: Model, name: string) => edit.findTable(m, name);

/** 注文と注文明細。明細は複合主キーで、注文を参照する */
function sample(): Model {
  const m = emptyModel("t");
  m.domains.push({ name: "金額", type: "numeric(12,0)" });
  m.tables.push(
    {
      name: "orders",
      columns: [
        { name: "id", logicalName: "注文ID", type: "bigint", notNull: true },
        { name: "parent_id", type: "bigint" },
        { name: "total", domain: "金額" },
      ],
      primaryKey: { columns: ["id"] },
      uniques: [{ name: "orders_u", columns: ["id", "total"] }],
      indexes: [{ name: "orders_i", columns: [{ name: "total", order: "desc" }] }],
    },
    {
      name: "lines",
      columns: [
        { name: "order_id", type: "bigint", notNull: true },
        { name: "no", type: "integer", notNull: true },
      ],
      primaryKey: { columns: ["order_id", "no"] },
    },
  );
  m.relations.push(
    {
      name: "lines_fk",
      parent: { table: "orders", columns: ["id"] },
      child: { table: "lines", columns: ["order_id"] },
      childCardinality: "1..n",
    },
    {
      name: "self_fk",
      parent: { table: "orders", columns: ["id"] },
      child: { table: "orders", columns: ["parent_id"] },
      childCardinality: "0..n",
    },
  );
  m.layout = { orders: { x: 0, y: 0 }, lines: { x: 300, y: 0 } };
  return m;
}

describe("改名と削除で、参照が切れない", () => {
  test("テーブルの改名は、リレーション(自己参照も)と配置に及ぶ", () => {
    const before = sample();
    const copy = structuredClone(before);
    const m = edit.renameTable(before, "orders", "注文");
    expect(m.relations.map((r) => [r.parent.table, r.child.table])).toEqual([
      ["注文", "lines"],
      ["注文", "注文"],
    ]);
    expect(Object.keys(m.layout)).toEqual(["注文", "lines"]);
    expect(integrityIssues(m)).toEqual([]);
    expect(before).toEqual(copy);
  });

  test("カラムの改名は、主キー、制約、索引、リレーションに及ぶ", () => {
    let m = edit.renameColumn(sample(), "orders", "id", "order_no");
    m = edit.renameColumn(m, "orders", "total", "amount");
    expect(table(m, "orders").primaryKey?.columns).toEqual(["order_no"]);
    expect(table(m, "orders").uniques?.[0]?.columns).toEqual(["order_no", "amount"]);
    expect(table(m, "orders").indexes?.[0]?.columns).toEqual([{ name: "amount", order: "desc" }]);
    expect(m.relations.map((r) => r.parent.columns)).toEqual([["order_no"], ["order_no"]]);
    expect(integrityIssues(m)).toEqual([]);
  });

  test("カラムの削除は、それを使う制約、索引、リレーションも消す。主キーは残りを残す", () => {
    let m = edit.deleteColumn(sample(), "orders", "total");
    expect(table(m, "orders").uniques).toBeUndefined();
    expect(table(m, "orders").indexes).toBeUndefined();
    expect(m.relations).toHaveLength(2);
    m = edit.deleteColumn(m, "lines", "order_id");
    expect(table(m, "lines").primaryKey?.columns).toEqual(["no"]);
    expect(m.relations.map((r) => r.name)).toEqual(["self_fk"]);
    m = edit.deleteColumn(m, "orders", "id");
    expect(table(m, "orders").primaryKey).toBeUndefined();
    expect(m.relations).toEqual([]);
    expect(integrityIssues(m)).toEqual([]);
  });

  test("テーブルの削除", () => {
    const m = edit.deleteTable(sample(), "orders");
    expect(m.relations).toEqual([]);
    expect(m.layout).toEqual({ lines: { x: 300, y: 0 } });
  });

  test("型ドメインの改名と削除", () => {
    let m = edit.updateDomain(sample(), "金額", { name: "円", type: "numeric(14,0)" });
    expect(table(m, "orders").columns[2]?.domain).toBe("円");
    m = edit.deleteDomain(m, "円");
    expect(table(m, "orders").columns[2]).toMatchObject({ type: "numeric(14,0)", domain: undefined });
    expect(integrityIssues(m)).toEqual([]);
  });
});

describe("カラム", () => {
  test("型と型ドメインは、後から選んだほうだけが残る。ドメインを外すと元の型になる", () => {
    let m = edit.updateColumn(sample(), "orders", "id", { domain: "金額" });
    expect(table(m, "orders").columns[0]).toMatchObject({ type: undefined, domain: "金額" });
    m = edit.updateColumn(m, "orders", "id", { domain: undefined });
    expect(table(m, "orders").columns[0]).toMatchObject({ type: "numeric(12,0)", domain: undefined });
    m = edit.updateColumn(m, "orders", "total", { type: "integer" });
    expect(table(m, "orders").columns[2]).toMatchObject({ type: "integer", domain: undefined });
    expect(integrityIssues(m)).toEqual([]);
  });

  test("主キーにすると必須になる。外しても必須のまま", () => {
    let m = edit.setPrimaryKey(sample(), "orders", "total", true);
    expect(table(m, "orders").primaryKey?.columns).toEqual(["id", "total"]);
    expect(table(m, "orders").columns[2]?.notNull).toBe(true);
    m = edit.setPrimaryKey(m, "orders", "id", false);
    m = edit.setPrimaryKey(m, "orders", "total", false);
    expect(table(m, "orders").primaryKey).toBeUndefined();
  });

  test("並べ替え。端では何も起きない", () => {
    const names = (m: Model) => table(m, "orders").columns.map((c) => c.name);
    const m = edit.moveColumn(sample(), "orders", "total", -1);
    expect(names(m)).toEqual(["id", "total", "parent_id"]);
    expect(names(edit.moveColumn(m, "orders", "id", -1))).toEqual(names(m));
    expect(names(edit.moveColumn(m, "orders", "parent_id", 1))).toEqual(names(m));
  });

  test("重複する名前、使えない名前と型を断る", () => {
    expect(() => edit.renameColumn(sample(), "orders", "id", "total")).toThrow(/すでにあります/);
    expect(() => edit.renameTable(sample(), "orders", "lines")).toThrow(/すでにあります/);
    expect(() => edit.renameTable(sample(), "orders", "")).toThrow(/入力してください/);
    expect(() => edit.updateColumn(sample(), "orders", "id", { type: "int;" })).toThrow(/使えない文字/);
    expect(() => edit.addDomain(sample(), { name: "金額", type: "int" })).toThrow(/すでにあります/);
  });
});

describe("制約と索引", () => {
  test("追加、変更、削除", () => {
    let m = edit.putIndex(sample(), "lines", 0, { name: "lines_i", columns: [{ name: "no" }] });
    m = edit.putIndex(m, "lines", 0, { name: "lines_i", unique: true, columns: [{ name: "no" }] });
    expect(table(m, "lines").indexes).toEqual([{ name: "lines_i", unique: true, columns: [{ name: "no" }] }]);
    m = edit.putIndex(m, "lines", 0, undefined);
    expect(table(m, "lines").indexes).toBeUndefined();
  });
  test("他のテーブルや索引と同じ名前、空の列を断る", () => {
    const col = ["no"];
    expect(() => edit.putUnique(sample(), "lines", 0, { name: "orders_i", columns: col })).toThrow(/すでに/);
    expect(() => edit.putUnique(sample(), "lines", 0, { name: "orders", columns: col })).toThrow(/すでに/);
    expect(() => edit.putUnique(sample(), "lines", 0, { name: "u", columns: [] })).toThrow(/1 つ以上/);
    expect(() => edit.putUnique(sample(), "lines", 0, { name: "u", columns: ["no", "no"] })).toThrow(/2 回/);
  });
});

describe("リレーション", () => {
  test("子に外部キーのカラムを作れる。serial は元の整数型にする", () => {
    let m = edit.updateColumn(sample(), "orders", "id", { type: "bigserial" });
    const added = edit.addTable(m, { x: 0, y: 0 });
    const result = edit.addRelation(added.model, {
      parent: "orders",
      child: added.name,
      pairs: [{ parent: "id", child: "order_id", create: true }],
    });
    m = result.model;
    expect(table(m, added.name).columns.at(-1)).toMatchObject({
      name: "order_id",
      logicalName: "注文ID",
      type: "bigint",
      notNull: true,
    });
    const r = m.relations.find((x) => relationKey(x) === result.key);
    expect(r?.name).toBe("table_1_order_id_fkey");
    expect(r && parentCardinality(m, r)).toBe("1");
    expect(integrityIssues(m)).toEqual([]);
  });

  test("自己参照で作るカラムは必須にしない(最初の 1 件を登録できなくなるため)", () => {
    const { model } = edit.addRelation(sample(), {
      parent: "orders",
      child: "orders",
      pairs: [{ parent: "id", child: "origin_id", create: true }],
    });
    expect(table(model, "orders").columns.at(-1)?.notNull).toBeUndefined();
  });

  test("同じ対応をもう一度作っても、名前は重ならない", () => {
    const input = { parent: "orders", child: "lines", pairs: [{ parent: "id", child: "order_id" }] };
    const once = edit.addRelation(sample(), input).model;
    const twice = edit.addRelation(once, input).model;
    expect(twice.relations.slice(-2).map((r) => r.name)).toEqual([
      "lines_order_id_fkey",
      "lines_order_id_fkey_2",
    ]);
  });

  test("外部キーのカラム名の案", () => {
    expect(edit.foreignKeyColumnName("customers", "id")).toBe("customer_id");
    expect(edit.foreignKeyColumnName("address", "id")).toBe("address_id");
    expect(edit.foreignKeyColumnName("users", "user_no")).toBe("user_no");
  });

  test("属性の変更と削除", () => {
    const key = relationKey(sample().relations[0] as Model["relations"][number]);
    const { model, key: next } = edit.updateRelation(sample(), key, { name: "fk2", onDelete: "cascade" });
    expect(model.relations[0]).toMatchObject({ name: "fk2", onDelete: "cascade" });
    expect(edit.deleteRelation(model, next).relations).toHaveLength(1);
  });
});

test("でたらめな順に編集しても、保存して開き直せる", () => {
  let m = generateModel(12);
  let seed = 7;
  const pick = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  for (let i = 0; i < 600; i++) {
    const names = m.tables.map((t) => t.name);
    const name = names[pick(names.length)] as string;
    const columns = table(m, name).columns.map((c) => c.name);
    const column = columns[pick(Math.max(columns.length, 1))];
    switch (pick(9)) {
      case 0:
        m = edit.addTable(m, { x: i * 1.5, y: 0 }).model;
        break;
      case 1:
        m = edit.renameTable(m, name, `t${i}`);
        break;
      case 2:
        if (names.length > 3) m = edit.deleteTable(m, name);
        break;
      case 3:
        if (column) m = edit.deleteColumn(m, name, column);
        break;
      case 4:
        if (column) m = edit.renameColumn(m, name, column, `c${i}`);
        break;
      case 5:
        if (column) m = edit.setPrimaryKey(m, name, column, pick(2) === 0);
        break;
      case 6:
        m = edit.addColumn(m, name);
        break;
      case 7:
        if (column) m = edit.moveColumn(m, name, column, 1);
        break;
      default:
        if (column) {
          m = edit.addRelation(m, {
            parent: name,
            child: names[0] as string,
            pairs: [{ parent: column, child: `fk${i}`, create: true }],
          }).model;
        }
    }
  }
  const text = serializeModel(m);
  expect(serializeModel(parseModel(text))).toBe(text);
});

test("元に戻す・やり直し", () => {
  let h = startHistory(1);
  h = record(record(h, 2), 3);
  expect(record(h, 3)).toBe(h);
  h = undo(undo(h));
  expect(h.present).toBe(1);
  expect(undo(h)).toBe(h);
  h = redo(h);
  expect(h.present).toBe(2);
  h = record(h, 9);
  expect(redo(h)).toBe(h);
  // まとめた編集は、1 回で戻る
  h = record(record(h, 10), 11, true);
  expect(undo(h).present).toBe(9);
});

test("DB の種類は、何も作っていないときだけ選び直せる", () => {
  const model = edit.chooseDatabase(emptyModel("x"), "mysql");
  expect(model).toEqual(emptyModel("x", "mysql"));
  expect(edit.chooseDatabase(model, "postgresql")).toEqual(emptyModel("x"));
  const added = edit.addTable(model, { x: 0, y: 0 }).model;
  expect(added.tables[0]?.columns[0]).toEqual({
    name: "id",
    type: "bigint",
    notNull: true,
    identity: "byDefault",
  });
  expect(() => edit.chooseDatabase(added, "postgresql")).toThrow(/DB の種類/);
});
