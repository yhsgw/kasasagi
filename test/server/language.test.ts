// --lang と環境変数で、端末に出る言語が決まること。本物のプロセスで確かめる。
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { run } from "../../src/cli/command.ts";
import { convertModel } from "../../src/core/convert/index.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { DATABASES, type Model } from "../../src/core/model.ts";
import { LANGUAGES, type Language } from "../../src/i18n/languages.ts";
import { translator } from "../../src/i18n/message.ts";
import { scramble } from "../adopt-samples.ts";
import { brokenModel } from "../broken.ts";
import { random } from "../generate.ts";
import { JAPANESE } from "../japanese.ts";
import { CLI, PACKAGED, SERVER } from "../program.ts";

/** 何も起動せずに断られる引数で動かし、出た文の言語を調べる */
function shown(command: string[], env: Record<string, string>, args: string[]) {
  const [name = "", ...first] = command;
  const { PATH = "", HOME = "" } = process.env;
  const found = spawnSync(name, [...first, ...args], { encoding: "utf8", env: { PATH, HOME, ...env } });
  return { status: found.status, output: found.stdout + found.stderr };
}
const SCRIPT = ["bash", "kasasagi"];

test.each([
  ["起動スクリプト", SCRIPT, ["none.kasasagi.json", "--unknown"]],
  ["起動", SERVER, ["none.kasasagi.json", "--unknown"]],
  ["コマンド", CLI, ["check", "none.kasasagi.json", "--unknown"]],
])("%s: --lang が環境変数より先。ほかの引数の誤りも、その言語で出す", (_, command, args) => {
  const [ja, en] = [{ KASASAGI_LANG: "ja" }, { LANG: "en_US.UTF-8" }];
  expect(shown(command, ja, args)).toMatchObject({ status: 2, output: expect.stringContaining("使い方:") });
  expect(shown(command, en, args)).toMatchObject({ status: 2, output: expect.stringContaining("Usage:") });
  // コマンドの名前の後ろなら、どこに書いてもよい
  const [first = "", ...others] = args;
  expect(shown(command, en, [...args, "--lang", "ja"]).output).toContain("使い方:");
  expect(shown(command, ja, [first, "--lang=en", ...others]).output).toContain("Usage:");
  // 対応していない値は、使える値を示して 2 で終わる。渡された値は出さない
  for (const given of [["--lang", "../../himitsu"], ["--lang=himitsu"], ["--lang"]]) {
    const { status, output } = shown(command, ja, [...args, ...given]);
    expect(status, given.join(" ")).toBe(2);
    expect(output.trim()).toBe(`--lang に使える値は ${translator("ja").list(LANGUAGES)} です`);
  }
  const { output } = shown(command, en, [...args, "--lang", "qaa"]);
  expect(output.trim()).toBe(`The values for --lang are ${translator("en").list(LANGUAGES)}`);
});

// ---- 言語で変わってよいのは、人が読む文だけ ----

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "kasasagi-language-"));
});
afterAll(() => rmSync(dir, { recursive: true }));

async function runIn(language: Language, args: string[]) {
  let [stdout, stderr] = ["", ""];
  const output = {
    stdout: (text: string) => {
      stdout += text;
    },
    stderr: (text: string) => {
      stderr += text;
    },
  };
  const code = await run([...args, "--lang", language], output);
  return { code, stdout, stderr };
}

/** JSON の中で、人が読む文の項目。docs/commands.md で、プログラムでは使わないように案内しているもの */
const TEXTS = new Set(["message"]);
/** 文の項目を除いて比べる。文の項目は、あることと、空でないことだけを見る */
const withoutTexts = (json: string): unknown =>
  JSON.parse(json, (key, value) => (TEXTS.has(key) && typeof value === "string" ? value !== "" : value));

const examples = readdirSync("examples", { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".kasasagi.json"))
  .map((f): [string, Model] => [f, parseModel(readFileSync(`examples/${f}`, "utf8"))]);
const MODELS: [string, Model][] = [
  ...examples.flatMap(([name, model]) =>
    DATABASES.map((d): [string, Model] => [
      `${name} ${d}`,
      d === model.database ? model : convertModel(model, d).model,
    ]),
  ),
  ["誤りのあるモデル", brokenModel()],
];

test.skipIf(PACKAGED).each(MODELS)("%s: 日英で、DDL、終了コード、JSON の構造が同じ", async (_, model) => {
  const [a, b] = [join(dir, "a.kasasagi.json"), join(dir, "b.kasasagi.json")];
  writeFileSync(a, serializeModel(model));
  const seen = new Set<number>();
  const both = async (...args: string[]) => {
    const [ja, en] = [await runIn("ja", args), await runIn("en", args)];
    expect(en.code, args.join(" ")).toBe(ja.code);
    seen.add(ja.code);
    return [ja, en] as const;
  };
  const same = async (...args: string[]) => {
    const [ja, en] = await both(...args, "--format", "json");
    expect(withoutTexts(en.stdout), args.join(" ")).toEqual(withoutTexts(ja.stdout));
  };
  const [ja, en] = await both("ddl", a);
  expect(en.stdout).toBe(ja.stdout);
  await same("check", a);
  await same("check", a, "--strict");
  await both("check", a);

  writeFileSync(b, serializeModel(scramble(model, random(7), 8).theirs));
  await same("compare", a, "--with", b);
  await same("compare", a, "--with", a);
  for (const format of ["text", "markdown"]) {
    const [first, second] = await both("compare", a, "--with", b, "--format", format);
    // 行の数と、id の並びも同じ
    const ids = (text: string) => text.match(/id=[^\s)`]+/g);
    expect(ids(second.stdout)).toEqual(ids(first.stdout));
  }
  expect(seen.has(0) || seen.has(1)).toBe(true);
});

test.skipIf(PACKAGED)("英語のモデルなら、どのコマンドの出力にも、日本語が残らない", async () => {
  const [a, b] = [join(dir, "a.kasasagi.json"), join(dir, "b.kasasagi.json")];
  for (const [name, model] of MODELS.filter(([n]) => n.startsWith("en/"))) {
    writeFileSync(a, serializeModel(model));
    // でたらめに変えるときに入る日本語の名前は、文ではないので、英字に置き換えておく
    const theirs = serializeModel(scramble(model, random(7), 8).theirs);
    writeFileSync(b, theirs.replace(new RegExp(JAPANESE.source, `g${JAPANESE.flags.replace("g", "")}`), "x"));
    for (const args of [
      ["check", a],
      ["ddl", a],
      ["compare", a, "--with", b],
      ["compare", a, "--with", b, "--format", "markdown"],
      ["compare", a, "--with", b, "--format", "json"],
      ["compare", a, "--with", a],
      ["compare", a],
      ["alter", a],
      ["check", join(dir, "none.kasasagi.json")],
      ["--help"],
      ["nothing"],
    ]) {
      const { stdout, stderr } = await runIn("en", args);
      const lines = `${stdout}${stderr}`.split("\n").filter((l) => JAPANESE.test(l));
      expect(lines, `${name}: ${args.join(" ")}`).toEqual([]);
    }
  }
});
