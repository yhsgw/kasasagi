// check、compare、alter の --format json が返す誤り。符号ごとの場所は test/unit/issue-codes.test.ts で確かめる。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { run } from "../../src/cli/command.ts";
import { serializeModel } from "../../src/core/file.ts";
import type { InvalidFile } from "../../src/core/issue-report.ts";
import { DATABASES, type Database, emptyModel, FORMAT_VERSION } from "../../src/core/model.ts";
import { LANGUAGES } from "../../src/i18n/languages.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "json-"));
  vi.stubEnv("TMPDIR", dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

function save(name: string, content: unknown): string {
  writeFileSync(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  return join(dir, name);
}
async function command(...args: string[]) {
  let [out, err] = ["", ""];
  const code = await run(args, {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}
const empty = (database: Database) => ({
  ...emptyModel("x", database),
  ...(database === "postgresql" ? { schema: "public" } : {}),
});
const good = (database: Database = "postgresql") =>
  save("good.kasasagi.json", serializeModel(empty(database)));
/** リレーションが、ないカラムを指している */
const wrong = {
  ...empty("postgresql"),
  tables: ["p", "c"].map((name) => ({ name, columns: [{ name: "id", type: "integer" }] })),
  relations: [
    {
      name: "fk",
      parent: { table: "p", columns: ["id"] },
      child: { table: "c", columns: ["p_id"] },
      childCardinality: "0..n",
    },
  ],
};
const WRONG_ISSUE = {
  severity: "error",
  code: "unknownColumn",
  at: { relation: "fk", table: "c", column: "p_id" },
  pointer: "/relations/0/child/columns/0",
  message: "リレーション fk: カラム「c.p_id」がありません",
};
const invalid = (file: string, ...issues: object[]) => ({
  outputVersion: 1,
  result: "invalid",
  file,
  issues,
});
const JSON_JA = ["--format", "json", "--lang", "ja"];

describe("読めないモデル", () => {
  test.each([
    ["check", []],
    ["compare", ["--db"]],
    ["alter", ["--db"]],
  ])("%s は、標準出力に JSON、標準エラーに今までどおりの文を出し、2 で終わる", async (name, more) => {
    const found = await command(name, save("bad.kasasagi.json", wrong), ...more, ...JSON_JA);
    expect(found.code).toBe(2);
    expect(JSON.parse(found.out)).toEqual(invalid("bad.kasasagi.json", WRONG_ISSUE));
    expect(found.err).toBe(`ファイルの内容に誤りがあります\n  ${WRONG_ISSUE.message}\n`);
  });

  test.each([
    ["check", []],
    ["ddl", []],
    ["compare", ["--db"]],
    ["compare", ["--db", "--format", "markdown"]],
    ["alter", ["--db"]],
  ])("%s %j は、JSON を選ばなければ、標準出力を空にする", async (name, more) => {
    const found = await command(name, save("bad.kasasagi.json", wrong), ...more, "--lang", "ja");
    expect(found).toEqual({
      ...{ code: 2, out: "" },
      err: `ファイルの内容に誤りがあります\n  ${WRONG_ISSUE.message}\n`,
    });
  });

  test("標準エラーは 20 件までだが、JSON には全部を出す", async () => {
    const tables = Array.from({ length: 30 }, (_, i) => ({ name: `t${i}`, columns: [{ name: "a" }] }));
    const found = await command(
      "check",
      save("m.kasasagi.json", { ...empty("postgresql"), tables }),
      ...JSON_JA,
    );
    expect(found.err.split("\n")).toHaveLength(23);
    expect((JSON.parse(found.out) as InvalidFile).issues.map((i) => i.pointer)).toEqual(
      tables.map((_, i) => `/tables/${i}/columns/0`),
    );
  });

  test("ほかの理由の 2 では、標準出力を空にする", async () => {
    vi.stubEnv("PGHOST", "127.0.0.1");
    vi.stubEnv("PGPORT", "1");
    vi.stubEnv("PGPASSWORD", "himitsu-pass");
    const [mine, bad] = [good(), save("bad.kasasagi.json", wrong)];
    const other = save("mysql.kasasagi.json", serializeModel(empty("mysql")));
    mkdirSync(join(dir, "folder.kasasagi.json"));
    for (const args of [
      ["check", join(dir, "gone.kasasagi.json")],
      ["check", join(dir, "folder.kasasagi.json")],
      ["check", save("bad.json", wrong)],
      ["check", bad, "--unknown"],
      ["check"],
      ["check", bad, mine],
      ["compare", bad],
      ["compare", mine, "--db"],
      ["compare", mine, "--with", join(dir, "gone.kasasagi.json")],
      ["compare", mine, "--with", other],
      ["compare", mine, "--with", save("x.sql", "create table t (a int);")],
      ["alter", bad],
      ["alter", mine, "--db"],
    ]) {
      const found = await command(...args, ...JSON_JA);
      if (args[0] === "alter" && args.length === 2) {
        // --db がないことより先に、モデルを読む
        expect(JSON.parse(found.out)).toMatchObject({ result: "invalid" });
        continue;
      }
      expect(found, args.join(" ")).toMatchObject({ code: 2, out: "" });
      expect(found.err).not.toBe("");
      expect(found.err).not.toContain("himitsu-pass");
    }
  });
});

describe("compare --with の相手", () => {
  test("モデルとしての誤りは、相手の名前で返す", async () => {
    const args = ["compare", good(), "--with", save("other.kasasagi.json", wrong)];
    const found = await command(...args, ...JSON_JA);
    expect(found.code).toBe(2);
    expect(JSON.parse(found.out)).toEqual(invalid("other.kasasagi.json", WRONG_ISSUE));
    expect(found.err).toBe(`ファイルの内容に誤りがあります\n  ${WRONG_ISSUE.message}\n`);
    expect((await command(...args, "--format", "markdown")).out).toBe("");
  });

  test.each(DATABASES)(
    "%s: 名前が .kasasagi.json のときだけ、notJson か notModel を返す",
    async (database) => {
      const mine = good(database);
      for (const [body, issue] of [
        ["{\n  himitsu", { severity: "error", code: "notJson", line: 2, column: 3 }],
        ['{ "himitsu": "himitsu" }', { severity: "error", code: "notModel" }],
        ['["himitsu"]', { severity: "error", code: "notModel" }],
      ] as const) {
        const named = await command("compare", mine, "--with", save("o.kasasagi.json", body), ...JSON_JA);
        expect(named.code).toBe(2);
        const { issues, ...rest } = JSON.parse(named.out) as InvalidFile;
        expect(rest).toEqual({ outputVersion: 1, result: "invalid", file: "o.kasasagi.json" });
        expect(issues).toEqual([{ ...issue, message: expect.any(String) }]);
        expect(named.out + named.err).not.toContain("himitsu");
        if (issue.code === "notJson") expect(named.err).toBe("JSON として読めません(2 行目の 3 文字目)\n");

        const other = await command("compare", mine, "--with", save("o.json", body), ...JSON_JA);
        expect(other).toMatchObject({ code: 2, out: "" });
        expect(other.err).not.toContain("himitsu");
      }
    },
  );

  test("SQLite: 別の JSON の中の SQL も、理由の文に出さない", async () => {
    const body = JSON.stringify({ a: 'x";create table himitsu (himitsu himitsu himitsu, (' });
    const mine = good("sqlite");
    for (const name of ["o.kasasagi.json", "o.json"]) {
      const found = await command("compare", mine, "--with", save(name, body), ...JSON_JA);
      expect(found.code).toBe(2);
      expect(found.out + found.err).not.toContain("himitsu");
      expect(found.err).toContain("kasasagi のファイルではありません");
    }
    // SQL のファイルでは、直すために要る
    const sql = save("o.sql", "create table t (himitsu himitsu, (");
    expect((await command("compare", mine, "--with", sql, ...JSON_JA)).err).toContain(
      "SQL として実行できません",
    );
  });

  test("名前が .kasasagi.json でも、書き出した定義として読めるなら、今までどおり比べる", async () => {
    const found = await command(
      ...["compare", good("sqlite"), "--with", save("o.kasasagi.json", "create table t (a int);")],
      ...JSON_JA,
    );
    expect(found).toMatchObject({ code: 1, err: "" });
    expect(JSON.parse(found.out)).toMatchObject({ result: "different" });
  });
});

describe("中身を出さない", () => {
  const SECRET = "himitsu-no-atai";
  test.each(LANGUAGES)("JSON として読めないファイルは、行と桁だけを出す: %s", async (language) => {
    for (const body of [
      SECRET,
      `{ "password": "${SECRET}", x`,
      `{"a":"${SECRET}\n"}`,
      `[${SECRET}]`,
      `"${SECRET}`,
    ]) {
      const file = save("m.kasasagi.json", body);
      for (const [name, ...more] of [["check"], ["ddl"], ["compare", "--db"], ["alter", "--db"]] as const) {
        const json = name === "ddl" ? [] : ["--format", "json"];
        const found = await command(name, file, ...more, ...json, "--lang", language);
        expect(found.code).toBe(2);
        expect(found.out + found.err).not.toMatch(/himitsu|password/);
        expect(found.err).toMatch(language === "ja" ? /\d+ 行目の \d+ 文字目/ : /line \d+, column \d+/);
        if (name === "ddl") continue;
        const [issue] = (JSON.parse(found.out) as InvalidFile).issues;
        // 標準エラーと同じ文
        expect(found.err).toBe(`${issue?.message}\n`);
        expect(Object.keys(issue ?? {})).toEqual(["severity", "code", "line", "column", "message"]);
      }
    }
  });

  test.each(LANGUAGES)("モデルではない JSON は、名前も値も出さない: %s", async (language) => {
    for (const body of [
      { [SECRET]: SECRET },
      { format: SECRET, formatVersion: SECRET, database: SECRET, tables: [{ name: SECRET }] },
      { database: SECRET, tables: [{ [SECRET]: 1 }], layout: { [SECRET]: 1 } },
      [SECRET],
      `"${SECRET}"`,
    ]) {
      const found = await command(
        "check",
        save("m.kasasagi.json", body),
        "--format",
        "json",
        "--lang",
        language,
      );
      expect(found.code).toBe(2);
      expect(found.out + found.err).not.toContain(SECRET);
      expect((JSON.parse(found.out) as InvalidFile).issues).toEqual([
        { severity: "error", code: "notModel", message: found.err.trimEnd() },
      ]);
    }
  });
});

test("制御文字や見えない文字のある名前でも、正しい JSON になり、端末や CI の命令にならない", async () => {
  const name = "a\u001b[2J\u202e\n::error::b/~\u200b##[x]";
  const tables = [{ name: "t", columns: [{ name: "a", type: "integer", [name]: 1 }] }];
  const layout = { [name]: { x: 0, y: 0 } };
  for (const [content, pointer, at] of [
    [
      { ...empty("postgresql"), tables },
      `/tables/0/columns/0/${name.replace("/~", "~1~0")}`,
      { table: "t", column: "a" },
    ],
    [{ ...empty("postgresql"), layout }, `/layout/${name.replace("/~", "~1~0")}`, { table: name }],
  ] as const) {
    const found = await command("check", save("m.kasasagi.json", content), ...JSON_JA);
    expect(found.code).toBe(2);
    for (const text of [found.out, found.err]) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字がないことを確かめるため
      expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u202e]/);
      expect(text).not.toMatch(/^\s*::/m);
      expect(text).not.toMatch(/##\w*\[/);
    }
    expect(JSON.parse(found.out)).toMatchObject({ issues: [{ pointer, at }] });
  }
});

test("設計の誤りと注意には、今までの項目に、符号と場所を足す", async () => {
  const table = { name: "t", columns: [{ name: "a", type: "varchar(0)" }] };
  const file = save("m.kasasagi.json", { ...empty("postgresql"), tables: [table] });
  const found = await command("check", file, ...JSON_JA);
  expect(found).toMatchObject({ code: 1, err: "" });
  expect(JSON.parse(found.out)).toEqual({
    ...{ outputVersion: 1, result: "error", file: "m.kasasagi.json" },
    issues: [
      {
        ...{ severity: "error", table: "t", code: "invalidType", at: { table: "t", column: "a" } },
        ...{ pointer: "/tables/0/columns/0/type", message: expect.stringContaining("t: a: ") },
      },
      {
        ...{ severity: "warning", table: "t", code: "noPrimaryKey", at: { table: "t" } },
        ...{ pointer: "/tables/0", message: "t: 主キーがありません" },
      },
    ],
  });
});

test("省いた項目の誤りは、ファイルにないところを指さず、それを書くところを指す", async () => {
  const views = [{ name: "v" }];
  const file = save("m.kasasagi.json", { ...empty("postgresql"), formatVersion: FORMAT_VERSION, views });
  const { issues } = JSON.parse((await command("check", file, ...JSON_JA)).out) as InvalidFile;
  expect(issues).toMatchObject([{ code: "invalidQuery", at: { view: "v" }, pointer: "/views/0" }]);
});

test("文書の例は、本当に出るもの", async () => {
  const text = readFileSync(new URL("../../docs/commands.md", import.meta.url), "utf8");
  const [example] = [...text.matchAll(/^```json\n([\s\S]*?)^```$/gm)]
    .map(([, code]) => JSON.parse(code as string) as InvalidFile)
    .filter((e) => e.result === "invalid");
  const columns = [{ name: "id", type: "integer" }];
  const shop = {
    ...empty("postgresql"),
    tables: [
      { name: "customers", columns },
      { name: "orders", columns },
    ],
    relations: [
      {
        ...{ name: "orders_customer_id_fkey", childCardinality: "0..n" },
        parent: { table: "customers", columns: ["id"] },
        child: { table: "orders", columns: ["cust_id"] },
      },
    ],
  };
  const found = JSON.parse((await command("check", save("shop.kasasagi.json", shop), ...JSON_JA)).out);
  expect(example?.issues).toHaveLength(1);
  found.issues[0].message = "…";
  expect(found).toEqual(example);
});
