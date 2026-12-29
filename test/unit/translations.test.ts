// 日本語と英語の文書の片方だけを直したときに、気づくための検査。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  type Fingerprints,
  fingerprint,
  outdated,
  pathOf,
  shapeOf,
  textOf,
} from "../../scripts/translations.ts";

const recorded: Fingerprints = JSON.parse(readFileSync("docs/translations.json", "utf8"));
const names = Object.keys(recorded);

test.each(names)("%s: 日本語と英語のどちらかを直したら、もう一方も確かめてある", (name) => {
  const now = { en: fingerprint(textOf(name, "en")), ja: fingerprint(textOf(name, "ja")) };
  expect(
    { en: recorded[name]?.en, ja: recorded[name]?.ja },
    "もう一方の文書も直すか、直さなくてよいことを確かめてから、./dev run node scripts/translations.ts --accept を動かしてください",
  ).toEqual(now);
});

test.each(names)("%s: 見出し、コード、表が、日本語と英語でそろっている", (name) => {
  expect(shapeOf(textOf(name, "en"), "en")).toEqual(shapeOf(textOf(name, "ja"), "ja"));
});

test("英語の文書は、英語だけのもののほか、すべて対になっている", () => {
  const english = existsSync("docs/en")
    ? readdirSync("docs/en", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".md"))
    : [];
  const listed = names.map((n) => pathOf(n, "en")).filter((p) => p.startsWith("docs/en/"));
  expect(
    english
      .map((f) => `docs/en/${f}`)
      .filter((p) => p !== "docs/en/translating.md")
      .sort(),
  ).toEqual(listed.sort());
});

test("文書の形を比べるとき、コメントと、日本語で書いた値の違いは見ない", () => {
  const ja = "# 題\n\n```sh\ntool -h ホスト --lang ja < q.sql   # 流す\n```\n\n| 値 |\n|---|\n| 1 |\n";
  const en = "# Title\n\n```sh\ntool -h HOST --lang en < q.sql   # Run it\n```\n\n| Value |\n|---|\n| 1 |\n";
  const same = (text: string) => expect(shapeOf(text, "en"), text).toEqual(shapeOf(ja, "ja"));
  const differs = (text: string) => expect(shapeOf(text, "en"), text).not.toEqual(shapeOf(ja, "ja"));
  same(en);
  differs(en.replace("# Title", "## Title"));
  differs(en.replace("q.sql", "r.sql"));
  differs(en.replace("-h HOST ", ""));
  differs(en.replace("| 1 |\n", ""));
  differs(en.replace("```sh", "```sql"));
});

test("CI のステップの名前と、モデルの例の論理名は、言語で違ってよい", () => {
  const ja =
    '```yaml\n- name: SQL を流す\n  run: tool --db\n```\n```json\n{ "name": "id", "logicalName": "顧客ID", "domain": "金額" }\n{ "name": "金額" }\n```\n';
  const en =
    '```yaml\n- name: Run the SQL\n  run: tool --db\n```\n```json\n{ "name": "id", "logicalName": "Customer ID", "domain": "Amount" }\n{ "name": "Amount" }\n```\n';
  expect(shapeOf(en, "en")).toEqual(shapeOf(ja, "ja"));
  for (const [from, to] of [
    ["tool --db", "tool"],
    ["- name: Run the SQL\n", ""],
    ['"name": "id"', '"name": "key"'],
    ['"logicalName": "Customer ID", ', ""],
  ] as const)
    expect(shapeOf(en.replace(from, to), "en"), from).not.toEqual(shapeOf(ja, "ja"));
});

test("ほかの言語の文書は、訳したあとに英語が変わったものを知らせるだけにする", () => {
  const texts: Record<string, string> = { "docs/en/usage.md": "new", "docs/fr/usage.md": "traduction" };
  const read = (path: string) => texts[path] ?? "";
  const old = { usage: { en: "x", ja: "x", fr: fingerprint("old") } };
  expect(outdated(old, read)).toEqual(["docs/fr/usage.md"]);
  expect(outdated({ usage: { ...old.usage, fr: fingerprint("new") } }, read)).toEqual([]);
});
