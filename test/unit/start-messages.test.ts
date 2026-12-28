// 起動スクリプト ./kasasagi の訳を確かめる。シェルが読むファイルなので、文字のほかは書けないようにする。
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { JAPANESE } from "../japanese.ts";

const read = (path: string) => readFileSync(path, "utf8");
const script = read("kasasagi");
const messages = Object.fromEntries(
  LANGUAGES.map((language) => {
    const texts = [...read(`docker/messages/${language}.sh`).matchAll(/^text_(\w+)='([^']*)'$/gm)];
    return [language, new Map(texts.map((m) => [m[1] as string, m[2] as string]))];
  }),
);
const placesIn = (text = "") => [...new Set(text.match(/\{\d\}/g))].sort();

test("画面と同じ言語があり、文の名前と値の場所がそろっている", () => {
  expect(readdirSync("docker/messages").sort()).toEqual(LANGUAGES.map((l) => `${l}.sh`).sort());
  const base = messages.ja ?? new Map<string, string>();
  expect(base.size).toBeGreaterThan(30);
  for (const language of LANGUAGES) {
    const texts = messages[language] ?? new Map<string, string>();
    expect([...texts.keys()]).toEqual([...base.keys()]);
    for (const [name, text] of texts) expect(placesIn(text), name).toEqual(placesIn(base.get(name)));
  }
});

test.each(LANGUAGES)("%s: ' ' で囲んだ文字とコメントのほかは、書けない", (language) => {
  const text = read(`docker/messages/${language}.sh`);
  expect(text.replace(/^(#.*|text_\w+='[^']*'|)\n/gm, "")).toBe("");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 端末への命令がないことを確かめるため
  expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]|^\s*::|##\w*\[/m);
  for (const [name, value] of messages[language] ?? []) {
    expect(value.replace(/\{\d\}/g, ""), name).not.toMatch(/[{}]/);
    if (language === "en") expect(value, name).not.toMatch(JAPANESE);
  }
});

test("起動スクリプトが、すべての言語を選べる", () => {
  const { PATH = "", HOME = "" } = process.env;
  for (const language of LANGUAGES) {
    const env = { PATH, HOME, KASASAGI_LANG: language === "en" ? "ja" : "en" };
    const found = spawnSync("bash", ["kasasagi", "--help", "--lang", language], { encoding: "utf8", env });
    expect(found.stdout.trim(), language).toBe(messages[language]?.get("usage"));
  }
});

test("選べる言語を書いた文に、すべての言語がある", () => {
  for (const language of LANGUAGES) {
    const texts = messages[language];
    const lines = ["usage", "command_usage"].map(
      (name) =>
        texts
          ?.get(name)
          ?.split("\n")
          .find((l) => l.trim().startsWith("--lang")) ?? "",
    );
    for (const text of [texts?.get("bad_language") ?? "", ...lines])
      for (const l of LANGUAGES) expect(text, `${language}: ${l}`).toMatch(new RegExp(`\\b${l}\\b`));
  }
});

test("スクリプトが使う文は、訳のファイルにすべてあり、使わない文がない", () => {
  const code = script.replace(/(^|\s)#.*$/gm, "");
  const used = [...code.matchAll(/\b(?:text|die|problem|use_host_network) ([a-z]\w*)/g)].map((m) => m[1]);
  expect([...new Set(used)].sort()).toEqual([...(messages.ja?.keys() ?? [])].sort());
  // 利用者に見せる文を、スクリプトに直接書かない。値を、命令や書式として読むものも使わない
  expect(code).not.toMatch(JAPANESE);
  expect(code).not.toMatch(/\beval\b|printf "|printf \$|printf -v/);
});
