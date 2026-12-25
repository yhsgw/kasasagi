import { expect, test } from "vitest";
import { type Box, lineCount, roomBelow } from "../../src/core/geometry.ts";

const box = (x: number, y: number, width = 100, height = 50): Box => ({ x, y, width, height });
const room = (t: Box, ...others: Box[]) => roomBelow([t, ...others], [t], 160)[0];

test("枠の下に、何もない高さを求める", () => {
  const t = box(0, 0);
  expect(room(t)).toBe(160);
  expect(room(t, box(50, 90), box(0, 300))).toBe(40);
  // 横にずれているもの、上にあるものは関係ない
  expect(room(t, box(100, 60), box(-100, 60), box(0, -80))).toBe(160);
  // すき間なし、重ねて置いたもの
  expect(room(t, box(0, 50))).toBe(0);
  expect(room(t, box(20, 30))).toBe(0);
  expect(roomBelow([], [], 160)).toEqual([]);
});

test("1000 テーブルでも、すぐに求まる", () => {
  const boxes = Array.from({ length: 1000 }, (_, i) => box((i % 32) * 150, Math.floor(i / 32) * 100));
  const started = performance.now();
  expect(new Set(roomBelow(boxes, boxes, 160))).toEqual(new Set([50, 160]));
  expect(performance.now() - started).toBeLessThan(200);
});

test("折り返したときの行数を見積もる", () => {
  expect(lineCount("注文", 100, 20)).toBe(1);
  expect(lineCount("注文明細", 50, 20)).toBe(2);
  // 「ー」は行の先頭に来ない: 業務 / テー / ブル / 14
  expect(lineCount("業務テーブル14", 65, 20)).toBe(3);
  expect(lineCount("業務テーブル14", 55, 20)).toBe(4);
  // 長い英数字は、枠の幅で折る
  expect(lineCount("customer_order_items", 60, 20)).toBe(4);
  expect(lineCount("", 60, 20)).toBe(1);
});
