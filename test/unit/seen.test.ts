// 始めたときに見ていたものと、今を比べる。選んだものだけで、古くなったかを決めること。
import { expect, test } from "vitest";
import { emptyModel } from "../../src/core/model.ts";
import { hasChanged, type Seen, seenIn } from "../../src/web/seen.ts";
import type { Doc } from "../../src/web/useDocument.ts";

const content = emptyModel("m", "postgresql");
const seen: Seen = { revision: "1", content };

test("開いている図から、版と、今の内容を取り出す。まだ開いていなければ、ない", () => {
  const doc = { revision: "1", saved: emptyModel("saved", "postgresql"), history: { present: content } };
  expect(seenIn(doc as unknown as Doc)).toEqual(seen);
  expect(seenIn(undefined)).toBeUndefined();
});

test("選んだもののどれかが変わったときだけ、古いとみなす", () => {
  const saved = { ...seen, revision: "2" };
  const edited = { ...seen, content: { ...content } };
  expect(hasChanged(seen, { ...seen }, "revision", "content")).toBe(false);
  expect(hasChanged(seen, saved, "revision")).toBe(true);
  expect(hasChanged(seen, saved, "content")).toBe(false);
  expect(hasChanged(seen, edited, "revision")).toBe(false);
  expect(hasChanged(seen, edited, "revision", "content")).toBe(true);
});

test("ファイルがないことと、まだ開いていないことを、区別する", () => {
  const isNew = { ...seen, revision: null };
  expect(hasChanged(undefined, undefined, "revision", "content")).toBe(false);
  expect(hasChanged(undefined, isNew, "revision")).toBe(true);
  expect(hasChanged(isNew, undefined, "revision")).toBe(true);
});
