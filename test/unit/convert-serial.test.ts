// MySQL と MariaDB の serial のカラムには、書かなくても DB がユニーク制約を付ける。
// serial のない DB への下書きでは、それを制約として書き足す。
import { describe, expect, test } from "vitest";
import { serializeModel } from "../../src/core/file.ts";
import type { Column, Database, Model } from "../../src/core/model.ts";
import {
  ADDED,
  KEPT,
  LONG_NAMES,
  mysqlModel,
  numbered,
  referring,
  toSerial,
} from "../convert-serial-samples.ts";
import { checkDesign, convertModel } from "../texts.ts";

const FAMILY = ["mysql", "mariadb"] as const;
const TARGETS = ["postgresql", "sqlite"] as const;
const PAIRS = FAMILY.flatMap((from) => TARGETS.map((to) => [from, to] as const));
const NOTE = (from: Database) =>
  `serial のカラムには ${from === "mysql" ? "MySQL" : "MariaDB"} が自動でユニーク制約を付けるので、下書きに書き足しました`;
const errors = (m: Model) =>
  checkDesign(m)
    .filter((i) => i.severity === "error")
    .map((i) => i.message);
const table = (m: Model, name: string) => m.tables.find((t) => t.name === name);

describe.each(PAIRS)("%s → %s", (from, to) => {
  const convert = (m: Model) => convertModel({ ...m, database: from }, to);

  test.each(ADDED)("serial のユニーク制約を書き足す: %s", (_title, source, parent, column, name) => {
    const before = serializeModel(source);
    const { model, notes } = convert(source);
    const written = table(source, parent)?.uniques ?? [];
    expect(table(model, parent)?.uniques).toEqual([...written, { name, columns: [column] }]);
    expect(errors(model)).toEqual([]);
    expect(notes.filter((n) => n.status === "stuck")).toEqual([]);
    expect(notes.filter((n) => n.message === NOTE(from))).toEqual([
      { status: "fixed", target: `${parent}.${column}`, message: NOTE(from) },
    ]);
    // 足すのは、そのテーブルだけ。元の設計は変えない
    for (const t of model.tables)
      if (t.name !== parent) expect(t.uniques).toEqual(table(source, t.name)?.uniques);
    expect(serializeModel(source)).toBe(before);
  });

  test.each(KEPT)("そのカラムだけのキーがあれば、書き足さない: %s", (_title, source) => {
    const { model, notes } = convert(source);
    const t = table(model, "p");
    expect([t?.uniques, t?.indexes]).toEqual([source.tables[0]?.uniques, source.tables[0]?.indexes]);
    expect(errors(model)).toEqual([]);
    expect(notes.map((n) => n.message)).not.toContain(NOTE(from));
  });

  test("自動採番のカラムには、書き足さない", () => {
    const id: Column = { name: "no", type: "bigint unsigned", notNull: true, identity: "byDefault" };
    const index = { indexes: [{ name: "i", columns: [{ name: "no" }] }] };
    const { model, notes } = convert(mysqlModel([numbered("p", { columns: [id], ...index })]));
    expect(table(model, "p")?.uniques).toBeUndefined();
    expect(notes.map((n) => n.message)).not.toContain(NOTE(from));
  });

  test("書いてある名前を先に使い、書き足す名前のほうを変える", () => {
    const own = { uniques: [{ name: "p_no_key", columns: ["id"] }] };
    const { model, notes } = convert(mysqlModel([numbered("p"), numbered("z", own)]));
    expect(model.tables.map((t) => t.uniques?.map((u) => u.name))).toEqual([
      ["p_no_key_2"],
      ["p_no_key", "z_no_key"],
    ]);
    expect(notes.filter((n) => n.message.startsWith("重複する"))).toEqual([]);
  });

  test("テーブルの並びが変わっても、同じ結果になる", () => {
    // どちらも a_b_no_key になる
    const tables = [numbered("a", {}, "b_no"), numbered("a_b"), referring("c")];
    const relations = [toSerial("c", "a_b"), toSerial("c", "a", "b_no", "fk2")];
    const text = (m: Model) => {
      const { model, notes } = convert(m);
      return `${serializeModel(model)}${JSON.stringify(notes)}`;
    };
    const wanted = text(mysqlModel(tables, relations));
    expect(text(mysqlModel(tables.toReversed(), relations.toReversed()))).toBe(wanted);
    expect(wanted).toContain("a_b_no_key_2");
  });
});

test.each(LONG_NAMES)("PostgreSQL では、上限に収まる名前を付ける: %s", (_title, source, added) => {
  const { model } = convertModel(source, "postgresql");
  const names = model.tables.flatMap((t) => (t.uniques ?? []).map((u) => [t.name, u.name]));
  expect(names.sort()).toEqual(added);
  expect(errors(model)).toEqual([]);
});

test("MySQL と MariaDB の間では、serial のまま残り、書き足さない", () => {
  for (const [from, to] of [FAMILY, FAMILY.toReversed()] as [Database, Database][])
    for (const [title, source] of [...ADDED, ...KEPT]) {
      const { model, notes } = convertModel({ ...source, database: from }, to);
      expect(serializeModel(model), title).toBe(serializeModel({ ...source, database: to }));
      // ビューの SELECT 文は、いつも確認が要る
      expect(
        notes.filter((n) => !n.message.startsWith("SELECT 文")),
        title,
      ).toEqual([]);
    }
});

test("BigQuery には、ユニーク制約がないので、書き足さず、書き足したとも知らせない", () => {
  for (const from of FAMILY) {
    const { model, notes } = convertModel({ ...mysqlModel([numbered("p")]), database: from }, "bigquery");
    expect(table(model, "p")?.uniques, from).toBeUndefined();
    expect(
      notes.map((n) => n.message),
      from,
    ).not.toContain(NOTE(from));
  }
});

test("PostgreSQL の serial は、ユニーク制約が付かないので、書き足さない", () => {
  const source: Model = { ...mysqlModel([numbered("p")]), database: "postgresql" };
  for (const to of ["mysql", "mariadb", "sqlite"] as const)
    expect(convertModel(source, to).model.tables[0]?.uniques, to).toBeUndefined();
});
