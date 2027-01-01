import { afterEach, expect, test } from "vitest";
import { draftsNow, hasTypedSince, putDraft } from "../../src/web/drafts.ts";

afterEach(() => {
  for (const item of draftsNow().keys()) putDraft(item, undefined);
});

test("あとから打った文字だけを、打ったとみなす", () => {
  putDraft("old", { text: "id", base: "email", rejected: "使えない" });
  const then = draftsNow();
  expect(hasTypedSince(then)).toBe(false);
  putDraft("new", { text: "あ", base: "" });
  expect(hasTypedSince(then)).toBe(true);
  // 元と同じ文字に戻したら、打っていないのと同じ
  putDraft("new", { text: "", base: "" });
  expect(hasTypedSince(then)).toBe(false);
  putDraft("old", undefined);
  expect(hasTypedSince(then)).toBe(false);
});

test("前から残っていた文字の続きを打っても、打ったとみなす", () => {
  putDraft("old", { text: "id", base: "email", rejected: "使えない" });
  const then = draftsNow();
  putDraft("old", { text: "id2", base: "email" });
  expect(hasTypedSince(then)).toBe(true);
});
