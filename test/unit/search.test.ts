import { expect, test } from "vitest";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { buildIndex, search } from "../../src/core/search.ts";
import { generateModel } from "../generate.ts";

const model: Model = {
  ...emptyModel("x"),
  tables: [
    {
      name: "order_items",
      logicalName: "注文明細",
      columns: [
        { name: "order_id", type: "bigint" },
        { name: "quantity", logicalName: "数量", type: "integer" },
      ],
    },
    {
      name: "orders",
      logicalName: "注文",
      columns: [
        { name: "id", type: "bigint" },
        { name: "email", logicalName: "連絡先", type: "text", comment: "受付の控えを送る" },
      ],
    },
    {
      name: "users",
      comment: "注文する人",
      columns: [
        { name: "email", type: "text" },
        { name: "orders", type: "integer" },
      ],
    },
  ],
};
const find = (query: string, recent: string[] = []) =>
  search(buildIndex(model), query, recent).map((h) => (h.column ? `${h.table}.${h.column}` : h.table));

test("完全一致、前方一致、部分一致の順に並べ、同じならテーブルを先にする", () => {
  expect(find("orders")).toEqual(["orders", "users.orders"]);
  expect(find("order")).toEqual(["orders", "order_items", "users.orders", "order_items.order_id"]);
  expect(find("item")).toEqual(["order_items"]);
});

test("論理名とコメントからも探す。コメントだけに含むものは最後にする", () => {
  expect(find("注文")).toEqual(["orders", "order_items", "users"]);
  expect(find("連絡")).toEqual(["orders.email"]);
  expect(find("控え")).toEqual(["orders.email"]);
});

test("空白で区切ると、両方を含むものに絞る。カラムは、テーブルの名前でも絞れる", () => {
  expect(find("order email")).toEqual(["orders.email"]);
  expect(find("users.email")).toEqual(["users.email"]);
  expect(find("order nothing")).toEqual([]);
});

test("大文字と小文字、全角と半角を区別しない", () => {
  expect(find("ORDERS")[0]).toBe("orders");
  expect(find("ｏｒｄｅｒｓ")[0]).toBe("orders");
});

test("空のときは、最近見た順のあとに、残りのテーブルを並べる", () => {
  expect(find("", ["users", "gone", "orders"])).toEqual(["users", "orders", "order_items"]);
  expect(find("  ", [])).toEqual(["order_items", "orders", "users"]);
});

test("大きなモデルでも、候補は決まった数まで", () => {
  const index = buildIndex(generateModel(300));
  expect(search(index, "i", []).length).toBe(50);
});
