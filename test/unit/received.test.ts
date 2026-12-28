// サーバーから届いた鍵と値を、確かめてから文にするところ。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { type Message, message, type Text, TextError, translator } from "../../src/i18n/message.ts";
import { receivedText } from "../../src/i18n/received.ts";
import type { ApiError } from "../../src/web/api.ts";
import { OpenFailure } from "../../src/web/panels/OpenFailure.tsx";
import { LanguageContext } from "../../src/web/text.tsx";

const LANGUAGES = ["ja", "en"] as const;
/** 送って、受け取る */
const sent = (raw: unknown): Text => receivedText(JSON.parse(JSON.stringify(raw)));

const GOOD: Text[] = [
  "そのままの文字",
  message("check.noColumns"),
  message("check.unknownColumn", { column: "a.b", tables: ["x", "y", "z"] }),
  message("impact.views", { name: "n", count: 6, views: ["v", message("common.more", { count: 1 })] }),
  message("common.at", {
    place: "t",
    text: message("type.unusable", { type: "X", reason: message("type.syntax") }),
  }),
  message("common.goTo", { name: { code: "`x`" } }),
  message("common.goTo", { name: { code: message("common.none") } }),
  { each: { ja: "日本語", en: "English" } },
];

test("正しい文は、受け取っても同じ文になる", () => {
  for (const text of GOOD) {
    expect(sent(text)).toEqual(text);
    for (const l of LANGUAGES) expect(translator(l).parts(sent(text))).toEqual(translator(l).parts(text));
  }
});

const deep = (n: number): unknown =>
  n === 0 ? "x" : { key: "common.at", params: { place: "p", text: deep(n - 1) } };

test.each<[string, unknown, string]>([
  ["知らない鍵", { key: "check.fromTheFuture", params: { a: 1 } }, "check.fromTheFuture"],
  ["受け継いだ名前", { key: "constructor" }, "constructor"],
  ["__proto__", { key: "__proto__", params: {} }, "__proto__"],
  ["toString", { key: "toString" }, "toString"],
  ["鍵が文字列でない", { key: { key: "common.none" } }, "?"],
  ["鍵がない", { params: {} }, "?"],
  ["null", null, "?"],
  ["数", 5, "?"],
  ["並び", ["common.none"], "?"],
  ["値がない", { key: "common.goTo" }, "common.goTo"],
  ["値が足りない", { key: "common.goTo", params: { nam: "x" } }, "common.goTo"],
  ["値が null", { key: "common.goTo", params: { name: null } }, "common.goTo"],
  ["値の形が違う", { key: "common.goTo", params: { name: { a: 1 } } }, "common.goTo"],
  ["値が並び", { key: "common.goTo", params: ["x"] }, "common.goTo"],
  ["並びの中の知らないもの", { key: "common.goTo", params: { name: ["x", 1] } }, "common.goTo"],
  ["並びの中の並び", { key: "common.goTo", params: { name: [["x"]] } }, "common.goTo"],
  ["中の知らない鍵", { key: "common.goTo", params: { name: { key: "nope" } } }, "common.goTo"],
  [
    "code の中の知らない鍵",
    { key: "common.goTo", params: { name: { code: { key: "nope" } } } },
    "common.goTo",
  ],
  ["数が文字列", { key: "common.tables", params: { count: "3" } }, "common.tables"],
  ["できあがった文がない", { each: {} }, "?"],
  ["できあがった文が文字列でない", { each: { ja: 1, xx: "x" } }, "?"],
  ["深すぎる入れ子", deep(50), "common.at"],
  ["鍵の中の命令", { key: "\u001b[2J\n::error::<img src=x>" }, "2Jerrorimgsrcx"],
  ["長い鍵", { key: "a".repeat(5000) }, "a".repeat(60)],
])("%s は、鍵の名前を添えた決まった文にする", (_title, raw, key) => {
  expect(receivedText(raw)).toEqual(message("api.unknownText", { key }));
  expect(translator("ja").say(receivedText(raw))).toBe(
    `表示できない知らせです(${key})。画面を読み直してください`,
  );
});

test("余分な値は捨て、__proto__ を値の名前にしても、ほかのものを変えない", () => {
  const raw = JSON.parse(
    '{"key":"common.goTo","params":{"name":"x","__proto__":{"y":1},"more":2},"extra":1}',
  );
  expect(receivedText(raw)).toEqual({ key: "common.goTo", params: { name: "x" } });
  // 値の名前を、受け継いだもので済ませない
  const inherited = { key: "common.goTo", params: Object.create({ name: "x" }) };
  expect(receivedText(inherited)).toEqual(message("api.unknownText", { key: "common.goTo" }));
  expect(({} as { y?: number }).y).toBeUndefined();
});

test("届いた値は、HTML としても、別の文としても働かない", () => {
  const path = "<img src=x onerror=alert(1)>";
  const issue = { key: "file.duplicateTable", params: { name: "{name}<b>{key}</b>" } };
  const error: ApiError = Object.assign(new TextError(sent(message("file.invalid"))), {
    status: 422,
    code: undefined,
    issues: [
      { path: sent(path), message: sent(issue) },
      { path: sent({ key: "at.nowhere" }), message: sent(null) },
    ],
  });
  for (const language of LANGUAGES) {
    const node = createElement(OpenFailure, { error, onRetry: () => {} });
    const html = renderToStaticMarkup(createElement(LanguageContext, { value: language }, node));
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("{name}&lt;b&gt;{key}&lt;/b&gt;");
    expect(html).toContain("at.nowhere");
    expect(html).not.toMatch(/<(img|b)\b/);
  }
});

test("値の文字は、鍵の形をしていても文にしない", () => {
  const text = message("common.goTo", { name: "common.close" }) as Message;
  expect(translator("ja").say(sent(text))).toBe("common.close へ移る");
  expect(sent('{"key":"common.close"}')).toBe('{"key":"common.close"}');
});
