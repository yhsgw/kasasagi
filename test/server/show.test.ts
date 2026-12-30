// モデルの一部だけを読む show の、コマンドとしての動き。読むだけで、何も書かないこと。
import { readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { run } from "../../src/cli/command.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { generateModel, withViews } from "../generate.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "show-"));
  vi.stubEnv("TMPDIR", dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});
const example = readFileSync("examples/shop.kasasagi.json", "utf8");
const shop = parseModel(example);
function save(content: string | Uint8Array | Model, name = "m.kasasagi.json"): string {
  const path = join(dir, name);
  const raw = typeof content === "string" || content instanceof Uint8Array;
  writeFileSync(path, raw ? content : serializeModel(content));
  return path;
}
const OLD = new Date("2020-01-02T03:04:05Z");
/** 動かす。どんな結果でも、ファイルとフォルダが変わらないことを、いつも確かめる */
async function show(path: string, ...args: string[]) {
  utimesSync(path, OLD, OLD);
  const look = () => ({
    names: readdirSync(dir),
    mtime: statSync(path).mtimeMs,
    bytes: readFileSync(path).toString("hex"),
  });
  const before = look();
  let [out, err] = ["", ""];
  const lang = args.includes("--lang") ? [] : ["--lang", "ja"];
  const code = await run(["show", path, ...args, ...lang], {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  expect(look()).toEqual(before);
  return { code, out, err };
}
const JSON_FORMAT = ["--format", "json"];

test("--table がなければ、テーブルとビューの一覧を出す", async () => {
  const { code, out, err } = await show(save(example));
  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(out).toBe(`# m.kasasagi.json: PostgreSQL、スキーマ "public"
# テーブル 2 件。名前、論理名(あれば)、カラムの数
  "customers" "顧客" 2
  "orders" "注文" 4
# 省いたもの: 型ドメイン 1 件、リレーション 1 件、図の位置(layout)
# 中身は、--table <名前> で見られます。--around 1 を足すと、直接つながるものも出します
`);
  const json = JSON.parse((await show(save(example), ...JSON_FORMAT)).out);
  expect(json).toEqual({
    outputVersion: 1,
    result: "ok",
    file: "m.kasasagi.json",
    database: "postgresql",
    schema: "public",
    tables: [
      { name: "customers", logicalName: "顧客", columns: 2 },
      { name: "orders", logicalName: "注文", columns: 4 },
    ],
    views: [],
    omitted: { domains: 1, tables: 0, views: 0, relations: 1, layout: 2 },
  });
});

test("--table と --around で、ファイルの行のまま出す。JSON は、同じ内容の値", async () => {
  const path = save(example);
  const known = new Set(example.split("\n"));
  const { code, out, err } = await show(path, "--table", "orders", "--around", "1");
  expect({ code, err }).toEqual({ code: 0, err: "" });
  const body = out.split("\n").filter((line) => line.startsWith(" "));
  expect(body.length).toBeGreaterThan(20);
  expect(body.filter((line) => !known.has(line))).toEqual([]);
  expect(out).toContain('"name": "orders_customer_id_fkey"');

  const json = JSON.parse((await show(path, "--table", "orders", "--around=1", ...JSON_FORMAT)).out);
  const raw = JSON.parse(example);
  expect(json).toEqual({
    outputVersion: 1,
    result: "ok",
    file: "m.kasasagi.json",
    database: "postgresql",
    schema: "public",
    requested: ["orders"],
    around: 1,
    formatted: true,
    domains: raw.domains,
    tables: raw.tables,
    views: [],
    relations: raw.relations,
    outside: { relations: [], views: [] },
    untracedViews: [],
    omitted: { domains: 0, tables: 0, views: 0, relations: 0, layout: 2 },
  });
});

test("--table は繰り返せる。1,000 テーブルでも、出した行はすべてファイルにある", async () => {
  const text = serializeModel(withViews(generateModel(1000), 50));
  const path = save(text);
  const known = new Set(text.split("\n"));
  const { code, out } = await show(path, "--table", "table_00500", "--table", "view_00002", "--around", "2");
  expect(code).toBe(0);
  const body = out.split("\n").filter((line) => line.startsWith(" "));
  expect(body.filter((line) => !known.has(line))).toEqual([]);
  expect(body).toContain('      "name": "table_00500",');
  expect(body).toContain('      "name": "view_00002",');
});

/** 論理名の 1 文字だけが、UTF-8 として正しくない */
const invalidUtf8 = Buffer.from(example.replace('"注文"', '"\u0001"')).map((b) => (b === 1 ? 0xff : b));

describe("整っていないファイル", () => {
  test.each([
    ["1 行に書いたもの", JSON.stringify(JSON.parse(example))],
    ["改行が CRLF", example.replaceAll("\n", "\r\n")],
    ["空白だけが違う", example.replace('"name": "orders"', '"name":  "orders"')],
    ["先頭に BOM がある", `\ufeff${example}`],
    ["UTF-8 でない文字がある。check と同じく読める", invalidUtf8],
    ["同じ項目の重複。check と同じく読める", example.replace("{", '{ "name": "x",')],
  ])("%s なら、行が違うことを知らせる", async (_, text) => {
    const path = save(text);
    const { code, out } = await show(path, "--table", "orders");
    expect(code).toBe(0);
    expect(out).toContain("# このファイルは整っていないので");
    expect(JSON.parse((await show(path, "--table", "orders", ...JSON_FORMAT)).out).formatted).toBe(false);
  });
  test("整っていれば、知らせない", async () => {
    expect((await show(save(example), "--table", "orders")).out).not.toContain("整っていない");
  });
});

describe("--around の値", () => {
  test.each(["-1", "1.5", "x", "", "1e3", "+1", " 1", "0x1", "１"])("%j は断る", async (value) => {
    const { code, out, err } = await show(save(example), "--table", "orders", `--around=${value}`);
    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toBe("--around には、0 以上の整数を指定してください\n");
  });
  test("大きすぎる段数は、つながるものがなくなったところで止まる", async () => {
    for (const value of ["1000000", "9".repeat(400)]) {
      const { code, out } = await show(save(example), "--table", "orders", "--around", value, ...JSON_FORMAT);
      expect(code).toBe(0);
      expect(JSON.parse(out).tables).toHaveLength(2);
    }
  });
  test("0 は、省いたときと同じ", async () => {
    const path = save(example);
    const zero = await show(path, "--table", "orders", "--around", "0");
    expect(zero).toEqual(await show(path, "--table", "orders"));
  });
  test("--table がなければ断る", async () => {
    const { code, out, err } = await show(save(example), "--around", "1");
    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toBe("--around は --table と一緒に使ってください\n");
  });
});

describe("実行できないとき", () => {
  test.each([[[]], [JSON_FORMAT]])("名前がなければ、近い名前を出して 2 で終わる %j", async (format) => {
    const path = save(example);
    const args = ["--table", "order", "--table", "orders", "--table", "zz\u001b[31m\n::x"];
    const { code, out, err } = await show(path, ...args, ...format);
    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toBe(`"order" という名前のテーブルもビューもありません。近い名前: "orders"
"zz\\u001b[31m\\n::x" という名前のテーブルもビューもありません
--table を付けずに動かすと、一覧が見られます
`);
  });
  test("読めないモデルは 2。JSON なら invalid", async () => {
    const path = save(example.replace('"columns": ["customer_id"]', '"columns": ["cust_id"]'));
    const text = await show(path);
    expect({ code: text.code, out: text.out }).toEqual({ code: 2, out: "" });
    const { code, out, err } = await show(path, "--table", "orders", ...JSON_FORMAT);
    expect(code).toBe(2);
    expect(JSON.parse(out)).toMatchObject({ result: "invalid", issues: [{ code: "unknownColumn" }] });
    expect(err).toBe(text.err);
  });
  test("モデルではない名前のファイル", async () => {
    expect(await show(save(example, "m.json"))).toMatchObject({ code: 2, out: "" });
  });
});

test("ビューのないモデルとあるモデル、どの言語でも、知らせと中身の行を見分けられる", async () => {
  const path = save(withViews(shop, 3));
  for (const lang of LANGUAGES) {
    for (const args of [[], ["--table", "view_00000"], ["--table", "orders", "--around", "9"]]) {
      const { code, out } = await show(path, ...args, "--lang", lang);
      expect(code).toBe(0);
      expect(out).toMatch(/^# m\.kasasagi\.json: /);
      expect(out.split("\n").filter((line) => !/^(# .| {2,}\S|$)/.test(line))).toEqual([]);
    }
  }
});
