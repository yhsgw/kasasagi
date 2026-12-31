// ほかで消えたり、名前が変わったりして、別のものとして現れたテーブルやカラムを、選んで戻す操作。
import { describe, expect, test } from "vitest";
import { compareWith } from "../../src/core/compare/evaluate.ts";
import { follow, sameBetween, startLineage } from "../../src/core/compare/lineage.ts";
import { type Pairing, renamesFrom } from "../../src/core/compare/renames.ts";
import {
  addColumn,
  deleteColumn,
  deleteItem,
  moveTables,
  renameColumn,
  renameTable,
  renameView,
  updateColumn,
  updateTable,
} from "../../src/core/edit.ts";
import { placeAdded } from "../../src/core/layout.ts";
import type { Model, Table } from "../../src/core/model.ts";
import { type Remaining, returnMoved } from "../../src/core/outside.ts";
import { withSeeds } from "../adopt-samples.ts";
import { BASES } from "../adopt-suite.ts";
import { all, type Change, changesIn, design, read, Screen, shop, tableOf } from "../unchecked-screen.ts";

type Edit = (m: Model) => Model;
const patch = (name: string, change: Partial<Table>): Edit => {
  return (m) => ({ ...m, tables: m.tables.map((t) => (t.name === name ? { ...t, ...change } : t)) });
};
const patchRelation = (change: Partial<Model["relations"][number]>): Edit => {
  return (m) => ({ ...m, relations: m.relations.map((r) => ({ ...r, ...change })) });
};
const without: Edit = (m) => deleteItem(m, "orders");
/** 消した注文を、同じ名前で作り直す */
const again =
  (change: Edit = (m) => m): Edit =>
  () =>
    change(shop);
const at =
  (x: number, y: number, name = "orders"): Edit =>
  (m) =>
    moveTables(m, { [name]: { x, y } });
/** ファイルに、位置を書かない */
const unplaced =
  (name: string): Edit =>
  (m) => ({
    ...m,
    layout: Object.fromEntries(Object.entries(m.layout).filter(([key]) => key !== name)),
  });
const renamed: Edit = (m) => renameTable(m, "orders", "purchases");
const PAIR: Pairing = { object: "table", mine: "purchases", theirs: "orders" };
const name = (id: string) => id.endsWith(":name") && id.startsWith("table:");
const description = (id: string) => id.endsWith(":description");
const HOME = shop.layout.orders;

describe("ほかで消えて、作り直されたテーブルの位置", () => {
  test("別の位置に作り直されたら、位置の変化を知らせ、前の位置に戻せる", () => {
    const s = new Screen().outside(without).outside(again(at(900, 700)));
    expect(s.said).toEqual(["図の位置: 1 テーブル"]);
    s.edit((m) => returnMoved(m, s.remaining as Remaining));
    expect(s.present.layout).toEqual(shop.layout);
    expect(s.remaining).toBeUndefined();
  });

  test("ビューも同じ。中身も変わっていれば、どちらも知らせる", () => {
    const view = { name: "v", sql: ["select id from orders"], columns: [{ name: "id" }] };
    const start = startLineage(placeAdded({ ...shop, views: [view] }));
    const s = new Screen(start)
      .outside((m) => deleteItem(m, "v"))
      .outside(() => at(900, 700, "v")({ ...start, views: [{ ...view, comment: "x" }] }));
    expect(s.said).toEqual(["変更: v", "図の位置: 1 ビュー"]);
    s.edit((m) => returnMoved(m, s.remaining as Remaining));
    expect(s.said).toEqual(["変更: v"]);
    expect(s.revert(description).remaining).toBeUndefined();
    expect(s.present.layout).toEqual(start.layout);
  });

  test("同じ位置に作り直されたら知らせない。あとで自分が動かしたら、そのままにする", () => {
    expect(new Screen().outside(without).outside(again()).remaining).toBeUndefined();
    const s = new Screen()
      .outside(without)
      .outside(again(at(900, 700)))
      .edit(at(10, 700));
    expect(s.remaining).toBeUndefined();
  });

  test("続けてほかで動いても、もとの位置に戻せる", () => {
    const s = new Screen()
      .outside(without)
      .outside(again(at(900, 700)))
      .edit((m) => updateTable(m, "customers", { comment: "人の編集" }))
      .outside(at(900, 900));
    expect(s.said).toEqual(["図の位置: 1 テーブル"]);
    s.edit((m) => returnMoved(m, s.remaining as Remaining));
    expect(s.present.layout.orders).toEqual(HOME);
    expect(s.remaining).toBeUndefined();
  });
});

describe("ほかで改名されたテーブルの位置", () => {
  const lost = () => new Screen().outside((m) => unplaced("purchases")(renamed(m)));

  test("位置が書かれていなければ、名前を戻すと、前の位置に戻る", () => {
    const s = lost();
    expect(s.present.layout.purchases).not.toEqual(HOME);
    s.revert(name, PAIR);
    expect(s.present.layout).toEqual(shop.layout);
    expect(s.remaining).toBeUndefined();
  });

  test("前の位置に、ほかのものがあれば、近くの空いた場所に戻す", () => {
    const s = lost().edit(at(HOME?.x ?? 0, HOME?.y ?? 0, "customers"));
    s.revert(name, PAIR);
    const [a, b] = [s.present.layout.orders, s.present.layout.customers];
    expect(b).toEqual(HOME);
    expect(a).not.toEqual(b);
    expect(Math.hypot((a?.x ?? 0) - (b?.x ?? 0), (a?.y ?? 0) - (b?.y ?? 0))).toBeLessThan(400);
    expect(s.remaining).toBeUndefined();
  });

  test("一緒に戻すテーブルは、改名したテーブルがふさいでいた、前の位置に戻る", () => {
    const s = new Screen().outside((m) => ({
      ...unplaced("purchases")(renamed(deleteItem(m, "customers"))),
      relations: [],
    }));
    s.revert(all, PAIR);
    expect(s.present.layout).toEqual(shop.layout);
    expect(design(s.present)).toEqual(design(shop));
  });

  test("あとで自分が動かしていれば、動かした場所のままにする", () => {
    const s = lost()
      .edit(at(10, 700, "purchases"))
      .revert(name, PAIR);
    expect(s.present.layout.orders).toEqual({ x: 10, y: 700 });
    expect(s.remaining).toBeUndefined();
  });

  test("名前のほかだけを戻したら、動かさない", () => {
    const s = new Screen().outside((m) =>
      unplaced("purchases")(renamed(updateTable(m, "orders", { comment: "x" }))),
    );
    const { layout } = s.present;
    expect(s.revert(description, PAIR).present.layout).toEqual(layout);
    s.revert(name, PAIR);
    expect(s.present.layout).toEqual(shop.layout);
    expect(s.remaining).toBeUndefined();
  });

  test("別の位置が書かれていたら、それもほかの変更なので、名前を戻しても、位置の知らせは残す", () => {
    const s = new Screen().outside((m) => at(900, 700, "purchases")(renamed(m))).revert(name, PAIR);
    expect(s.present.layout.orders).toEqual({ x: 900, y: 700 });
    expect(s.said).toEqual(["図の位置: 1 テーブル"]);
    s.edit((m) => returnMoved(m, s.remaining as Remaining));
    expect(s.present.layout).toEqual(shop.layout);
    expect(s.remaining).toBeUndefined();
  });

  test("自分で名前を戻しても、位置の知らせは残る", () => {
    const s = lost().edit((m) => renameTable(m, "purchases", "orders"));
    expect(s.said).toEqual(["図の位置: 1 テーブル"]);
  });

  test("ビューも、前の位置に戻る", () => {
    const view = { name: "v", sql: ["select id from orders"], columns: [{ name: "id" }] };
    const start = startLineage(at(300, 900, "v")(placeAdded({ ...shop, views: [view] })));
    const s = new Screen(start).outside((m) => unplaced("w")(renameView(m, "v", "w")));
    expect(s.present.layout.w).not.toEqual(start.layout.v);
    s.revert((id) => id.startsWith("view:") && id.endsWith(":name"), {
      object: "view",
      mine: "w",
      theirs: "v",
    });
    expect(s.present.layout).toEqual(start.layout);
    expect(s.remaining).toBeUndefined();
  });
});

describe("別のものとして現れても、自分があとで書いた分は残す", () => {
  const theirs = { logicalName: "受注" };
  const mine = { comment: "人の編集" };
  const both = { logicalName: "注文", comment: "人の編集" };

  test("改名として扱ったテーブルの、論理名とコメント", () => {
    const s = new Screen()
      .outside((m) => renamed(updateTable(m, "orders", theirs)))
      .edit((m) => updateTable(m, "purchases", mine))
      .revert(description, PAIR);
    expect(tableOf(s.present, "purchases")).toMatchObject(both);
    s.revert(name, PAIR);
    expect(tableOf(s.present, "orders")).toMatchObject(both);
    expect(s.remaining).toBeUndefined();
  });

  test("名前を先に戻してから、論理名とコメントを戻す", () => {
    const s = new Screen()
      .outside((m) => renamed(updateTable(m, "orders", theirs)))
      .edit((m) => updateTable(m, "purchases", mine))
      .revert(name, PAIR);
    expect(s.said).toEqual(["変更: 受注"]);
    s.revert(description);
    expect(tableOf(s.present, "orders")).toMatchObject(both);
    expect(s.remaining).toBeUndefined();
  });

  test("改名と、論理名の変更が、別々に反映されたとき", () => {
    const s = new Screen()
      .outside(renamed)
      .edit((m) => updateTable(m, "purchases", mine))
      .outside((m) => updateTable(m, "purchases", theirs))
      .revert(description, PAIR);
    expect(tableOf(s.present, "purchases")).toMatchObject(both);
  });

  test("自分もさらに改名していたとき", () => {
    const s = new Screen()
      .outside((m) => renamed(updateTable(m, "orders", theirs)))
      .edit((m) => updateTable(renameTable(m, "purchases", "deals"), "deals", mine))
      .revert(description, { ...PAIR, mine: "deals" });
    expect(tableOf(s.present, "deals")).toMatchObject(both);
  });

  const COLUMN: Pairing = { object: "column", table: "orders", mine: "amount", theirs: "total" };
  const amount = (m: Model, table = "orders") =>
    tableOf(m, table).columns.find((c) => c.name === "amount" || c.name === "total");
  test("改名として扱ったカラムの、論理名とコメント", () => {
    const s = new Screen()
      .outside((m) =>
        renameColumn(
          updateColumn(m, "orders", "total", { logicalName: "金額" }),
          "orders",
          "total",
          "amount",
        ),
      )
      .edit((m) => updateColumn(m, "orders", "amount", mine))
      .revert((id) => id.startsWith("column:") && description(id), COLUMN);
    expect(amount(s.present)).toMatchObject({ name: "amount", logicalName: "合計金額", ...mine });
    s.revert((id) => id === "column:orders.amount:name", COLUMN);
    expect(amount(s.present)).toMatchObject({ name: "total", logicalName: "合計金額", ...mine });
    expect(s.remaining).toBeUndefined();
  });

  test("テーブルとカラムの、両方を改名として扱ったとき", () => {
    const s = new Screen()
      .outside((m) =>
        renamed(
          renameColumn(
            updateColumn(m, "orders", "total", { logicalName: "金額" }),
            "orders",
            "total",
            "amount",
          ),
        ),
      )
      .edit((m) => updateColumn(m, "purchases", "amount", mine));
    const pairs: Pairing[] = [PAIR, { ...COLUMN, table: "purchases" }];
    s.revert((id) => id.startsWith("column:") && description(id), ...pairs);
    expect(amount(s.present, "purchases")).toMatchObject({ logicalName: "合計金額", ...mine });
  });

  test("改名として扱ったテーブルの、リレーション、主キー、インデックス", () => {
    const [index] = tableOf(shop, "orders").indexes ?? [];
    const cases: [Edit, Edit, string][] = [
      [patchRelation({ onDelete: "cascade" }), patchRelation({ onUpdate: "cascade" }), "relation:"],
      [
        (m) => patch("orders", { primaryKey: { columns: ["id"], name: "k" } })(m),
        (m) => {
          const [t] = m.tables.filter((x) => x.name !== "customers");
          const columns = ["id", "customer_id"];
          return patch(t?.name ?? "", { primaryKey: { ...t?.primaryKey, columns } })(m);
        },
        "primaryKey:",
      ],
      [
        (m) => patch("orders", { indexes: [{ ...index, unique: true } as never] })(m),
        (m) => {
          const [t] = m.tables.filter((x) => x.name !== "customers");
          const indexes = t?.indexes?.map((i) => ({ ...i, columns: [...i.columns, { name: "id" }] }));
          return patch(t?.name ?? "", { indexes: indexes ?? [] })(m);
        },
        "index:",
      ],
    ];
    for (const [outside, edit, id] of cases) {
      const s = new Screen()
        .outside((m) => renamed(outside(m)))
        .edit(edit)
        .revert((x) => x.startsWith(id), PAIR)
        .revert(name, PAIR);
      expect(design(s.present), id).toEqual(design(edit(shop)));
      expect(s.remaining, id).toBeUndefined();
    }
  });

  test("消えて、同じ名前で作り直されたテーブルとカラム", () => {
    const table = new Screen()
      .outside(without)
      .outside(again((m) => updateTable(m, "orders", theirs)))
      .edit((m) => updateTable(m, "orders", mine))
      .revert(description);
    expect(tableOf(table.present, "orders")).toMatchObject(both);
    expect(table.remaining).toBeUndefined();
    const column = new Screen()
      .outside((m) => deleteColumn(m, "orders", "total"))
      .outside(again((m) => updateColumn(m, "orders", "total", { logicalName: "金額" })))
      .edit((m) => updateColumn(m, "orders", "total", mine))
      .revert(description);
    expect(amount(column.present)).toMatchObject({ logicalName: "合計金額", ...mine });
    expect(column.remaining).toBeUndefined();
  });

  test("消えて、同じ名前で作り直されたリレーション", () => {
    const s = new Screen()
      .outside((m) => ({ ...m, relations: [] }))
      .outside(again(patchRelation({ onDelete: "cascade" })))
      .edit(patchRelation({ onUpdate: "cascade" }))
      .revert((id) => id.startsWith("relation:"));
    expect(s.present.relations).toEqual(patchRelation({ onUpdate: "cascade" })(shop).relations);
    expect(s.remaining).toBeUndefined();
  });

  test("ほかの変更をすべて戻したテーブルに、あとで書いた分は、ほかの変更に数えない", () => {
    const s = new Screen()
      .outside((m) => updateTable(renamed(updateTable(m, "orders", theirs)), "customers", { comment: "x" }))
      .revert((id) => id.startsWith("table:purchases"), PAIR);
    expect(s.said).toEqual(["変更: 顧客"]);
    s.edit((m) => updateTable(m, "orders", { logicalName: "ご注文" }));
    expect(s.said).toEqual(["変更: 顧客"]);
  });

  test("論理名だけを戻したあとに書いた論理名も、ほかの変更に数えない", () => {
    const s = new Screen()
      .outside(without)
      .outside(
        again((m) =>
          updateColumn(updateTable(m, "orders", theirs), "orders", "total", { logicalName: "金額" }),
        ),
      )
      .revert((id) => id === "table:orders:description")
      .edit((m) => updateTable(m, "orders", { logicalName: "ご注文" }))
      .revert((id) => id.startsWith("column:"));
    expect(tableOf(s.present, "orders").logicalName).toBe("ご注文");
    expect(s.remaining).toBeUndefined();
  });

  test("改名として扱うのをやめると、消えて増えたものに戻り、自分の編集は残る", () => {
    const s = new Screen()
      .outside((m) => renamed(updateTable(m, "orders", theirs)))
      .edit((m) => updateTable(m, "purchases", mine));
    const ids = () => [...s.plan().differences.keys()];
    const before = ids();
    expect([...s.plan(PAIR).differences.keys()]).toContain("table:purchases:name");
    expect(ids()).toEqual(before);
    expect(s.plan().other.model).toBe(shop);
    expect(s.said).toEqual(["削除: 注文", "追加: 受注", "リレーション 2 本"]);
  });

  test("自分だけが書いた行を選ぶと、その編集が戻る", () => {
    const s = new Screen()
      .outside(renamed)
      .edit((m) => updateTable(m, "purchases", mine))
      .revert(description, PAIR);
    expect(tableOf(s.present, "purchases").comment).toBeUndefined();
  });

  test("自分が足したカラムを、ほかの変更に数えない", () => {
    const s = new Screen()
      .outside((m) => updateTable(renamed(m), "customers", { comment: "x" }))
      .revert(name, PAIR)
      .edit((m) => addColumn(m, "orders"));
    expect(s.said).toEqual(["変更: 顧客"]);
  });
});

describe("消えたり改名されたりする前に、自分がした編集", () => {
  const noted: Edit = (m) => updateTable(m, "customers", { comment: "x" });
  const mine: Edit = (m) => updateTable(m, "orders", { comment: "人の編集" });
  /** 確認していない変更が 1 つ残っているところから始める */
  const start = (edit: Edit) => new Screen().outside(noted).edit(edit);
  const own = { x: 472, y: 211 };

  test("自分で動かした位置に作り直されたら、位置の変化は知らせない", () => {
    const s = start(at(own.x, own.y));
    const before = s.present;
    s.outside(without).outside(() => before);
    expect(s.said).toEqual(["変更: 顧客"]);
  });

  test("自分で動かした位置のまま改名されたら、名前を戻しても、位置の変化は知らせない", () => {
    const s = start(at(own.x, own.y)).outside(renamed).revert(name, PAIR);
    expect(s.said).toEqual(["変更: 顧客"]);
    expect(s.present.layout.orders).toEqual(own);
  });

  test("ほかで動いたあとに消え、同じ位置に作り直されても、位置の変化は知らせる", () => {
    const s = new Screen().outside(at(900, 700));
    const before = s.present;
    s.outside(without).outside(() => before);
    expect(s.said).toEqual(["図の位置: 1 テーブル"]);
  });

  test("改名の前に自分が書いたコメントも残す", () => {
    const s = start(mine)
      .outside((m) => renamed(updateTable(m, "orders", { logicalName: "受注" })))
      .revert(description, PAIR);
    expect(tableOf(s.present, "purchases")).toMatchObject({ logicalName: "注文", comment: "人の編集" });
  });

  test("同じ内容に戻ったら、ほかの変更に数えない。前からのほかの変更は残す", () => {
    const s = start(mine);
    const before = s.present;
    s.outside(without).outside(() => before);
    expect(s.said).toEqual(["変更: 顧客"]);
    const both = start(mine).outside((m) => updateTable(m, "orders", { logicalName: "受注" }));
    const later = both.present;
    both.outside(without).outside(() => later);
    expect(both.said).toEqual(["変更: 顧客、受注"]);
    both.revert((id) => id === "table:orders:description");
    expect(tableOf(both.present, "orders")).toMatchObject({ logicalName: "注文", comment: "人の編集" });
  });

  test("消えて、同じ内容に戻り、もう一度消えたら、知らせる", () => {
    const s = new Screen().outside(noted);
    const before = s.present;
    s.outside(without)
      .outside(() => before)
      .outside(without);
    expect(s.said).toEqual(["削除: 注文", "変更: 顧客", "リレーション 1 本"]);
    const column = new Screen().outside(noted);
    const whole = column.present;
    const less: Edit = (m) => deleteColumn(m, "orders", "total");
    column
      .outside(less)
      .outside(() => whole)
      .outside(less);
    expect(column.said).toEqual(["変更: 顧客、注文"]);
  });

  test("消えて作り直されたリレーションも、もう一度消えたら、知らせる", () => {
    const none: Edit = (m) => ({ ...m, relations: [] });
    const s = new Screen().outside(noted);
    const before = s.present;
    s.outside(none)
      .outside(() => before)
      .outside(none);
    expect(s.said).toEqual(["変更: 顧客", "リレーション 1 本"]);
  });
});

test("改名されたテーブルのキーが、消え、戻り、また消えたら、名前を戻したあとも知らせる", () => {
  const { indexes } = tableOf(shop, "orders");
  const s = new Screen()
    .outside(renamed)
    .outside(patch("purchases", { indexes: [] }))
    .outside(patch("purchases", { indexes: indexes ?? [] }))
    .outside(patch("purchases", { indexes: [] }))
    .revert(name, PAIR);
  expect(s.said).toEqual(["変更: 注文"]);
});

test("前のものが残っていれば、同じ名前のものが現れても組にしない", () => {
  const before = startLineage({ ...shop });
  const kept = follow(before, (m) => renameTable(m, "orders", "deals"));
  const extra = { name: "orders", columns: [{ name: "id", type: "bigint" }] };
  const more = follow(kept, (m) => ({ ...m, tables: [...m.tables, extra] }));
  expect(sameBetween(more, before, []).size).toBe(0);
  const gone = follow(more, (m) => deleteItem(m, "deals"));
  expect(sameBetween(gone, before, []).size).toBe(2);
});

test("消えたカラムが、テーブルの改名と一緒に戻ったときも、自分が書いたコメントは残す", () => {
  const back: Edit = (m) => {
    const { columns } = updateColumn(shop, "orders", "total", { logicalName: "金額" }).tables[1] as Table;
    return renamed(patch("orders", { columns })(m));
  };
  const s = new Screen()
    .outside((m) => deleteColumn(m, "orders", "total"))
    .outside(back)
    .edit((m) => updateColumn(m, "purchases", "total", { comment: "人の編集" }))
    .revert((id) => id === "column:purchases.total:description", PAIR);
  const total = tableOf(s.present, "purchases").columns.find((c) => c.name === "total");
  expect(total).toMatchObject({ logicalName: "合計金額", comment: "人の編集" });
});

describe("組になったあとの、自分の改名", () => {
  test("別の位置に作り直されたテーブルを改名しても、位置の知らせは残り、戻せる", () => {
    const s = new Screen()
      .outside(without)
      .outside(again(at(520, 300)))
      .edit((m) => renameTable(m, "orders", "deals"));
    expect(s.said).toEqual(["図の位置: 1 テーブル"]);
    // 自分の改名だと分かっているので、消えて増えたものとしては出さない
    expect([...s.plan().differences.keys()]).toEqual(["table:deals:name"]);
    s.edit((m) => returnMoved(m, s.remaining as Remaining));
    expect(s.present.layout.deals).toEqual(HOME);
    expect(s.remaining).toBeUndefined();
  });

  test("名前を戻したあとに、もう一度改名しても、位置の知らせは残る", () => {
    const s = new Screen()
      .outside((m) => at(900, 700, "purchases")(renamed(m)))
      .revert(name, PAIR)
      .edit((m) => renameTable(m, "orders", "deals"));
    expect(s.said).toEqual(["図の位置: 1 テーブル"]);
  });

  test("自分が改名したあとに、同じ名前のものがほかで増えても、別のものとみなす", () => {
    const extra = { name: "orders", columns: [{ name: "id", type: "bigint" }] };
    const s = new Screen()
      .outside((m) => updateTable(m, "customers", { comment: "x" }))
      .edit((m) => renameTable(m, "orders", "deals"))
      .outside((m) => ({ ...m, tables: [...m.tables, extra] }));
    expect(s.said).toEqual(["追加: orders", "変更: 顧客"]);
  });

  test("重なっていたテーブルを、自分の改名と一緒に戻しても、前の位置に戻る", () => {
    const start = startLineage(at(440, 100, "customers")(shop));
    const s = new Screen(start)
      .outside((m) => deleteItem(m, "customers"))
      .edit((m) => renameTable(m, "orders", "deals"))
      .revert(all);
    expect(s.present.layout).toEqual(start.layout);
  });
});

describe("新しい名前で先に増え、あとで古いほうが消えたとき", () => {
  const added: Edit = (m) => {
    const table = { ...tableOf(m, "orders"), name: "purchases", logicalName: "受注" };
    return { ...m, tables: [...m.tables, table] };
  };
  const mine: Edit = (m) => updateTable(m, "purchases", { comment: "人の編集" });

  test("改名として扱えば、自分の編集は残り、前の位置に戻る", () => {
    const s = new Screen().outside(added).outside(without).edit(mine).revert(description, PAIR);
    expect(tableOf(s.present, "purchases")).toMatchObject({ logicalName: "注文", comment: "人の編集" });
    s.revert(name, PAIR);
    expect(s.present.layout).toEqual(shop.layout);
  });

  test("古いほうに、消える前に自分が書いたコメントは、ほかの変更に数えない", () => {
    const s = new Screen()
      .outside((m) => updateTable(m, "customers", { comment: "x" }))
      .edit((m) => updateTable(m, "orders", { comment: "人の編集" }))
      .outside(added)
      .outside(without)
      .revert(description, PAIR);
    expect(tableOf(s.present, "purchases")).toMatchObject({ logicalName: "注文", comment: "人の編集" });
  });

  test("カラムも同じ", () => {
    const column = { name: "amount", type: "numeric(12,0)", logicalName: "金額" };
    const s = new Screen()
      .outside((m) => patch("orders", { columns: [...tableOf(m, "orders").columns, column] })(m))
      .outside((m) => deleteColumn(m, "orders", "total"))
      .edit((m) => updateColumn(m, "orders", "amount", { comment: "人の編集" }))
      .revert((id) => id === "column:orders.amount:description", {
        object: "column",
        table: "orders",
        mine: "amount",
        theirs: "total",
      });
    const amount = tableOf(s.present, "orders").columns.find((c) => c.name === "amount");
    expect(amount).toMatchObject({ logicalName: "合計金額", comment: "人の編集" });
  });
});

// 種を理由に入れるので、失敗したら同じ種で繰り返せる
describe("どの項目を、どちらが変えていても、ほかで変わった項目だけが戻る", () => {
  /** テーブルとカラムの名前を、ところどころ変える */
  const scatter = (model: Model, rand: () => number) => {
    const pairs: Pairing[] = [];
    const edits: Edit[] = [];
    for (const t of model.tables) {
      const mine = rand() < 0.6 ? `${t.name}_zz` : t.name;
      if (mine !== t.name) {
        pairs.push({ object: "table", mine, theirs: t.name });
        edits.push((m) => renameTable(m, t.name, mine));
      }
      for (const c of t.columns) {
        if (rand() > 0.3) continue;
        pairs.push({ object: "column", table: mine, mine: `${c.name}_zz`, theirs: c.name });
        edits.push((m) => renameColumn(m, mine, c.name, `${c.name}_zz`));
      }
    }
    return { pairs, move: (m: Model) => edits.reduce((x, edit) => edit(x), m) };
  };
  const run = async (base: () => Model, how: "renamed" | "again", from: number) => {
    let mixed = 0;
    await withSeeds(from, 6, (rand) => {
      const model = startLineage(placeAdded(read(base())));
      const { pairs, move } = how === "renamed" ? scatter(model, rand) : { pairs: [], move: (m: Model) => m };
      const moved = move(model);
      const rate = 0.1 + rand() * 0.4;
      const pick = (by: string) => {
        const flags = changesIn(model, by).map(() => rand() < rate);
        const from = (m: Model) => changesIn(m, by).filter((_, i) => flags[i]);
        return { before: from(model), after: from(moved) };
      };
      const apply = (list: readonly Change[]) => (m: Model) => list.reduce((x, c) => c.apply(x), m);
      const [outside, mine] = [pick("x"), pick("y")];
      // 半分ずつ、交互に変える。インデックスは、どちらが変えても同じ値になり、あとから変えたことにならないので、
      // ほかの変更を先にする。初めの反映では、ところどころ、位置を書かない
      const half = (list: readonly Change[], n: 0 | 1, index?: 0 | 1) =>
        apply(list.filter((c, i) => ((c.row.startsWith("index:") ? index : undefined) ?? i % 2) === n));
      const hidden = moved.tables.filter(() => rand() < 0.3).map((t) => t.name);
      // ところどころ、消えたり改名されたりする前にも、自分が編集しておく
      const s = new Screen(model).outside((m) => ({ ...m, name: `${m.name} x` }));
      const early = rand() < 0.5;
      if (early) s.edit(half(mine.before, 0, 1));
      const before = s.present;
      if (how === "again") {
        const gone = model.tables.filter(() => rand() < 0.6).map((t) => t.name);
        s.outside((m) => gone.reduce(deleteItem, m));
      }
      s.outside(() => hidden.reduce((m, x) => unplaced(x)(m), move(half(outside.before, 0, 0)(before))));
      if (!early) s.edit(half(mine.after, 0, 1));
      s.outside(half(outside.after, 1, 0)).edit(half(mine.after, 1, 1));
      const clash = (list: readonly Change[], c: Change) =>
        list.some((x) => x.row === c.row && x.field === c.field);
      const kept = mine.before.filter((c) => !clash(outside.before, c));
      const only = mine.after.filter((c) => !outside.after.some((x) => x.row === c.row));
      const rows = new Set(only.map((c) => c.row));
      mixed += mine.after.filter((c) => !clash(outside.after, c) && !rows.has(c.row)).length;
      // 自分だけが変えた行は選ばない
      const theirs = { kind: "checked", database: model.database } as const;
      const own = compareWith(
        apply(only)(moved),
        { model: moved, skipped: [], theirs },
        renamesFrom([], moved, moved),
      );
      const ownIds = new Set(own.differences.map((d) => d.id));
      if (s.plan(...pairs).differences.size === ownIds.size) return;
      s.revert((id) => !ownIds.has(id), ...pairs);
      const flat = (m: Model) => ({ ...design(m), layout: {} });
      expect(flat(s.present)).toEqual(flat(apply(kept)(model)));
      if (s.remaining) s.edit((m) => returnMoved(m, s.remaining as Remaining));
      expect(s.said).toEqual([]);
      const origin = new Map(pairs.filter((p) => p.object === "table").map((p) => [p.mine, p.theirs]));
      const nearby = new Set(hidden.map((x) => origin.get(x) ?? x));
      for (const [table, place] of Object.entries(model.layout)) {
        const now = s.present.layout[table] ?? { x: Number.NaN, y: 0 };
        // 自分の編集で隣が広がっていると、前の位置がふさがり、近くに置かれることがある
        if (!nearby.has(table)) expect(now, table).toEqual(place);
        else expect(Math.hypot(now.x - place.x, now.y - place.y), table).toBeLessThan(1000);
      }
    });
    expect(mixed).toBeGreaterThan(5);
  };
  // 混んだ環境でも時間切れにならないよう、種を 2 つに分ける
  const parts = BASES.flatMap(([title, base]) => [1, 7].map((from) => [title, from, base] as const));
  test.each(parts)("ほかで改名され、改名として扱ったとき: %s、種 %i から", (_, from, base) =>
    run(base, "renamed", from),
  );
  test.each(parts)("ほかで消えて、作り直されたとき: %s、種 %i から", (_, from, base) =>
    run(base, "again", from),
  );
});
