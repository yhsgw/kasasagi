// JSON として読めない場所の行と桁。JSON.parse と合否が食い違うと、正しいファイルの場所を指したり、場所が出なかったりする。
import { expect, test } from "vitest";
import { type ModelFileError, parseModel } from "../../src/core/file.ts";
import { jsonErrorPosition } from "../../src/core/json-position.ts";

const at = (text: string) => {
  const { line, column } = jsonErrorPosition(text);
  return [line, column];
};

test.each<[title: string, text: string, line: number, column: number]>([
  ["空", "", 1, 1],
  ["空白だけ", "  \n ", 2, 2],
  ["初めから違う", "himitsu", 1, 1],
  ["途中で終わる", '{ "a": 1', 1, 9],
  ["値がない", '{ "a": }', 1, 8],
  ["閉じる前の余分な ,", '{\n  "a": 1,\n}', 3, 1],
  ["配列の余分な ,", "[1, ]", 1, 5],
  [", がない", '{\n  "a": 1\n  "b": 2\n}', 3, 3],
  [": がない", '{ "a" 1 }', 1, 7],
  ["名前に引用符がない", "{ a: 1 }", 1, 3],
  ["引用符が違う", "{ 'a': 1 }", 1, 3],
  ["閉じるものが違う", '{ "a": [1} ', 1, 10],
  ["後ろに余分なもの", "{} x", 1, 4],
  ["文字列の中の改行は、その行の終わり", '{ "a": "b\n" }', 1, 10],
  ["文字列が閉じていない", '["abc', 1, 6],
  ["使えない \\ は、その場所", '["a\\x"]', 1, 4],
  ["数の後ろ", "[1.]", 1, 3],
  ["0 で始まる数", "[01]", 1, 3],
  ["コメント", "{\n  // x\n}", 2, 3],
  ["CRLF は 1 つの改行", '{\r\n  "a": 1\r\n  "b"', 3, 3],
  ["CR だけの改行", "{\r x", 2, 2],
  ["絵文字とタブも 1 文字", '{ "🐦":\t"あ" x', 1, 12],
])("%s", (_, text, line, column) => {
  expect(() => JSON.parse(text)).toThrow();
  expect(at(text)).toEqual([line, column]);
});

test("合否は、いつも JSON.parse と同じ。場所は、文字の中に収まる", () => {
  const parts = ['{', "}", "[", "]", ",", ":", '"a"', '"\\n"', '"', "\\", "0", "1", "-", ".", "e", "true", "nul", "null", " ", "\n", "あ"]; // biome-ignore format: 短く書く
  let seed = 7;
  const next = (max: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % max;
  };
  let [good, bad] = [0, 0];
  for (let i = 0; i < 100_000; i++) {
    const text = Array.from({ length: 1 + next(8) }, () => parts[next(parts.length)]).join("");
    const { line, column } = jsonErrorPosition(text);
    const lines = text.split("\n");
    let ok = true;
    try {
      JSON.parse(text);
    } catch {
      ok = false;
    }
    if (ok) good++;
    else bad++;
    // 正しいものは、文字の終わりになる。途中で終わるものも同じ場所なので、続きを足して見分ける
    const end = line === lines.length && column === (lines.at(-1) ?? "").length + 1;
    if (ok && !end) throw new Error(`正しいのに途中を指した: ${text}`);
    if ((lines[line - 1]?.length ?? -1) + 1 < column) throw new Error(`外を指した: ${text}`);
  }
  expect(good).toBeGreaterThan(500);
  expect(bad).toBeGreaterThan(50_000);
});

test("深く入れ子になったものも、大きなものも読める", () => {
  expect(at("[".repeat(1_000_000))).toEqual([1, 1_000_001]);
  const rows = Array.from({ length: 200_000 }, () => '  "a": "bbbbbbbbbbbbbbbbbbbb",').join("\n");
  expect(at(`{\n${rows}\n}`)).toEqual([200_002, 1]);
});

test("BOM は数えない", () => {
  try {
    parseModel("\ufeff{ x");
  } catch (e) {
    expect((e as ModelFileError).position).toEqual({ line: 1, column: 3 });
    return;
  }
  throw new Error("読めてしまった");
});
