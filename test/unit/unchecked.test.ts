// 反映したほかの変更のうち、まだ確認していないものと、選んで戻す操作。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { adopt } from "../../src/core/compare/adopt.ts";
import { choose, type Plan, planOf } from "../../src/core/compare/choose.ts";
import { compareWith, judge, type Other } from "../../src/core/compare/evaluate.ts";
import { follow, renamesBetween, startLineage } from "../../src/core/compare/lineage.ts";
import { marksOf } from "../../src/core/compare/listing.ts";
import { type Pairing, pairingsOf, renamesFrom } from "../../src/core/compare/renames.ts";
import { deleteItem, moveTables, renameTable, updateColumn, updateTable } from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { fillLayout } from "../../src/core/layout.ts";
import type { Model, Table } from "../../src/core/model.ts";
import {
  addUnchecked,
  bring,
  describeOutside,
  placeReturned,
  type Remaining,
  remainingOf,
  returnMoved,
  type Unchecked,
} from "../../src/core/outside.ts";
import { translator } from "../../src/i18n/message.ts";

const shop = startLineage(fillLayout(parseModel(readFileSync("examples/shop.kasasagi.json", "utf8"))));
const read = (m: Model) => parseModel(serializeModel(m));

/** 画面と同じ順に、ほかの変更の反映と、人の編集を重ねる */
class Screen {
  present: Model = shop;
  unchecked: Unchecked | undefined;
  outside(change: (m: Model) => Model): this {
    const [before, earlier] = [this.present, this.remaining && this.unchecked];
    const next = bring(before, before, read(change(before))).present;
    this.present = next === before ? before : follow(before, () => next);
    this.unchecked = addUnchecked(earlier, before, this.present);
    return this;
  }
  edit(change: (m: Model) => Model): this {
    if (!this.remaining) this.unchecked = undefined;
    this.present = follow(this.present, change);
    return this;
  }
  get remaining(): Remaining | undefined {
    return this.unchecked && remainingOf(this.unchecked, this.present);
  }
  get said(): string[] {
    const left = this.remaining;
    return left ? describeOutside(left.change, left.moved).map((text) => translator("ja").say(text)) : [];
  }
  plan(...pairs: Pairing[]): Plan {
    const base = this.unchecked?.base as Model;
    const other: Other = { model: base, skipped: [], theirs: { kind: "checked", database: "postgresql" } };
    const known = pairingsOf(renamesBetween(this.present, base));
    const renames = renamesFrom([...known, ...pairs], this.present, base);
    const found = compareWith(this.present, other, renames);
    const report = judge({
      mine: this.present,
      file: "",
      other,
      renames,
      found,
      recorded: new Set(),
      matched: new Set(),
      reviewedFile: "",
      ignore: [],
    });
    return planOf(this.present, other, renames, found, report);
  }
  revert(wanted: (id: string) => boolean, ...pairs: Pairing[]): this {
    const plan = this.plan(...pairs);
    const ids = choose(plan, new Set(), [...plan.differences.keys()].filter(wanted));
    expect(ids.size).toBeGreaterThan(0);
    return this.edit((m) => adopt(plan, m, ids, (x) => placeReturned(x, plan.other.model)).model);
  }
}
const all = () => true;
const design = (m: Model) => ({
  ...read(m),
  tables: Object.fromEntries(read(m).tables.map((t) => [t.name, t])),
});
const tableOf = (m: Model, name: string) => m.tables.find((t) => t.name === name) as Table;
const labels = (m: Model, name: string) => tableOf(m, name).columns.map((c) => c.logicalName);

describe("確認していない変更", () => {
  test("続けて反映しても、別の編集をしても、もとにする内容は変わらない", () => {
    const s = new Screen()
      .outside((m) => updateTable(m, "orders", { logicalName: "受注" }))
      .edit((m) => updateTable(m, "customers", { comment: "人の編集" }))
      .outside((m) => updateTable(m, "orders", { comment: "x" }));
    expect(s.unchecked?.base).toBe(shop);
    // 人だけが編集した顧客は、ほかの変更として知らせない
    expect(s.said).toEqual(["変更: 受注"]);
  });

  test("ほかの変更でも戻す操作でも、違いがなくなれば何も残らない", () => {
    const comment = (text: string) => (m: Model) => updateTable(m, "orders", { comment: text });
    expect(new Screen().outside(comment("x")).outside(() => shop).remaining).toBeUndefined();
    expect(new Screen().outside(comment("x")).revert(all).remaining).toBeUndefined();
    // そのあとの変更は、そのときの内容をもとにする
    const s = new Screen().outside(comment("x")).revert(all);
    const before = s.edit((m) => updateTable(m, "customers", { comment: "人の編集" })).present;
    expect(s.outside(comment("y")).unchecked?.base).toBe(before);
  });

  test("図の印は、追加を文字で示し、一覧と同じ数を付ける", () => {
    const s = new Screen().outside((m) => ({
      ...updateTable(m, "orders", { logicalName: "受注", comment: "x" }),
      tables: [
        ...updateTable(m, "orders", { logicalName: "受注", comment: "x" }).tables,
        { name: "coupons", columns: [{ name: "id", type: "bigint" }] },
      ],
    }));
    const { found, other } = s.plan();
    const marks = marksOf({ differences: found.differences, theirs: other.theirs } as never, s.present);
    const text = (name: string) => translator("ja").say(marks.get(name)?.text ?? "");
    expect([text("orders"), text("coupons"), text("customers")]).toEqual(["違い 1", "追加", ""]);
  });
});

describe("選んで戻す", () => {
  test("初めは何も選んでいない", () => {
    const s = new Screen().outside((m) => updateTable(m, "orders", { logicalName: "受注" }));
    expect(s.plan().initial.size).toBe(0);
  });

  test("消えたテーブルを、前の位置とリレーションごと戻す", () => {
    const s = new Screen()
      .outside((m) => deleteItem(m, "orders"))
      .edit((m) => updateTable(m, "customers", { comment: "人の編集" }))
      .revert((id) => id.startsWith("table:orders") || id.startsWith("relation:"));
    expect(tableOf(s.present, "orders")).toEqual(tableOf(shop, "orders"));
    expect(s.present.relations).toEqual(shop.relations);
    expect(s.present.layout).toEqual(shop.layout);
    expect(tableOf(s.present, "customers").comment).toBe("人の編集");
  });

  test("2 つのカラムの片方だけを戻し、人があとでした編集は残す", () => {
    const s = new Screen()
      .outside((m) =>
        updateColumn(updateColumn(m, "orders", "total", { logicalName: "金額" }), "orders", "ordered_at", {
          logicalName: "日時",
        }),
      )
      .edit((m) => updateColumn(m, "orders", "id", { logicalName: "番号" }))
      .revert((id) => id.includes("orders.total"));
    expect(labels(s.present, "orders")).toEqual(["番号", "顧客ID", "合計金額", "日時"]);
    expect(s.said).toEqual(["変更: 注文"]);
  });

  test("改名は、組にすれば名前だけを戻し、あとの編集を残す", () => {
    const s = new Screen()
      .outside((m) => renameTable(m, "orders", "purchases"))
      .edit((m) => updateTable(m, "purchases", { comment: "人の編集" }));
    // ほかで行われた改名は決めつけない
    const [pair] = [{ object: "table", mine: "purchases", theirs: "orders" }] as Pairing[];
    expect([...s.plan().differences.keys()]).toEqual(
      expect.arrayContaining(["table:purchases", "table:orders"]),
    );
    s.revert((id) => id.startsWith("table:") && id.endsWith(":name"), pair as Pairing);
    expect(s.present.tables.map((t) => t.name).sort()).toEqual(["customers", "orders"]);
    expect(tableOf(s.present, "orders").comment).toBe("人の編集");
    expect(s.present.layout).toEqual(shop.layout);
  });

  test("人がした改名は分かるので、消えて増えたものとしては出さない", () => {
    const s = new Screen()
      .outside((m) => updateTable(m, "orders", { comment: "x" }))
      .edit((m) => renameTable(m, "orders", "purchases"))
      .revert((id) => id.endsWith(":description"));
    expect(tableOf(s.present, "purchases").comment).toBeUndefined();
  });

  test("型ドメインと、それを使うカラムを戻す", () => {
    const s = new Screen()
      .outside((m) => ({
        ...m,
        domains: [],
        tables: m.tables.map((t) => ({
          ...t,
          columns: t.columns.map(({ domain, ...c }) => (domain ? { ...c, type: "integer" } : c)),
        })),
      }))
      .revert(all);
    expect(s.present.domains).toEqual(shop.domains);
    expect(design(s.present)).toEqual(design(shop));
    expect(s.remaining).toBeUndefined();
  });

  test("ほかで動いた位置だけをまとめて戻し、人があとで動かしたものは残す", () => {
    const s = new Screen()
      .outside((m) => moveTables(m, { orders: { x: 900, y: 80 }, customers: { x: 500, y: 500 } }))
      .edit((m) => moveTables(m, { customers: { x: 10, y: 10 } }));
    expect(s.said).toEqual(["図の位置: 1 テーブル"]);
    const left = s.remaining as Remaining;
    s.edit((m) =>
      returnMoved(
        m,
        left,
        left.moved.map((t) => t.name),
      ),
    );
    expect(s.present.layout).toEqual({ ...shop.layout, customers: { x: 10, y: 10 } });
    expect(s.remaining?.moved ?? []).toEqual([]);
  });

  test("すべて戻すと、もとの設計になる", () => {
    const s = new Screen()
      .outside((m) => updateTable(deleteItem(m, "orders"), "customers", { logicalName: "お客様" }))
      .outside((m) => ({ ...m, name: "x", tables: [...m.tables, { name: "coupons", columns: [] }] }))
      .revert(all);
    expect(design(s.present)).toEqual(design(shop));
    expect(s.remaining).toBeUndefined();
  });
});
