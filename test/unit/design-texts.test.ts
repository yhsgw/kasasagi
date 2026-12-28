// 設計の検査、型、ファイルの誤りを、どちらの言語でも文にできることを確かめる。

import { describe, expect, test } from "vitest";
import * as z from "zod";
import { safeLine } from "../../src/core/compare/safe-text.ts";
import { convertModel } from "../../src/core/convert/index.ts";
import { checkDesign, dialectOf, findIssues } from "../../src/core/dialects/index.ts";
import { ModelFileError, parseModel } from "../../src/core/file.ts";
import { DATABASES, emptyModel, type Model } from "../../src/core/model.ts";
import { LANGUAGES, type Language } from "../../src/i18n/languages.ts";
import { type Text, translator, type Value } from "../../src/i18n/message.ts";
import { receivedText } from "../../src/i18n/received.ts";
import { REJECTED as BIGQUERY } from "../bigquery-samples.ts";
import { brokenModel } from "../broken.ts";
import { JAPANESE } from "../japanese.ts";
import { REJECTED as MARIADB } from "../mariadb-samples.ts";
import { REJECTED as MYSQL } from "../mysql-samples.ts";
import { REJECTED as SQLITE } from "../sqlite-samples.ts";
import { REJECTED_MATERIALIZED, REJECTED_VIEWS, shopTables } from "../view-samples.ts";

const MODELS: Model[] = [
  brokenModel(),
  ...[...REJECTED_VIEWS, ...REJECTED_MATERIALIZED].map(([, views]) => ({ ...shopTables(), views })),
  ...(
    [
      ["mysql", MYSQL],
      ["mariadb", MARIADB],
      ["sqlite", SQLITE],
      ["bigquery", BIGQUERY],
    ] as const
  ).flatMap(([database, list]) => list.map(([, part]) => ({ ...emptyModel("x", database), ...part }))),
];

/** 値の中の、利用者が付けた名前だけを x にする。残りは、訳した文だけになる */
function bare(value: Value): Value {
  if (typeof value === "string") return "x";
  if (typeof value === "number" || "each" in value) return value;
  if ("code" in value) return { code: "x" };
  if (!("key" in value)) return value.map((v) => bare(v) as Text);
  const params = Object.entries(value.params ?? {}).map(([k, v]) => [k, bare(v)]);
  return { key: value.key, params: Object.fromEntries(params) } as Text;
}
const english = (text: Text) => translator("en").say(bare(text) as Text);

test("設計の誤りは、英語でも全部が文になり、日本語が残らない", () => {
  const texts = MODELS.flatMap(findIssues).map((i) => i.text);
  expect(new Set(texts.map((t) => t.key)).size).toBeGreaterThan(70);
  expect(texts.map(english).filter((t) => JAPANESE.test(t) || /\{|undefined|\[object/.test(t))).toEqual([]);
});

test("言語を変えても、重さ、対象、並び順は変わらない", () => {
  const shape = (m: Model, language: Language) =>
    checkDesign(m, language).map(({ message: _, ...issue }) => issue);
  for (const m of MODELS) expect(shape(m, "en")).toEqual(shape(m, "ja"));
});

test("別の DB への変換の知らせも、英語でも全部が文になる", () => {
  const texts = MODELS.flatMap((m) =>
    DATABASES.filter((d) => d !== m.database).flatMap((d) =>
      convertModel(m, d).notes.flatMap((n) => [n.target, n.message]),
    ),
  );
  const keys = new Set(texts.flatMap((t) => (typeof t !== "string" && "key" in t ? [t.key] : [])));
  expect(keys.size).toBeGreaterThan(30);
  expect(texts.map(english).filter((t) => JAPANESE.test(t) || /\{|undefined|\[object/.test(t))).toEqual([]);
});

test("DB ごとの説明も、英語でも全部が文になる", () => {
  for (const database of DATABASES) {
    const { schema, ddlNote, importing, identities } = dialectOf({ database });
    const { connection, file } = importing;
    const texts = [
      ...[schema?.label, schema?.noun, schema?.description, ddlNote, connection?.fallback, file?.hint],
      ...identities.map(([, text]) => text),
      ...(connection?.fields.flatMap(([, label, value]) => [label, value]) ?? []),
      ...(connection?.tls.map(([, text]) => text) ?? []),
      ...(file?.command ?? []),
    ].filter((t) => t !== undefined);
    expect(texts.map((t) => translator("en").say(t)).filter((t) => JAPANESE.test(t))).toEqual([]);
  }
  const { identities } = dialectOf({ database: "mysql" });
  expect(translator("en").say(identities[0]?.[1] ?? "")).toBe("AUTO_INCREMENT");
});

test.each(LANGUAGES)("値の中の改行、制御文字、命令は、訳した後も働かない: %s", (language) => {
  const table = {
    name: "t",
    columns: [{ name: "a", type: "INT64" }],
    partitionBy: "x\n::error::a\u001b[2J\u202e",
  };
  const lines = checkDesign({ ...emptyModel("x", "bigquery"), tables: [table] }, language).map((i) =>
    safeLine(i.message),
  );
  expect(lines.some((l) => l.includes("::error::a"))).toBe(true);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字がないことを確かめるため
  expect(lines.filter((l) => /[\u0000-\u001f\u202e]/.test(l) || l.startsWith("::"))).toEqual([]);
});

describe("ファイルの誤り", () => {
  const issuesOf = (raw: unknown) => {
    try {
      parseModel(JSON.stringify(raw));
    } catch (e) {
      if (e instanceof ModelFileError) return e.issues;
    }
    throw new Error("エラーになるはずが、読み込めた");
  };
  const model = (more: object) => ({
    ...{ format: "kasasagi", formatVersion: 1, name: "x", database: "postgresql", tables: [] },
    ...more,
  });
  const wrong = model({ name: 5, more: 1, tables: [{ name: " t", columns: [{ name: "a", type: "a;" }] }] });
  const say = (language: Language) =>
    issuesOf(wrong).map((i) => `${translator(language).say(i.path)}: ${translator(language).say(i.message)}`);

  test("zod の文も、出すときの言語になる。交互に使っても混ざらない", () => {
    const [ja, en] = [say("ja"), say("en")];
    expect(ja).toHaveLength(en.length);
    expect(ja.length).toBeGreaterThan(3);
    expect(ja.filter((t) => !JAPANESE.test(t))).toEqual([]);
    expect(en.filter((t) => JAPANESE.test(t))).toEqual([]);
    expect([say("ja"), say("en"), say("ja")]).toEqual([ja, en, ja]);
    expect(en).toContain("tables[0]( t).columns[0](a).type: The type contains characters that can't be used");
  });

  test("zod の言語を、全体の設定にしない", () => {
    issuesOf(wrong);
    expect(JAPANESE.test(z.string().safeParse(1).error?.issues[0]?.message ?? "")).toBe(false);
  });

  test("送って受け取っても、同じ文になる", () => {
    const issues = issuesOf(wrong);
    const sent = JSON.parse(JSON.stringify(issues)) as typeof issues;
    expect(sent.map((i) => [receivedText(i.path), receivedText(i.message)])).toEqual(
      issues.map((i) => [i.path, i.message]),
    );
  });
});
