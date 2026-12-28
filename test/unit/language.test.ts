// 言語の決め方。画面、コマンド、起動スクリプトで、同じ値を同じ言語に読むこと。
// qaa は、どの言語にも割り当てられない符号。対応する言語が増えても、「対応していない言語」の例のままになる。
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { languageFor, languageFrom, languageOf } from "../../src/i18n/choose.ts";
import { takeLanguage } from "../../src/server/arguments.ts";

test("言語の名前を、書き方によらずに読み、知らない値は選ばない", () => {
  for (const name of ["ja", "JA", "ja-JP", "ja_JP.UTF-8", "ja_JP@x", "ja.utf8"])
    expect(languageOf(name), name).toBe("ja");
  for (const name of ["en", "en-US", "en_GB.UTF-8"]) expect(languageOf(name), name).toBe("en");
  const others = [
    "",
    "C",
    "POSIX",
    "C.UTF-8",
    "qaa_QA.UTF-8",
    "jam",
    "english",
    "x-ja",
    " ja",
    "../ja",
    "ja/../en",
    "$(id)",
    "__proto__",
  ];
  for (const name of [undefined, ...others]) expect(languageOf(name), name).toBeUndefined();
});

test("画面: 選んだ言語、ブラウザの言語の順に見て、どれもなければ英語", () => {
  expect(languageFor("ja", ["en-US"])).toBe("ja");
  expect(languageFor(null, ["en-US", "ja"])).toBe("en");
  expect(languageFor(null, ["qaa-QA", "ja-JP", "en"])).toBe("ja");
  expect(languageFor("xx", ["ja"])).toBe("ja");
  expect(languageFor(null, ["qaa-QA"])).toBe("en");
  expect(languageFor(null, [])).toBe("en");
});

/** 環境変数と、そのときの言語 */
const ENVIRONMENTS: [Record<string, string>, "ja" | "en"][] = [
  [{}, "en"],
  [{ KASASAGI_LANG: "ja" }, "ja"],
  [{ KASASAGI_LANG: "ja-JP", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" }, "ja"],
  [{ KASASAGI_LANG: "en", LANG: "ja_JP.UTF-8" }, "en"],
  // 対応していない値と空の値は、次の決まりに進む
  [{ KASASAGI_LANG: "qaa", LANG: "ja_JP.UTF-8" }, "ja"],
  [{ KASASAGI_LANG: "", LANG: "ja_JP.UTF-8" }, "ja"],
  [{ KASASAGI_LANG: "../../ja", LANG: "C" }, "en"],
  [{ KASASAGI_LANG: "$(touch hacked)", LANG: "ja_JP.UTF-8" }, "ja"],
  [{ LC_ALL: "ja_JP.UTF-8", LC_MESSAGES: "en_US", LANG: "en_US" }, "ja"],
  [{ LC_MESSAGES: "ja_JP.UTF-8", LANG: "en_US.UTF-8" }, "ja"],
  [{ LC_ALL: "", LC_MESSAGES: "", LANG: "ja_JP.UTF-8" }, "ja"],
  // 空でない最初のものだけを見る
  [{ LC_ALL: "C", LANG: "ja_JP.UTF-8" }, "en"],
  [{ LC_ALL: "C.UTF-8", LANG: "ja_JP.UTF-8" }, "en"],
  [{ LC_ALL: "qaa_QA.UTF-8", LANG: "ja_JP.UTF-8" }, "en"],
  [{ LANG: "POSIX" }, "en"],
  [{ LANG: "ja_JP.eucJP" }, "ja"],
];

test("--lang は、どこに書いても取り出し、後のものを使う。正しくない値は知らせる", () => {
  const take = (...args: string[]) => takeLanguage(args, "en");
  expect(take("check", "a", "--lang", "ja")).toEqual({ language: "ja", wrong: false, rest: ["check", "a"] });
  expect(take("--lang=ja_JP.UTF-8", "a")).toEqual({ language: "ja", wrong: false, rest: ["a"] });
  expect(take("--lang", "ja", "--lang=en", "a").language).toBe("en");
  expect(take("a", "--", "--lang", "ja")).toEqual({
    language: "en",
    wrong: false,
    rest: ["a", "--", "--lang", "ja"],
  });
  for (const args of [
    ["--lang"],
    ["--lang="],
    ["--lang", "qaa"],
    ["--lang", "--strict"],
    ["--lang", "ja", "--lang", "x"],
  ]) {
    expect(take(...args), args.join(" ")).toMatchObject({ language: "en", wrong: true });
  }
});

test("起動スクリプトと Node.js の側で、環境変数の読み方が同じ", () => {
  for (const [env, language] of ENVIRONMENTS) {
    const what = JSON.stringify(env);
    expect(languageFrom(env), what).toBe(language);
    const { PATH = "", HOME = "" } = process.env;
    const found = spawnSync("bash", ["kasasagi", "check"], {
      encoding: "utf8",
      env: { PATH, HOME, ...env },
    });
    expect(found.status, what).toBe(2);
    expect(found.stderr, what).toContain(language === "ja" ? "使い方:" : "Usage:");
  }
});
