import { describe, expect, test } from "vitest";
import { type Known, type Place, placeIn, renewPlace, startPlace } from "../../src/web/insert-place.ts";

/** 「番号名前」の並び。番号だけが同じなら改名、名前だけが同じなら、消えて戻ったか、開き直したもの */
const list = (text: string): Known[] =>
  text === "" ? [] : text.split(" ").map((one) => ({ item: one[0] as string, name: one.slice(1) }));
/** 並びを順に見せたときの、空の行の位置 */
function follow(start: Place, ...steps: string[]): number[] {
  let place = start;
  return steps.map((step) => {
    place = renewPlace(place, list(step));
    return placeIn(place, list(step));
  });
}

describe("差し込む空の行の位置", () => {
  const start = () => startPlace(list("1a 2b 3c 4d"), 2);
  test.each([
    ["変わらない", "1a 2b 3c", 2],
    ["すぐ上が消えた", "1a 3c", 1],
    ["離れた上が消えた", "2b 3c", 1],
    ["上がすべて消えた", "3c 4d", 0],
    ["カラムがなくなった", "", 0],
    ["すぐ上が下へ動いた", "1a 3c 2b", 3],
    ["すぐ上が改名された", "1a 2z 3c", 2],
    ["改名で、名前が入れ替わった", "1b 2a 3c", 2],
    ["開き直して、番号がすべて変わった", "7x 8a 9b", 3],
    ["開き直して、すぐ上が消えていた", "8a 9c", 1],
  ])("%s", (_, now, at) => {
    expect(placeIn(start(), list(now))).toBe(at);
    expect(follow(start(), now)).toEqual([at]);
  });

  test("すぐ上のカラムが消えて戻ると、番号が同じでも新しくなっても、元の位置に戻る", () => {
    expect(follow(start(), "1a 3c 4d", "1a 2b 3c 4d")).toEqual([1, 2]);
    expect(follow(start(), "1a 3c 4d", "1a 9b 3c 4d", "1a 9z 3c 4d")).toEqual([1, 2, 2]);
  });

  test("上がすべて消えたあと、下のカラムが同じ名前に変わっても、先頭に残る", () => {
    const place = startPlace(list("1id 2b 3c"), 1);
    expect(follow(place, "2b 3c", "2b 3id", "1id 2b 3id")).toEqual([0, 0, 1]);
  });

  test("あとから間に増えたカラムも覚え、すぐ上が消えたら、その下に置く", () => {
    expect(follow(start(), "1a 5n 2b 3c", "1a 5n 3c")).toEqual([3, 2]);
  });

  test("カラムを足すとその下に移り、消えていたカラムも覚えている", () => {
    const gone = renewPlace(start(), list("1a 3c 4d"));
    // b の消えた所に n を足し、n を取り消し、b を戻す
    const added = { ...gone, added: 1 };
    expect(follow(added, "1a 5n 3c 4d", "1a 3c 4d", "1a 2b 3c 4d")).toEqual([2, 1, 2]);
    // やり直すと、また n の下に来る
    expect(follow(added, "1a 5n 3c", "1a 3c", "1a 2b 3c", "1a 3c", "1a 5n 3c")).toEqual([2, 1, 2, 1, 2]);
  });

  test("先頭にあるときに足しても、その下に移る", () => {
    const top = renewPlace(startPlace(list("1a 2b"), 1), list("2b"));
    expect(follow({ ...top, added: 0 }, "5n 2b", "2b", "1a 2b")).toEqual([1, 0, 1]);
  });

  test("変わらなければ同じものを返す", () => {
    const place = start();
    expect(renewPlace(place, list("1a 2b 3c 4d"))).toBe(place);
    for (const now of ["1a 3c 4d", "1a 2z 5n 3c", "8a 9b"]) {
      const next = renewPlace(place, list(now));
      expect(renewPlace(next, list(now))).toBe(next);
    }
  });
});
