// 配布用のパッケージに入れるライセンスの一覧。配ってよいか分からないものが混ざったら、作らない。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { completed, licensesOf } from "../../scripts/licenses.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "licenses-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

const mit = { name: "a", version: "1.0.0", identifier: "MIT", text: "Copyright (c) A" };
const folderOf = (name: string, files: Record<string, string>) => {
  mkdirSync(join(dir, name));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, name, file), text);
  return new Map([[name, join(dir, name)]]);
};

test("名前の順に、1 つずつ、本文を付けて並べる", () => {
  const text = licensesOf([{ ...mit, name: "b", identifier: "ISC" }, mit, mit]);
  expect(text.match(/^## .*/gm)).toEqual(["## a 1.0.0(MIT)", "## b 1.0.0(ISC)"]);
  expect(text).toContain("> Copyright (c) A");
});

test.each([
  [{ identifier: "GPL-3.0-only" }, "a(GPL-3.0-only)"],
  [{ identifier: "(MIT OR GPL-3.0-only)" }, "a((MIT OR GPL-3.0-only))"],
  [{ identifier: null }, "a(不明)"],
  [{ identifier: undefined }, "a(不明)"],
  [{ identifier: "UNLICENSED" }, "a(UNLICENSED)"],
  [{ text: null }, "a(MIT、本文なし)"],
  [{ text: " \n" }, "a(MIT、本文なし)"],
])("%o が混ざったら、名前を出して失敗する", (change, name) => {
  expect(() =>
    licensesOf([
      { ...mit, name: "ok" },
      { ...mit, ...change },
    ]),
  ).toThrow(`ライブラリ: ${name}`);
});

test("実際に入ったライブラリが一覧になければ、失敗する", () => {
  expect(() => completed([mit], folderOf("hidden", {}))).toThrow("一覧にないライブラリ: hidden");
});

test("本文のファイルがなければ、README のライセンスの節から取る。節に著作権の表示がなければ、取らない", () => {
  const full = "Copyright (c) A\n\nPermission is hereby granted";
  const found = (name: string, readme: string) =>
    completed([{ ...mit, name, text: null }], folderOf(name, { "README.md": readme }))[0]?.text;
  expect(found("a", `# a\n\n## License\n\n${full}\n\n## Other\n\nx`)).toBe(full);
  expect(found("b", "# b\n\n## License\n\nMIT")).toBeUndefined();
  expect(completed([{ ...mit, name: "c", text: "" }], folderOf("c", {}))[0]?.text).toBeUndefined();
});

test("NOTICE も配る必要があるライブラリが混ざったら、失敗する", () => {
  expect(() => completed([mit], folderOf("a", { "NOTICE.txt": "x" }))).toThrow("NOTICE も配る");
});
