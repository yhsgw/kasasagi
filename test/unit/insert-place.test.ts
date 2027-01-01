import { describe, expect, test } from "vitest";
import { type Known, keepAbove, placeBelow } from "../../src/web/insert-place.ts";

/** 「番号名前」の並び。番号だけが同じなら改名、名前だけが同じなら開き直したもの */
const list = (text: string): Known[] =>
  text === "" ? [] : text.split(" ").map((one) => ({ item: one[0] as string, name: one.slice(1) }));

describe("差し込む空の行の位置", () => {
  const above = list("1a 2b");
  test.each([
    ["変わらない", "1a 2b 3c", 2],
    ["すぐ上が消えた", "1a 3c", 1],
    ["離れた上が消えた", "2b 3c", 1],
    ["上がすべて消えた", "3c 4d", 0],
    ["カラムがなくなった", "", 0],
    ["すぐ上が下へ動いた", "1a 3c 2b", 3],
    ["すぐ上が改名された", "1a 2z 3c", 2],
    ["改名で、名前が別のカラムと入れ替わった", "1b 2a 3c", 2],
    ["開き直して、番号がすべて変わった", "7x 8a 9b", 3],
    ["開き直して、すぐ上が消えていた", "8a 9c", 1],
  ])("%s", (_, now, at) => {
    expect(placeBelow(above, list(now))).toBe(at);
  });

  test("すぐ上のカラムが消えて戻ると、元の位置に戻る", () => {
    const gone = keepAbove(above, list("1a 3c"));
    expect(gone).toBe(above);
    expect(placeBelow(gone, list("1a 2b 3c"))).toBe(2);
  });

  test("あとから間に増えたカラムも覚え、すぐ上が消えたら、その下に置く", () => {
    const now = keepAbove(above, list("1a 5n 2b 3c"));
    expect(now).toEqual(list("1a 5n 2b"));
    expect(placeBelow(now, list("1a 5n 3c"))).toBe(2);
  });

  test("変わらなければ同じものを返し、改名と開き直しは覚え直す", () => {
    expect(keepAbove(above, list("1a 2b 3c"))).toBe(above);
    expect(keepAbove(above, list("1a 2z 3c"))).toEqual(list("1a 2z"));
    expect(keepAbove(above, list("8a 9b"))).toEqual(list("8a 9b"));
  });
});
