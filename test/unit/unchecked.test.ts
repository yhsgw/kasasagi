// 反映したほかの変更のうち、まだ確認していないものと、選んで戻す操作。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { adopt } from "../../src/core/compare/adopt.ts";
import { choose, type Plan, planOf } from "../../src/core/compare/choose.ts";
import { compareWith, judge, type Other } from "../../src/core/compare/evaluate.ts";
import { follow, renamesBetween, startLineage } from "../../src/core/compare/lineage.ts";
import { marksOf } from "../../src/core/compare/listing.ts";
import { type Pairing, pairingsOf, renamesFrom } from "../../src/core/compare/renames.ts";
import {
  addColumn,
  deleteColumn,
  deleteDomain,
  deleteItem,
  moveTables,
  renameColumn,
  renameTable,
  updateColumn,
  updateDomain,
  updateTable,
} from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { type Box, tableSize } from "../../src/core/geometry.ts";
import { placeAdded } from "../../src/core/layout.ts";
import {
  type Domain,
  emptyModel,
  type Index,
  type Item,
  itemsOf,
  type Model,
  type Position,
  relationKey,
  type Table,
} from "../../src/core/model.ts";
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
import { scramble, withSeeds } from "../adopt-samples.ts";
import { BASES } from "../adopt-suite.ts";

const shop = startLineage(placeAdded(parseModel(readFileSync("examples/shop.kasasagi.json", "utf8"))));
const read = (m: Model) => parseModel(serializeModel(m));

/** 画面と同じ順に、ほかの変更の反映と、人の編集を重ねる */
class Screen {
  present: Model;
  unchecked: Unchecked | undefined;
  constructor(start: Model = shop) {
    this.present = start;
  }
  outside(change: (m: Model) => Model): this {
    const [before, earlier] = [this.present, this.remaining?.left];
    const next = bring(before, before, read(change(before))).present;
    this.present = next === before ? before : follow(before, () => next);
    this.unchecked = addUnchecked(earlier, before, this.present);
    return this;
  }
  edit(change: (m: Model) => Model): this {
    this.unchecked = this.remaining?.left;
    this.present = follow(this.present, change);
    return this;
  }
  get remaining(): Remaining | undefined {
    return this.unchecked && remainingOf(this.unchecked, this.present);
  }
  get said(): string[] {
    const left = this.remaining;
    return left ? describeOutside(left).map((text) => translator("ja").say(text)) : [];
  }
  plan(...pairs: Pairing[]): Plan {
    const base = this.unchecked?.base as Model;
    const model = this.remaining?.target ?? base;
    const theirs = { kind: "checked", database: base.database } as const;
    const other: Other = { model, skipped: [], theirs, checked: base };
    const known = pairingsOf(renamesBetween(this.present, base));
    const renames = renamesFrom([...known, ...pairs], this.present, model);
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
    const base = this.unchecked?.base as Model;
    const ids = choose(plan, new Set(), [...plan.differences.keys()].filter(wanted));
    expect(ids.size).toBeGreaterThan(0);
    return this.edit((m) => adopt(plan, m, ids, (x) => placeReturned(x, base, this.present)).model);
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

  test("ほかの変更をすべて戻せば、自分の編集だけが残っていても消える", () => {
    const mine = (m: Model) => updateTable(m, "orders", { comment: "人の編集" });
    const theirs = (m: Model) => updateTable(m, "customers", { logicalName: "お客様" });
    const s = new Screen().outside(theirs).edit(mine);
    expect(s.said).toEqual(["変更: お客様"]);
    expect(s.revert((id) => id.includes("customers")).remaining).toBeUndefined();
    expect(tableOf(s.present, "orders").comment).toBe("人の編集");
    // 同じテーブルの中でも、ほかの変更と自分の編集を分ける
    const same = new Screen()
      .outside((m) => updateColumn(m, "orders", "total", { logicalName: "金額" }))
      .edit((m) => updateColumn(mine(m), "orders", "id", { logicalName: "番号" }));
    expect(same.said).toEqual(["変更: 注文"]);
    expect(same.revert((id) => id.includes("orders.total")).remaining).toBeUndefined();
    expect(labels(same.present, "orders")[0]).toBe("番号");
  });

  test("戻したテーブルの、そのあとの自分の編集は、ほかの変更に数えない", () => {
    const s = new Screen()
      .outside((m) => updateTable(deleteItem(m, "orders"), "customers", { logicalName: "お客様" }))
      .revert((id) => id.includes("orders"))
      .edit((m) => updateTable(m, "orders", { comment: "人の編集" }));
    expect(s.said).toEqual(["変更: お客様"]);
    expect(s.revert((id) => id.includes("customers")).remaining).toBeUndefined();
  });

  test("ほかで変わったテーブルを自分が改名しても、残っている変更を今の名前で知らせる", () => {
    const coupons = { name: "coupons", columns: [{ name: "id", type: "bigint" }] };
    const added = new Screen()
      .outside((m) => ({ ...m, tables: [...m.tables, coupons] }))
      .edit((m) => renameTable(m, "coupons", "vouchers"));
    expect(added.said).toEqual(["追加: vouchers"]);
    expect(added.edit((m) => deleteItem(m, "vouchers")).remaining).toBeUndefined();

    const changed = new Screen()
      .outside((m) => updateTable(m, "orders", { comment: "x" }))
      .edit((m) => renameTable(updateTable(m, "orders", { logicalName: undefined }), "orders", "purchases"));
    expect(changed.said).toEqual(["変更: purchases"]);
    expect(changed.revert((id) => id.endsWith(":description")).remaining).toBeUndefined();

    // 消えたものの名前を、自分がほかのテーブルに付けた
    const taken = new Screen()
      .outside((m) => deleteItem(m, "orders"))
      .edit((m) => renameTable(m, "customers", "orders"));
    expect(taken.said).toEqual(["削除: 注文", "リレーション 1 本"]);
    expect(taken.remaining?.change.items.has("orders")).toBe(false);
  });

  test("ほかで増えたカラムを自分が改名しても、残っている変更として知らせる", () => {
    const s = new Screen()
      .outside((m) => renameColumn(addColumn(m, "orders"), "orders", "column_1", "note"))
      .edit((m) => renameColumn(m, "orders", "note", "memo"));
    expect(s.said).toEqual(["変更: 注文"]);
    s.edit((m) => updateTable(m, "customers", { comment: "人の編集" }));
    expect(s.said).toEqual(["変更: 注文"]);
    expect(s.edit((m) => deleteColumn(m, "orders", "memo")).remaining).toBeUndefined();
  });

  test("リレーションだけが残る場合。テーブルや制約の名前を変えても残り、戻せば消える", () => {
    const cascade = (m: Model): Model => ({
      ...m,
      relations: m.relations.map((r) => ({ ...r, onDelete: "cascade" as const })),
    });
    const mine = (m: Model) => updateTable(m, "customers", { comment: "人の編集" });
    const s = new Screen().outside(cascade).edit((m) => renameTable(mine(m), "orders", "purchases"));
    expect(s.said).toEqual(["リレーション 1 本"]);
    // 図で見せるために、今の名前の値にする
    expect([...(s.remaining?.change.relations ?? [])]).toEqual(s.present.relations.map(relationKey));
    expect(s.revert((id) => id.startsWith("relation:")).remaining).toBeUndefined();

    const named = (m: Model): Model => ({
      ...m,
      relations: m.relations.map((r) => ({ ...r, name: "my_fkey" })),
    });
    expect(new Screen().outside(cascade).edit(named).said).toEqual(["リレーション 1 本"]);
    // 増えたリレーションの名前を変えた場合は、番号がないので、増えたものが残っていれば消さない
    const [relation] = shop.relations;
    const more = (name: string) => (m: Model) =>
      ({ ...m, relations: [...m.relations, { ...relation, name }] }) as Model;
    const without = (name: string) => (m: Model) => ({
      ...m,
      relations: m.relations.filter((r) => r.name !== name),
    });
    const added = new Screen().outside(more("extra")).edit((m) => more("mine")(without("extra")(m)));
    expect(added.said).toEqual(["リレーション 1 本"]);
    added.edit(mine);
    expect(added.said).toEqual(["リレーション 1 本"]);
    expect(added.edit(without("mine")).remaining).toBeUndefined();
  });

  test("型ドメインだけが残る場合。自分が改名しても残り、戻せば消える", () => {
    const wider = (m: Model): Model => ({
      ...m,
      domains: m.domains.map((d) => ({ ...d, type: "numeric(20,2)" })),
    });
    const mine = (m: Model) => updateTable(m, "customers", { comment: "人の編集" });
    const [domain] = shop.domains;
    const { name } = domain as Domain;
    expect(new Screen().outside(wider).edit(mine).said).toEqual(["型ドメイン"]);
    const reverted = new Screen()
      .outside(wider)
      .edit(mine)
      .revert((id) => id.startsWith("domain:"));
    expect(reverted.remaining).toBeUndefined();
    const rename = (from: string, to: string) => (m: Model) =>
      updateDomain(m, from, { ...(m.domains.find((d) => d.name === from) as Domain), name: to });
    expect(new Screen().outside(wider).edit(rename(name, "money")).said).toEqual(["型ドメイン"]);
    const added = new Screen()
      .outside((m) => ({ ...m, domains: [...m.domains, { name: "rate", type: "numeric(5,2)" }] }))
      .edit(rename("rate", "ratio"));
    expect(added.said).toEqual(["型ドメイン"]);
    expect(added.edit((m) => deleteDomain(m, "ratio")).remaining).toBeUndefined();
    // 自分だけが足した型ドメインは、数えない
    const both = new Screen()
      .outside((m) => updateTable(m, "orders", { comment: "x" }))
      .edit((m) => ({ ...m, domains: [...m.domains, { name: "rate", type: "numeric(5,2)" }] }));
    expect(both.said).toEqual(["変更: 注文"]);
    expect(both.revert((id) => id.endsWith(":description")).remaining).toBeUndefined();
  });

  test("図の位置だけが残る場合。自分が改名しても残り、前の位置に戻せる", () => {
    const s = new Screen()
      .outside((m) => moveTables(m, { orders: { x: 900, y: 80 } }))
      .edit((m) => renameTable(m, "orders", "purchases"));
    expect(s.said).toEqual(["図の位置: 1 テーブル"]);
    s.edit((m) => returnMoved(m, s.remaining as Remaining));
    expect(s.present.layout.purchases).toEqual(shop.layout.orders);
    expect(s.remaining).toBeUndefined();
  });

  test("キーとカラムの並びも、ほかの変更と自分の編集を分ける", () => {
    const swap = (m: Model): Model => ({
      ...m,
      tables: m.tables.map((t) => (t.name === "customers" ? { ...t, columns: t.columns.toReversed() } : t)),
    });
    const index =
      (name: string) =>
      (m: Model): Model => ({
        ...m,
        tables: m.tables.map((t) =>
          t.name === "customers"
            ? { ...t, indexes: [...(t.indexes ?? []), { name, columns: [{ name: "email" }] }] }
            : t,
        ),
      });
    const mine = (m: Model) => updateColumn(m, "customers", "email", { logicalName: "連絡先" });
    for (const [change, id] of [
      [swap, "Order"],
      [index("by_email"), "index:"],
    ] as const) {
      const s = new Screen().outside(change).edit(mine);
      expect(s.said).toEqual(["変更: 顧客"]);
      expect(s.revert((d) => d.includes(id)).remaining).toBeUndefined();
    }
  });

  test("キーやリレーションの使うカラムを自分が改名していても、ほかの変更を戻せば消える", () => {
    const keys = (primary: string[], indexed: string[], onDelete?: "cascade") => (m: Model) => ({
      ...m,
      tables: m.tables.map((t) =>
        t.name === "customers"
          ? {
              ...t,
              primaryKey: { name: "customers_pkey", columns: primary },
              indexes: [{ name: "by_email", columns: indexed.map((name) => ({ name })) }],
            }
          : t,
      ),
      relations: m.relations.map((r) => (onDelete ? { ...r, onDelete } : r)),
    });
    const mine = (m: Model) =>
      renameColumn(renameColumn(m, "customers", "id", "no"), "customers", "email", "mail");
    for (const [change, id] of [
      [keys(["id", "email"], ["email"]), "primaryKey:"],
      [keys(["id"], ["email", "id"]), "index:"],
      [keys(["id"], ["email"], "cascade"), "relation:"],
    ] as const) {
      const s = new Screen(startLineage(keys(["id"], ["email"])(shop))).outside(change).edit(mine);
      expect(s.said).toHaveLength(1);
      expect(s.revert((d) => d.startsWith(id)).remaining, id).toBeUndefined();
    }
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
    s.edit((m) => returnMoved(m, left));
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

describe("消えたものを戻す場所", () => {
  // 中身が同じだと、改名の候補になる
  const table = (name: string): Table => ({ name, columns: [{ name: `${name}_id`, type: "bigint" }] });
  /** 名前と位置だけの図 */
  const chart = (places: Model["layout"]): Model =>
    startLineage({ ...emptyModel("x"), tables: Object.keys(places).map(table), layout: places });
  const without =
    (...names: string[]) =>
    (m: Model) =>
      names.reduce(deleteItem, m);
  const plus = (places: Model["layout"]) => (m: Model) => ({
    ...m,
    tables: [...m.tables, ...Object.keys(places).map(table)],
    layout: { ...m.layout, ...places },
  });
  const back = (s: Screen, ...names: string[]) => {
    const before = s.present;
    s.revert((id) => names.some((name) => id === `table:${name}`));
    // 今あるものは、どれも動かさない
    expect(s.present.layout).toMatchObject(before.layout);
    return s.present;
  };
  const collide = (m: Model, a: string, b: string): boolean => {
    const [p, q] = [a, b].map((name) => {
      const item = itemsOf(m).find((t) => t.name === name) as Item;
      return { ...(m.layout[name] as Position), ...tableSize(m, item, "both") };
    }) as [Box, Box];
    return p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
  };
  const far = (m: Model, name: string, from: Position) =>
    Math.hypot((m.layout[name]?.x ?? 0) - from.x, (m.layout[name]?.y ?? 0) - from.y);

  test("前の位置が空いていれば、近くに新しいものがあっても、前の位置に戻す", () => {
    const start = chart({ a: { x: 0, y: 0 }, b: { x: 600, y: 0 } });
    const s = new Screen(start).outside((m) => plus({ n: { x: 600, y: 60 } })(without("b")(m)));
    expect(back(s, "b").layout.b).toEqual({ x: 600, y: 0 });
  });

  test("テーブルやビューがふさいでいれば、前の位置に近い、空いた場所に戻す", () => {
    const start = chart({ a: { x: 0, y: 0 }, b: { x: 600, y: 0 } });
    const view = (m: Model): Model => ({
      ...m,
      views: [{ name: "n", sql: ["SELECT 1"], columns: [] }],
      layout: { ...m.layout, n: { x: 620, y: 10 } },
    });
    for (const change of [plus({ n: { x: 620, y: 10 } }), view]) {
      const m = back(
        new Screen(start).outside((x) => change(without("b")(x))),
        "b",
      );
      expect(m.layout.b).not.toEqual({ x: 600, y: 0 });
      expect(collide(m, "b", "n")).toBe(false);
      expect(far(m, "b", { x: 600, y: 0 })).toBeLessThan(250);
    }
  });

  test("まとめて戻すとき、空いている前の位置は、そこにあったもののために取っておく", () => {
    // a の前の位置はふさがり、上には c があるので、いちばん近い空きは b の前の位置になる
    const start = chart({ a: { x: 0, y: 0 }, b: { x: 0, y: 120 }, c: { x: 0, y: -120 } });
    const s = new Screen(start).outside((m) => plus({ n: { x: 0, y: 0 } })(without("a", "b")(m)));
    const m = back(s, "a", "b");
    expect(m.layout.b).toEqual({ x: 0, y: 120 });
    for (const [x, y] of [
      ["a", "b"],
      ["a", "n"],
      ["b", "n"],
    ] as const)
      expect(collide(m, x, y)).toBe(false);
  });

  test("ふさがっていたものどうしも重ねない", () => {
    // 前の位置がほとんど同じなので、いちばん近い空きも同じになる
    const start = chart({ a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, c: { x: 2000, y: 0 } });
    const s = new Screen(start).outside((m) => plus({ n: { x: 0, y: 0 } })(without("a", "b")(m)));
    const m = back(s, "a", "b");
    expect([collide(m, "a", "b"), collide(m, "a", "n"), collide(m, "b", "n")]).toEqual([false, false, false]);
  });

  test("消える前から重なっていた相手は、ふさがっているとみなさない", () => {
    const start = chart({ a: { x: 0, y: 0 }, b: { x: 20, y: 10 }, c: { x: 40, y: 20 } });
    expect(back(new Screen(start).outside(without("b")), "b").layout).toEqual(start.layout);
    expect(back(new Screen(start).outside(without("b", "c")), "b", "c").layout).toEqual(start.layout);
    // 相手を自分が改名していても、同じものだと分かる
    const renamed = new Screen(start).outside(without("b")).edit((m) => renameTable(m, "a", "z"));
    expect(back(renamed, "b").layout.b).toEqual({ x: 20, y: 10 });
    // 前からの相手のほかに、新しいものがふさいでいれば、どれとも重ねない
    const more = new Screen(start).outside((m) => plus({ n: { x: 20, y: 10 } })(without("b")(m)));
    const m = back(more, "b");
    for (const name of ["a", "c", "n"]) expect(collide(m, "b", name), name).toBe(false);
  });

  test("前は離れていた相手が、あとで前の位置に動いていれば、重ねない", () => {
    const start = chart({ a: { x: 0, y: 0 }, b: { x: 600, y: 0 } });
    const s = new Screen(start).outside(without("b")).edit((m) => moveTables(m, { a: { x: 600, y: 0 } }));
    expect(collide(back(s, "b"), "a", "b")).toBe(false);
  });
});

// 種を理由に入れるので、失敗したら同じ種で繰り返せる
describe("どんな変更でも", () => {
  const mineOnly = { name: "zz_mine", columns: [{ name: "id", type: "integer" }] };
  test.each(BASES)("一覧に出るものと、残っているとみなすものが合う: %s", async (_, base) => {
    let [emptied, kept] = [0, 0];
    await withSeeds(1, 12, (rand) => {
      const { mine, theirs } = scramble(base(), rand, 1 + Math.floor(rand() * 5));
      // ほかで行われた改名は、組にすると決めたことにする
      const pairs = pairingsOf(renamesBetween(theirs, mine));
      const s = new Screen(mine).outside(() => theirs);
      const agrees = () => {
        const left = s.remaining;
        const shown = s.plan(...pairs).differences.size;
        // 自分の編集がないので、一覧が空なら残りもなく、一覧にあれば残っている
        expect(left?.change.items.size || left?.change.relations.size ? 1 : 0).toBeLessThanOrEqual(shown);
        if (shown > 0) expect(s.said).not.toEqual([]);
        else expect(left?.moved.length ?? 0).toBe(s.said.length);
      };
      agrees();
      if (!s.remaining) return;

      // 自分がすべてのテーブルを改名しても、残っている
      const renamed = new Screen(mine).outside(() => theirs);
      for (const { name } of theirs.tables) renamed.edit((m) => renameTable(m, name, `${name}_x`));
      expect(renamed.said).toHaveLength(s.said.length);
      kept++;

      // 自分の編集を残して、ほかをすべて戻せば、消える
      s.edit((m) => ({ ...m, tables: [...m.tables, mineOnly] }));
      const plan = s.plan(...pairs);
      const ids = choose(
        plan,
        new Set(),
        [...plan.differences.keys()].filter((id) => !id.includes(mineOnly.name)),
      );
      s.edit((m) => adopt(plan, m, ids, (x) => placeReturned(x, plan.other.model, s.present)).model);
      const left = [...s.plan(...pairs).differences.keys()];
      if (left.length > 1) return;
      s.edit((m) => (s.remaining ? returnMoved(m, s.remaining) : m));
      expect(s.said).toEqual([]);
      expect(s.remaining).toBeUndefined();
      emptied++;
    });
    expect(kept).toBeGreaterThan(5);
    expect(emptied).toBeGreaterThan(5);
  });
});

describe("1 つの行に、ほかの変更と自分の編集がある", () => {
  const patchTable = (name: string, change: (t: Table) => Partial<Table>) => (m: Model) => ({
    ...m,
    tables: m.tables.map((t) => (t.name === name ? { ...t, ...change(t) } : t)),
  });
  const patchRelation = (change: Partial<Model["relations"][number]>) => (m: Model) => ({
    ...m,
    relations: m.relations.map((r) => ({ ...r, ...change })),
  });
  const orders = (change: Partial<Table>) => patchTable("orders", () => change);
  const column = (change: Parameters<typeof updateColumn>[3]) => (m: Model) =>
    updateColumn(m, "orders", "total", change);
  const withView: Model = placeAdded({
    ...shop,
    views: [{ name: "v", sql: ["select id from orders"], columns: [{ name: "id" }] }],
  });
  const index = (columns: string[], more: Partial<Index> = {}) =>
    orders({ indexes: [{ name: "i", ...more, columns: columns.map((name) => ({ name })) }] });
  const key = (columns: string[], name?: string) =>
    orders({ primaryKey: { ...(name ? { name } : {}), columns } });

  type Edit = (m: Model) => Model;
  const ROWS: [string, Model, [Edit, Edit], string][] = [
    [
      "テーブルの論理名とコメント",
      shop,
      [orders({ logicalName: "受注" }), orders({ comment: "x" })],
      "table:",
    ],
    [
      "カラムの論理名とコメント",
      shop,
      [column({ logicalName: "金額" }), column({ comment: "x" })],
      "column:",
    ],
    [
      "ビューの論理名とコメント",
      withView,
      [
        (m) => ({ ...m, views: m.views.map((v) => ({ ...v, logicalName: "一覧" })) }),
        (m) => ({ ...m, views: m.views.map((v) => ({ ...v, comment: "x" })) }),
      ],
      "view:",
    ],
    [
      "ビューのカラムの論理名とコメント",
      withView,
      [{ logicalName: "番号" }, { comment: "x" }].map(
        (change): Edit =>
          (m) => ({
            ...m,
            views: m.views.map((v) => ({ ...v, columns: v.columns.map((c) => ({ ...c, ...change })) })),
          }),
      ) as [Edit, Edit],
      "column:",
    ],
    [
      "リレーションの削除と更新の動作",
      shop,
      [patchRelation({ onDelete: "cascade" }), patchRelation({ onUpdate: "cascade" })],
      "relation:",
    ],
    [
      "リレーションのカラムと動作",
      shop,
      [
        patchRelation({ child: { table: "orders", columns: ["id"] } }),
        patchRelation({ onDelete: "cascade" }),
      ],
      "relation:",
    ],
    [
      "主キーのカラムと名前",
      shop,
      [
        patchTable("orders", (t) => ({
          primaryKey: { ...t.primaryKey, columns: ["id", "customer_id"] },
        })),
        patchTable("orders", (t) => ({
          primaryKey: { columns: t.primaryKey?.columns ?? [], name: "my_key" },
        })),
      ],
      "primaryKey:",
    ],
    [
      "インデックスのカラムとユニーク",
      index(["total"])(shop),
      [
        patchTable("orders", (t) => ({
          indexes: t.indexes?.map((i) => ({ ...i, columns: [...i.columns, { name: "id" }] })),
        })),
        patchTable("orders", (t) => ({ indexes: t.indexes?.map((i) => ({ ...i, unique: true })) })),
      ],
      "index:",
    ],
  ];

  const start = (m: Model) => startLineage({ ...m });
  test.each(ROWS)("ほかで変わった項目だけを戻し、自分の編集は残す: %s", (_, model, [a, b], id) => {
    for (const [outside, mine] of [
      [a, b],
      [b, a],
    ] as const) {
      const s = new Screen(start(model)).outside(outside).edit(mine);
      const plan = s.plan();
      expect([...plan.differences.keys()].filter((x) => x.startsWith(id))).toHaveLength(1);
      s.revert((x) => x.startsWith(id));
      expect(design(s.present)).toEqual(design(mine(model)));
      // 残ったのは自分の編集だけなので、確認していない変更はもうない
      expect(s.remaining).toBeUndefined();
    }
  });

  test.each(ROWS)("ほかで両方の項目が変わっていれば、どちらも戻す: %s", (_, model, [a, b], id) => {
    const s = new Screen(start(model)).outside((m) => b(a(m))).revert((x) => x.startsWith(id));
    expect(design(s.present)).toEqual(design(model));
    expect(s.remaining).toBeUndefined();
  });

  test("ほかで変わった項目を自分も変えていたら、確認したときの内容に戻す", () => {
    const s = new Screen()
      .outside(orders({ logicalName: "受注" }))
      .edit(orders({ logicalName: "ご注文", comment: "x" }))
      .revert((id) => id.endsWith(":description"));
    expect(tableOf(s.present, "orders")).toMatchObject({ logicalName: "注文", comment: "x" });
    expect(s.remaining).toBeUndefined();
  });

  test("自分だけが変えた行を選ぶと、その編集が戻る", () => {
    const s = new Screen()
      .outside(orders({ logicalName: "受注" }))
      .edit((m) => updateTable(m, "customers", { logicalName: "お客様", comment: "x" }))
      .revert((id) => id === "table:customers:description");
    expect(tableOf(s.present, "customers")).toEqual(tableOf(shop, "customers"));
    expect(s.said).toEqual(["変更: 受注"]);
  });

  test("一覧の行にも、戻る項目だけが違いとして出る", () => {
    const s = new Screen().outside(orders({ logicalName: "受注" })).edit(orders({ comment: "x" }));
    expect(s.plan().differences.get("table:orders:description")).toMatchObject({
      mine: "受注\nx",
      theirs: "注文\nx",
    });
    // 混ざった行がなければ、確認したときの内容と、そのまま比べる
    const apart = new Screen()
      .outside(orders({ logicalName: "受注" }))
      .edit((m) => updateTable(m, "customers", { comment: "x" }));
    expect(apart.remaining?.target).toBe(shop);
  });

  test("ほかで変わった項目を自分で元に戻したら、あとの編集だけが残っていても、印は消える", () => {
    const s = new Screen()
      .outside(orders({ logicalName: "受注" }))
      .edit(orders({ logicalName: "注文", comment: "x" }));
    expect(s.remaining).toBeUndefined();
  });

  test("テーブルとカラムを自分が改名していても、項目ごとに分ける", () => {
    const renames = (m: Model) =>
      renameColumn(
        renameColumn(renameTable(m, "orders", "purchases"), "purchases", "customer_id", "buyer"),
        "customers",
        "id",
        "no",
      );
    const described = new Screen()
      .outside(orders({ logicalName: "受注" }))
      .edit((m) => updateTable(renames(m), "purchases", { comment: "x" }))
      .revert((id) => id.endsWith(":description"));
    expect(tableOf(described.present, "purchases")).toMatchObject({ logicalName: "注文", comment: "x" });
    expect(described.remaining).toBeUndefined();

    const [relation] = shop.relations;
    const moved = patchRelation({ child: { table: "purchases", columns: ["total"] } });
    const acted = new Screen()
      .outside(patchRelation({ onDelete: "cascade" }))
      .edit((m) => moved(renames(m)))
      .revert((id) => id.startsWith("relation:"));
    expect(acted.present.relations).toEqual([
      {
        ...relation,
        parent: { table: "customers", columns: ["no"] },
        child: { table: "purchases", columns: ["total"] },
      },
    ]);
    expect(acted.remaining).toBeUndefined();

    const keyed = new Screen()
      .outside(key(["id"], "my_key"))
      .edit((m) =>
        patchTable("purchases", (t) => ({
          primaryKey: { ...t.primaryKey, columns: ["id", "buyer"] },
        }))(renames(m)),
      )
      .revert((id) => id.startsWith("primaryKey:"));
    expect(tableOf(keyed.present, "purchases").primaryKey).toEqual({ columns: ["id", "buyer"] });
    expect(keyed.remaining).toBeUndefined();
  });

  test("自分が足したカラムを使うリレーションも、使うカラムを残して、動作だけを戻す", () => {
    const s = new Screen()
      .outside(patchRelation({ onDelete: "cascade" }))
      .edit((m) =>
        patchRelation({ child: { table: "orders", columns: ["column_1"] } })(addColumn(m, "orders")),
      )
      .revert((id) => id.startsWith("relation:"));
    expect(s.present.relations[0]).toMatchObject({
      child: { table: "orders", columns: ["column_1"] },
      onDelete: "restrict",
    });
    expect(tableOf(s.present, "orders").columns.map((c) => c.name)).toContain("column_1");
    expect(s.remaining).toBeUndefined();
  });

  test("自分が足したカラムも一緒に戻すなら、それを使う所は、確認したときの内容に戻す", () => {
    const uses = (change: (t: Table) => Partial<Table>) => (m: Model) =>
      patchTable("orders", change)(addColumn(m, "orders"));
    const cases: [Edit, Edit, string][] = [
      [
        patchRelation({ onDelete: "cascade" }),
        (m) => patchRelation({ child: { table: "orders", columns: ["column_1"] } })(addColumn(m, "orders")),
        "relation:orders.orders_customer_id_fkey",
      ],
      [
        patchTable("orders", (t) => ({ indexes: t.indexes?.map((i) => ({ ...i, unique: true })) })),
        uses((t) => ({
          indexes: t.indexes?.map((i) => ({ ...i, columns: [...i.columns, { name: "column_1" }] })),
        })),
        "index:orders.orders_customer_id_idx",
      ],
      [
        key(["id"], "my_key"),
        uses((t) => ({ primaryKey: { ...t.primaryKey, columns: ["id", "column_1"] } })),
        "primaryKey:orders:name",
      ],
    ];
    for (const [outside, mine, id] of cases) {
      const screen = () => new Screen().outside(outside).edit(mine);
      const everything = screen().revert(all);
      expect(design(everything.present), id).toEqual(design(shop));
      expect(everything.remaining).toBeUndefined();
      // カラムだけを選んでも、使っている行が一緒に選ばれる
      const plan = screen().plan();
      expect([...choose(plan, new Set(), ["column:orders.column_1"])], id).toContain(id);
      expect(design(screen().revert((x) => x === "column:orders.column_1").present), id).toEqual(
        design(shop),
      );
      // 使っている行だけなら、足したカラムも使い方も残る
      expect(design(screen().revert((x) => x === id).present), id).toEqual(design(mine(shop)));
    }
  });

  test("自分が足したカラムを戻すと、前の内容に要る、自分が消したカラムも戻る", () => {
    const s = new Screen()
      .outside(patchRelation({ onDelete: "cascade" }))
      .edit((m) => {
        const moved = patchRelation({ child: { table: "orders", columns: ["column_1"] } })(
          addColumn(m, "orders"),
        );
        return deleteColumn(moved, "orders", "customer_id");
      })
      .revert((id) => id === "column:orders.column_1");
    expect(s.present.relations).toEqual(shop.relations);
    expect(
      tableOf(s.present, "orders")
        .columns.map((c) => c.name)
        .sort(),
    ).toEqual(
      tableOf(shop, "orders")
        .columns.map((c) => c.name)
        .sort(),
    );
  });

  test("自分が足したテーブルを一緒に戻すなら、それを参照するリレーションも、もとに戻す", () => {
    const extra = { name: "zz", columns: [{ name: "id", type: "bigint" }], primaryKey: { columns: ["id"] } };
    const s = new Screen()
      .outside(patchRelation({ onDelete: "cascade" }))
      .edit((m) =>
        patchRelation({ parent: { table: "zz", columns: ["id"] } })({ ...m, tables: [...m.tables, extra] }),
      )
      .revert((id) => id === "table:zz");
    expect(design(s.present)).toEqual(design(shop));
  });

  test("自分が、前の名前を別のカラムに付け直していたら、項目に分けずに、これまでどおり戻す", () => {
    const swapped = (m: Model) => {
      const renamed = renameColumn(addColumn(m, "orders"), "orders", "customer_id", "buyer");
      return renameColumn(renamed, "orders", "column_1", "customer_id");
    };
    const index = (more: Partial<Index>, extra: string[] = []) =>
      patchTable("orders", (t) => ({
        indexes: t.indexes?.map((i) => ({
          ...i,
          ...more,
          columns: [...i.columns, ...extra.map((name) => ({ name }))],
        })),
      }));
    const indexed = new Screen()
      .outside(index({ unique: true }))
      .edit((m) => index({}, ["total"])(swapped(m)))
      .revert((id) => id.startsWith("index:"));
    expect(tableOf(indexed.present, "orders").indexes).toEqual(tableOf(shop, "orders").indexes);

    const keyed = new Screen()
      .outside(key(["id"], "my_key"))
      .edit((m) =>
        patchTable("orders", (t) => ({ primaryKey: { ...t.primaryKey, columns: ["id", "customer_id"] } }))(
          swapped(m),
        ),
      )
      .revert((id) => id.startsWith("primaryKey:"));
    expect(tableOf(keyed.present, "orders").primaryKey).toEqual({ columns: ["id"] });

    const described = new Screen().outside(column({ logicalName: "金額" })).edit((m) => {
      const renamed = renameColumn(addColumn(m, "orders"), "orders", "total", "amount");
      const reused = renameColumn(renamed, "orders", "column_1", "total");
      return updateColumn(reused, "orders", "amount", { comment: "x" });
    });
    expect(described.remaining?.target).toBe(shop);
  });

  test("既定の名前を書いただけの主キーは、名前の違いとみなさない", () => {
    const s = new Screen()
      .outside(patchTable("orders", (t) => ({ primaryKey: { ...t.primaryKey, columns: ["id", "total"] } })))
      .edit(key(["id", "total"], "orders_pkey"));
    expect(s.remaining?.target).toBe(shop);
  });

  test("続けてほかで変わっても、間にした自分の編集は残す", () => {
    const s = new Screen()
      .outside(orders({ logicalName: "受注" }))
      .edit(orders({ comment: "x" }))
      .outside(orders({ logicalName: "受注一覧" }))
      .revert((id) => id.endsWith(":description"));
    expect(tableOf(s.present, "orders")).toMatchObject({ logicalName: "注文", comment: "x" });
    expect(s.remaining).toBeUndefined();
  });

  /** 1 つの項目だけの変更。row が同じものは、一覧の 1 行にまとまる */
  interface Change {
    row: string;
    field: string;
    apply: Edit;
  }
  /** モデルにあるものから、項目ごとの変更を並べる。by は、変えた人ごとに違う文字 */
  const changesIn = (m: Model, by: string): Change[] => {
    const described = (
      row: string,
      at: (m: Model, patch: { logicalName?: string; comment?: string }) => Model,
    ) =>
      (["logicalName", "comment"] as const).map((field) => ({
        row: `${row}:description`,
        field,
        apply: (x: Model) => at(x, { [field]: `${field} ${by}` }),
      }));
    /** 今とも、もう 1 人とも違う動作 */
    const other = (now: string | undefined) =>
      (["cascade", "setNull", "restrict"] as const).filter((x) => x !== now)[by === "x" ? 0 : 1];
    return [
      ...m.tables.flatMap((t) => [
        ...described(`table:${t.name}`, (x, patch) => updateTable(x, t.name, patch)),
        ...t.columns.flatMap((c) =>
          described(`column:${t.name}.${c.name}`, (x, patch) => updateColumn(x, t.name, c.name, patch)),
        ),
        ...(t.indexes ?? []).flatMap(({ name, unique, columns }) => {
          const patch = (change: Partial<Index>) =>
            patchTable(t.name, (x) => ({
              indexes: x.indexes?.map((i) => (i.name === name ? { ...i, ...change } : i)),
            }));
          const reversed = columns.map(
            (c) => ({ ...c, order: c.order === "desc" ? undefined : "desc" }) as const,
          );
          const row = `index:${t.name}.${name}`;
          return unique
            ? []
            : [
                { row, field: "columns", apply: patch({ columns: reversed }) },
                { row, field: "kind", apply: patch({ unique: true }) },
              ];
        }),
      ]),
      ...m.relations.flatMap((r) =>
        (["onDelete", "onUpdate"] as const).map((field) => ({
          row: `relation:${relationKey(r)}`,
          field,
          apply: (x: Model): Model => ({
            ...x,
            relations: x.relations.map((y) =>
              relationKey(y) === relationKey(r) ? { ...y, [field]: other(r[field]) } : y,
            ),
          }),
        })),
      ),
    ];
  };

  test.each(BASES)("どの項目を、どちらが変えていても、ほかで変わった項目だけが戻る: %s", async (_, base) => {
    let mixed = 0;
    await withSeeds(1, 12, (rand) => {
      const model = startLineage(placeAdded(read(base())));
      const rate = 0.1 + rand() * 0.4;
      const outside = changesIn(model, "x").filter(() => rand() < rate);
      const mine = changesIn(model, "y").filter(() => rand() < rate);
      const [target] = model.tables;
      const renamed = rand() < 0.5 && target ? target.name : undefined;
      const apply = (list: readonly Change[]) => (m: Model) => {
        const next = list.reduce((x, change) => change.apply(x), m);
        return renamed === undefined ? next : renameTable(next, renamed, "zz_renamed");
      };
      const s = new Screen(model)
        .outside((m) => outside.reduce((x, change) => change.apply(x), m))
        .edit(apply(mine));
      const kept = mine.filter((a) => !outside.some((b) => a.row === b.row && a.field === b.field));
      const onlyMine = new Set(mine.filter((a) => !outside.some((b) => a.row === b.row)).map((c) => c.row));
      mixed += kept.filter((c) => !onlyMine.has(c.row)).length;
      // 自分だけが変えた行と、自分の改名は選ばない
      const own = follow(model, apply(mine.filter((c) => onlyMine.has(c.row))));
      const checked: Other = { model, skipped: [], theirs: { kind: "checked", database: model.database } };
      const found = compareWith(own, checked, renamesBetween(own, model));
      const ownIds = new Set(found.differences.map((d) => d.id));
      if (outside.length === 0) return;
      s.revert((id) => !ownIds.has(id));
      expect(design(s.present)).toEqual(design(apply(kept)(model)));
      expect(s.remaining).toBeUndefined();
    });
    expect(mixed).toBeGreaterThan(5);
  });
});
