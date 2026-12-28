// 出力に、端末や CI への命令が残らないこと。
import { expect, test } from "vitest";
import { hasCommands, safeJson, safeLine, visible } from "../../src/core/compare/safe-text.ts";

test.each([
  ["::error::x", "\\u003a:error::x"],
  ["  ::add-mask::x", "  \\u003a:add-mask::x"],
  ["a ##[error]x ##vso[task]y", "a \\u0023#[error]x \\u0023#vso[task]y"],
  ["\u001b[2J\u009bx\u202e\u200b\ufeff", "\\u001b[2J\\u009bx\\u202e\\u200b\\ufeff"],
  ["a\r::x\n\t", "a\\r::x\\n\\t"],
  ["日本語 'new'::text # コメント", "日本語 'new'::text # コメント"],
])("%j", (text, expected) => {
  expect(safeLine(text)).toBe(expected);
  expect(hasCommands(safeLine(text))).toBe(false);
});

test("行に分けてから直す", () => {
  expect(["a", "::b\r", " c"].map(safeLine).join("\n")).toBe("a\n\\u003a:b\\r\n c");
  expect(visible("a\u2028b")).toBe("a\\u2028b");
});

test("JSON は、読み直すと元の値に戻る", () => {
  const value = { a: ["::x\n##[y]", "\u0085\u{e0001}\ud800", "\\##[z"] };
  const text = safeJson(value);
  expect(hasCommands(text)).toBe(false);
  expect(JSON.parse(text)).toEqual(value);
});
