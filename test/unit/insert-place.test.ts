import { describe, expect, test } from "vitest";
import { placeBelow, renewAbove } from "../../src/web/insert-place.ts";

/** 並びを順に見せたときの、空の行の位置。1 文字が 1 つのカラム */
function follow(above: string, ...steps: string[]): number[] {
  let kept: readonly string[] = [...above];
  return steps.map((step) => {
    kept = renewAbove(kept, [...step]);
    return placeBelow(kept, [...step]);
  });
}

describe("差し込む空の行の位置", () => {
  test.each([
    ["変わらない", ["abcd"], [2]],
    ["すぐ上が消えて、戻った", ["acd", "abcd"], [1, 2]],
    ["離れた上が消えて、戻った", ["bcd", "abcd"], [1, 2]],
    ["上がすべて消えて、戻った", ["cd", "acd", "abcd"], [0, 1, 2]],
    ["カラムがなくなった", [""], [0]],
    ["すぐ上が下へ動いた", ["acbd"], [3]],
    ["離れた上が、空の行より下へ動いてから、すぐ上が消えた", ["bcda", "cda"], [1, 0]],
    ["間に増えてから、すぐ上が消えた", ["anbcd", "ancd"], [3, 2]],
  ] as [string, string[], number[]][])("%s", (_, steps, places) => {
    expect(follow("ab", ...steps)).toEqual(places);
  });

  test("すぐ上が消えた所に足して、2 回元に戻すと、消えたものの下に戻る", () => {
    expect(follow("abn", "ancd", "acd", "abcd", "acd", "ancd")).toEqual([2, 1, 2, 1, 2]);
  });

  test("変わらなければ、同じものを返す", () => {
    const above = ["a", "b"];
    expect(renewAbove(above, ["a", "b", "c"])).toBe(above);
    expect(renewAbove(above, ["a", "c"])).toBe(above);
    const next = renewAbove(above, ["a", "n", "b"]);
    expect(renewAbove(next, ["a", "n", "b"])).toBe(next);
  });
});
