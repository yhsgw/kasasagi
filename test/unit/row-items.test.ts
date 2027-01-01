import { describe, expect, test } from "vitest";
import { carryKeys, inheritKey, type Keyed } from "../../src/web/row-items.ts";

type Named = { name: string };

const keysOf = (before: readonly Keyed[], now: readonly { name: string }[]) =>
  carryKeys(before, now).map(({ key }) => key);
const named = (...names: string[]) => names.map((name) => ({ name }));

describe("番号のない行の見分け", () => {
  const [a, b, c] = named("a", "b", "c") as [Named, Named, Named];
  const before = carryKeys([], [a, b, c]);
  const [A, B, C] = before.map(({ key }) => key);

  test("どれも違う見分けになる", () => {
    expect(new Set([A, B, C]).size).toBe(3);
  });

  test("追加、削除、並べ替えでは、残ったものの見分けは変わらない", () => {
    expect(keysOf(before, [a, b, c])).toEqual([A, B, C]);
    expect(keysOf(before, [b, c])).toEqual([B, C]);
    expect(keysOf(before, [c, a, b])).toEqual([C, A, B]);
    const added = keysOf(before, [a, b, c, ...named("d")]);
    expect(added.slice(0, 3)).toEqual([A, B, C]);
    expect([A, B, C]).not.toContain(added[3]);
  });

  test("中身が変わっても、改名しても、元に戻しても、同じものだと分かる", () => {
    expect(keysOf(before, [a, ...named("b"), c])).toEqual([A, B, C]);
    const [x] = named("x") as [Named];
    inheritKey(b, x);
    const renamed = carryKeys(before, [a, x, c]);
    expect(renamed.map(({ key }) => key)).toEqual([A, B, C]);
    expect(keysOf(renamed, [a, b, c])).toEqual([A, B, C]);
    // 画面を開き直して、前の並びがないとき
    expect(keysOf([], [a, x, c])).toEqual([A, B, C]);
  });

  test("同じ位置にあっても、改名していなければ別のもの", () => {
    const [, other] = keysOf(before, [a, ...named("y"), c]);
    expect([A, B, C]).not.toContain(other);
  });

  test("改名して空いた名前で、新しく作ったものは、別のもの", () => {
    const [x] = named("x") as [Named];
    inheritKey(a, x);
    const renamed = carryKeys(before, [x, b, c]);
    const added = keysOf(renamed, [x, b, c, ...named("a")]);
    expect(added.slice(0, 3)).toEqual([A, B, C]);
    expect([A, B, C]).not.toContain(added[3]);
  });

  test("同じ名前のものが 2 つあっても、1 つを消したときに取り違えない", () => {
    const [first, second] = named("k", "k") as [Named, Named];
    const same = carryKeys([], [first, second]);
    const [one, two] = same.map(({ key }) => key);
    expect(one).not.toBe(two);
    expect(keysOf(same, [second])).toEqual([two]);
    expect(keysOf(same, [first, ...named("k")])).toEqual([one, two]);
  });
});
