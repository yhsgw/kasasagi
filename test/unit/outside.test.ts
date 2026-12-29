// 開いている間にほかで変わったファイルを、画面のモデルに反映する。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { deleteItem, moveTables, renameTable, updateTable } from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import {
  addUnchecked,
  bring,
  describeOutside,
  type Remaining,
  remainingOf,
  reuse,
  sameDesign,
  type Unchecked,
} from "../../src/core/outside.ts";
import { translator } from "../../src/i18n/message.ts";
import { generateModel, withViews } from "../generate.ts";

const shop = parseModel(readFileSync("examples/shop.kasasagi.json", "utf8"));
const read = (m: Model) => parseModel(serializeModel(m));
const kinds = (left: Remaining | undefined) =>
  Object.fromEntries([...(left?.change.items ?? [])].map(([name, { how }]) => [name, how]));
const at = (m: Model, name: string) => m.layout[name];
const move = (m: Model, name: string, x: number) => moveTables(m, { [name]: { x, y: 80 } });

test("変えた 1 つだけを新しくし、ほかは前のものを使い回す", () => {
  const before = withViews(generateModel(60), 6);
  const target = before.tables[7]?.name as string;
  const after = reuse(before, read(updateTable(before, target, { comment: "x" })));
  expect(after.tables.filter((t) => !before.tables.includes(t)).map((t) => t.name)).toEqual([target]);
  expect(after.views.every((v) => before.views.includes(v))).toBe(true);
  expect(after.relations.every((r) => before.relations.includes(r))).toBe(true);
  expect(kinds(remainingOf(addUnchecked(undefined, before, after), after))).toEqual({ [target]: "changed" });
});

test("書き方と並び順だけが違うファイルは、変わっていないとみなす", () => {
  const before = generateModel(20);
  expect(reuse(before, read(before))).toBe(before);
  const mixed = { ...read(before), tables: read(before).tables.toReversed() };
  expect(reuse(before, mixed)).toBe(before);
  // 画面で編集すると、既定の値が明示されることがある
  const [first, ...rest] = before.tables;
  const explicit = { ...first, columns: first?.columns.map((c) => ({ ...c, notNull: c.notNull ?? false })) };
  const edited = { ...before, tables: [explicit, ...rest] } as Model;
  expect(reuse(edited, read(edited))).toBe(edited);
});

test.each<[string, (m: Model) => Model]>([
  ["モデルの名前", (m) => ({ ...m, name: "x" })],
  ["スキーマ", (m) => ({ ...m, schema: "x" })],
  ["型ドメイン", (m) => ({ ...m, domains: [{ name: "金額", type: "numeric(14,0)" }] })],
  ["リレーション", (m) => ({ ...m, relations: [] })],
  ["図の位置", (m) => move(m, "orders", 1)],
  ["位置の書かれていないもの", (m) => ({ ...m, layout: {} })],
])("%s だけの違いも見落とさない", (_title, change) => {
  expect(reuse(shop, read(change(shop)))).not.toBe(shop);
});

test("図の配置だけの違いかどうかを見分ける", () => {
  expect(sameDesign(shop, move(shop, "orders", 1))).toBe(true);
  expect(sameDesign(shop, renameTable(renameTable(shop, "orders", "x"), "x", "orders"))).toBe(true);
  expect(sameDesign(shop, updateTable(shop, "orders", { comment: "x" }))).toBe(false);
  expect(sameDesign(shop, { ...shop, name: "x" })).toBe(false);
});

describe("反映", () => {
  const renamed = read(updateTable(shop, "orders", { logicalName: "受注" }));

  test("保存していない編集がなければ、ファイルと同じ内容になり、未保存にならない", () => {
    const { saved, present } = bring(shop, shop, renamed);
    expect(present).toBe(saved);
    expect(serializeModel(present)).toBe(serializeModel(renamed));
    expect(bring(shop, shop, read(shop))).toEqual({ saved: shop, present: shop });
    expect(bring(shop, shop, read(shop)).present).toBe(shop);
  });

  test("人が動かした位置だけを、保存していない編集として残す", () => {
    const mine = move(shop, "orders", 900);
    const file = move(renamed, "customers", 300);
    const { saved, present } = bring(shop, mine, file);
    expect(serializeModel(saved)).toBe(serializeModel(file));
    expect([at(present, "orders")?.x, at(present, "customers")?.x]).toEqual([900, 300]);
    expect(present.tables).toBe(saved.tables);
    // 中身が変わっていなければ、画面の内容はそのまま
    expect(bring(shop, mine, read(shop))).toEqual({ saved: shop, present: mine });
    expect(bring(shop, mine, read(shop)).present).toBe(mine);
  });

  test("動かしたものと同じ位置がファイルに書かれていれば、未保存は残らない", () => {
    const { saved, present } = bring(shop, move(shop, "orders", 900), read(move(shop, "orders", 900)));
    expect(present).toBe(saved);
  });

  test("動かしたテーブルがなくなっていれば、位置も残さない", () => {
    const { saved, present } = bring(shop, move(shop, "orders", 900), read(deleteItem(shop, "orders")));
    expect(present).toBe(saved);
    expect(Object.keys(present.layout)).toEqual(["customers"]);
  });

  test("位置の書かれていないテーブルは、今の場所のままにする", () => {
    const { present } = bring(shop, shop, { ...renamed, layout: {} });
    expect(present.layout).toEqual(shop.layout);
    // 動かしていれば、動かした先に残り、未保存のままになる
    const moved = bring(shop, move(shop, "orders", 900), { ...renamed, layout: {} });
    expect(at(moved.present, "orders")?.x).toBe(900);
    expect(at(moved.saved, "orders")).toEqual(at(shop, "orders"));
  });

  test("増えたテーブルには位置を決め、ほかを動かさない", () => {
    const file = read({ ...shop, tables: [...shop.tables, { name: "coupons", columns: [] }] });
    const { present } = bring(shop, shop, file);
    expect(present.layout).toMatchObject(shop.layout);
    expect(at(present, "coupons")).toBeDefined();
  });
});

describe("まだ見ていない変更", () => {
  const seen = (...steps: Model[]) => {
    let before = shop;
    let total: Unchecked | undefined;
    for (const step of steps) {
      const { present } = bring(before, before, read(step));
      total = addUnchecked(total, before, present);
      before = present;
    }
    return total && remainingOf(total, before);
  };
  const without = deleteItem(shop, "orders");
  const changed = updateTable(shop, "orders", { comment: "x" });

  test("続けて起きた変更を、名前ごとに 1 つにまとめる", () => {
    expect(kinds(seen(without))).toEqual({ orders: "removed" });
    expect(seen(without, shop)).toBeUndefined();
    expect(kinds(seen(without, changed))).toEqual({ orders: "changed" });
    expect(kinds(seen(changed, without))).toEqual({ orders: "removed" });
    expect(kinds(seen(changed, move(changed, "orders", 5)))).toEqual({ orders: "changed" });
    expect(seen(move(shop, "orders", 5))?.moved.map(({ item }) => item.name)).toEqual(["orders"]);
    const more = { ...shop, tables: [...shop.tables, { name: "coupons", columns: [] }] };
    expect(kinds(seen(more, updateTable(more, "coupons", { comment: "x" })))).toEqual({ coupons: "added" });
    expect(seen(more, shop)).toBeUndefined();
  });

  const say = (left: Remaining | undefined, language: "ja" | "en" = "ja") =>
    describeOutside(left as Remaining).map((text) => translator(language).say(text));

  test("消えたものを初めに、名前を挙げて知らせる", () => {
    const next = updateTable(without, "customers", { comment: "x" });
    expect(say(seen({ ...next, name: "x", domains: [] }))).toEqual([
      "削除: 注文",
      "変更: 顧客",
      "リレーション 1 本",
      "型ドメイン",
      "モデルの設定",
    ]);
    expect(say(seen(move(shop, "orders", 5)))).toEqual(["図の位置: 1 テーブル"]);
    expect(say(seen(without), "en")).toEqual(["Deleted: 注文", "1 relationship"]);
  });

  test("多いときは数でまとめ、見えない文字は見える形にする", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ name: `t${i}\u202e`, columns: [] }));
    const [text] = say(seen({ ...shop, tables: [...shop.tables, ...many] }));
    expect(text).toBe("追加: t0\\u202e、t1\\u202e、t2\\u202e、t3\\u202e、t4\\u202e、ほか 3 件");
  });
});
