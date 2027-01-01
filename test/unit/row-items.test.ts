import { describe, expect, test } from "vitest";
import { carryKeys, type Keyed } from "../../src/web/row-items.ts";

/** 新しい見分けは、new1、new2… になる */
function carry(before: readonly Keyed[], now: readonly { name: string }[]) {
  let count = 0;
  return carryKeys(before, now, () => `new${++count}`).map(({ key }) => key);
}
const [a, b, c] = [{ name: "a" }, { name: "b" }, { name: "c" }];
const before: Keyed[] = [
  { of: a, key: "A" },
  { of: b, key: "B" },
  { of: c, key: "C" },
];

describe("番号のない行の見分け", () => {
  test("追加、削除、並べ替えでは、残ったものの見分けは変わらない", () => {
    expect(carry(before, [a, b, c])).toEqual(["A", "B", "C"]);
    expect(carry(before, [b, c])).toEqual(["B", "C"]);
    expect(carry(before, [c, a, b])).toEqual(["C", "A", "B"]);
    expect(carry(before, [a, b, c, { name: "d" }])).toEqual(["A", "B", "C", "new1"]);
  });

  test("中身が変わっても、改名しても、同じものだと分かる", () => {
    expect(carry(before, [a, { name: "b" }, c])).toEqual(["A", "B", "C"]);
    expect(carry(before, [a, { name: "x" }, c])).toEqual(["A", "B", "C"]);
  });

  test("数が変わって名前も違うものは、別のもの", () => {
    expect(carry(before, [a, { name: "x" }])).toEqual(["A", "new1"]);
  });

  test("同じ名前のものが 2 つあっても、1 つを消したときに取り違えない", () => {
    const [first, second] = [{ name: "k" }, { name: "k" }];
    const same: Keyed[] = [
      { of: first, key: "1" },
      { of: second, key: "2" },
    ];
    expect(carry(same, [second])).toEqual(["2"]);
    expect(carry(same, [first, { name: "k" }])).toEqual(["1", "2"]);
  });
});
