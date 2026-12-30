// check、ddl、compare のコマンド。本物の DB との接続は test/db/command.test.ts で確かめる。
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { COMMAND_NAMES, run } from "../../src/cli/command.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { renameColumn } from "../../src/core/edit.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model, type Table } from "../../src/core/model.ts";

const shop = parseModel(readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8"));

const MAIN = join(import.meta.dirname, "../../src/cli/main.ts");

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "command-"));
  // 一緒に動くほかのテストが、一時ファイルの残りを調べているので、場所を分ける
  vi.stubEnv("TMPDIR", dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

const at = (name: string) => join(dir, name);
function save(name: string, model: Model): string {
  writeFileSync(at(name), serializeModel(model));
  return at(name);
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
const model = (database: Model["database"], ...tables: Table[]): Model => ({
  ...emptyModel("x", database),
  tables,
});
const edited = (edit: (m: Model) => void): Model => {
  const copy = structuredClone(shop);
  edit(copy);
  return copy;
};

/** 端末や CI への命令として働く行がないこと */
function expectHarmless(text: string): void {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字がないことを確かめるため
  expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  expect(text).not.toMatch(/^\s*::/m);
  expect(text).not.toMatch(/##\w*\[/);
}

describe("終了コード", () => {
  test("0: 違いがない", async () => {
    const [a, b] = [save("a.kasasagi.json", shop), save("b.kasasagi.json", shop)];
    const found = await command("compare", a, "--with", b);
    expect(found).toMatchObject({ code: 0, err: "" });
    expect(found.out).toContain("違いはありません");
    // 比べていないものは、なくても必ず書く
    expect(found.out).toContain("所有者と権限、データ");
    expect((await command("check", a)).code).toBe(0);
    expect((await command("ddl", a)).code).toBe(0);
  });

  test("1: 確かな違いがある。check と ddl では、設計のエラー", async () => {
    const a = save("a.kasasagi.json", shop);
    const b = save(
      "b.kasasagi.json",
      edited((m) => m.tables.push({ name: "added", columns: [] })),
    );
    expect((await command("compare", a, "--with", b)).code).toBe(1);

    const bad = save(
      "bad.kasasagi.json",
      model("postgresql", { name: "t", columns: [{ name: "a", type: "nothing(" }] }),
    );
    expect(await command("check", bad)).toMatchObject({ code: 1, err: "" });
    // エラーのある設計の DDL は、途中まででも出さない
    const ddl = await command("ddl", bad);
    expect(ddl).toMatchObject({ code: 1, out: "" });
    expect(ddl.err).not.toBe("");
    expect(await command("ddl", bad, "--output", at("x.sql"))).toMatchObject({ code: 1 });
    expect(existsSync(at("x.sql"))).toBe(false);
  });

  test("注意だけなら 0、--strict なら 1", async () => {
    const warned = save(
      "w.kasasagi.json",
      model("postgresql", { name: "no_key", columns: [{ name: "a", type: "integer" }] }),
    );
    const found = await command("check", warned);
    expect(found).toMatchObject({ code: 0 });
    expect(found.out).toContain("注意");
    expect((await command("check", warned, "--strict")).code).toBe(1);
  });

  test("3: 要確認だけがある", async () => {
    const of = (sql: string): Model => ({
      ...model("postgresql", { name: "t", columns: [{ name: "a", type: "integer", default: sql }] }),
    });
    const a = save("a.kasasagi.json", of("now() - f(1)"));
    const b = save("b.kasasagi.json", of("(now() - f((1)::bigint))"));
    expect((await command("compare", a, "--with", b)).code).toBe(3);
    // 図にできないものがあるだけでも、0 にはしない
    writeFileSync(at("x.sql"), "CREATE TABLE t (id INTEGER CHECK (id > 0));");
    const c = save(
      "c.kasasagi.json",
      model("sqlite", { name: "t", columns: [{ name: "id", type: "INTEGER" }] }),
    );
    const found = await command("compare", c, "--with", at("x.sql"));
    expect(found.code).toBe(3);
    expect(found.out).toMatch(/CHECK 制約.*id > 0/);
  });

  test("2: 実行できない。理由は標準エラーに出し、標準出力には何も出さない", async () => {
    const a = save("a.kasasagi.json", shop);
    const other = save("m.kasasagi.json", model("mysql"));
    writeFileSync(at("broken.kasasagi.json"), "{");
    writeFileSync(at("empty.sql"), "");
    writeFileSync(at("mysql.json"), '{"format":"kasasagi-mariadb-1"}');
    const lite = save(
      "lite.kasasagi.json",
      model("sqlite", { name: "t", columns: [{ name: "a", type: "INTEGER" }] }),
    );
    mkdirSync(at("folder.kasasagi.json"));
    const cases: string[][] = [
      [],
      ["nothing"],
      ["check"],
      ["check", a, a],
      ["check", a, "--db"],
      ["check", at("none.kasasagi.json")],
      ["check", at("folder.kasasagi.json")],
      ["check", at("broken.kasasagi.json")],
      ["check", a, "--format", "markdown"],
      ["ddl", a, "--output", at("no/folder.sql")],
      ["ddl", a, "--output", a],
      ["compare", a],
      ["compare", a, "--db", "--with", a],
      ["compare", a, "--with", at("none.json")],
      ["compare", a, "--with", at("empty.sql")],
      ["compare", a, "--with", other],
      ["compare", other, "--with", at("mysql.json")],
      ["compare", lite, "--with", at("empty.sql")],
      ["compare", lite, "--db"],
      ["compare", other, "--db", "--schema", "x"],
      ["compare", a, "--with", a, "--schema", "x"],
      ["compare", a, "--with", a, "--format", "xml"],
      ["compare", a, "--with", a, "--ignore", "table"],
      ["compare", a, "--with", a, "--rename", "nothing=x"],
      ["compare", a, "--with", a, "--rename", "x"],
      ["compare", a, "--with", a, "--accept", "table:none"],
      ["compare", a, "--with", a, "--reviewed", at("none.json")],
    ];
    for (const args of cases) {
      const found = await command(...args);
      expect({ args, code: found.code, out: found.out }).toEqual({ args, code: 2, out: "" });
      expect(found.err, args.join(" ")).not.toBe("");
      expectHarmless(found.err);
    }
  });

  test("本物のプロセスでも、終了コードと、2 つの出力が分かれる", () => {
    const a = save("a.kasasagi.json", shop);
    const start = (...args: string[]) =>
      spawnSync(process.execPath, [MAIN, ...args], {
        encoding: "utf8",
      });
    expect(start("ddl", a)).toMatchObject({ status: 0, stdout: generateDdl(shop), stderr: "" });
    expect(start("check", at("none.kasasagi.json"))).toMatchObject({ status: 2, stdout: "" });
  });

  test.each([
    ["postgresql", "PGPORT", ["compare", "alter"]],
    ["mysql", "MYSQL_TCP_PORT", ["compare"]],
    ["mariadb", "MYSQL_TCP_PORT", ["compare"]],
  ] as const)("%s: %s が番号でなければ、待ち続けずに 2 で終わる", (database, variable, commands) => {
    const a = save("a.kasasagi.json", model(database));
    for (const name of commands)
      for (const port of ["himitsu", "0", "65536", "54 32", "5432x"]) {
        const env = { ...process.env, PGHOST: "127.0.0.1", MYSQL_HOST: "127.0.0.1", [variable]: port };
        const found = spawnSync(process.execPath, [MAIN, name, a, "--db"], { encoding: "utf8", env });
        expect({ port, ...found }).toMatchObject({ port, status: 2, stdout: "" });
        expect(found.stderr).toMatch(/^ポート番号が正しくありません\n$/);
      }
  });

  test("終わらない待ちが残っても、2 で終わる", () => {
    // コマンドの代わりに、終わらないものを読み込ませる
    const never =
      'export const run = () => new Promise(() => {}); export const unexpectedFailure = (n) => "x:" + n;';
    const hook = `import { registerHooks } from "node:module";
      registerHooks({ resolve: (name, context, next) => name === "./command.ts"
        ? { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(never)}`)}, shortCircuit: true }
        : next(name, context) });`;
    const args = ["--import", `data:text/javascript,${encodeURIComponent(hook)}`, MAIN, "check"];
    const found = spawnSync(process.execPath, args, { encoding: "utf8" });
    expect(found).toMatchObject({ status: 2, stdout: "", stderr: "x:unfinished\n" });
  });
});

describe("コマンドの名前", () => {
  const source = (path: string) => readFileSync(join(import.meta.dirname, "../..", path), "utf8");
  test("3 つの入り口でそろっている。漏れると、画面の起動として扱われる", () => {
    expect(COMMAND_NAMES).toEqual(["check", "ddl", "compare", "alter", "format", "show", "import", "guide"]);
    const packaged = source("packaging/bin/kasasagi.js").match(/^var commands = (\[.*\]);$/m)?.[1];
    expect(JSON.parse(packaged ?? "[]")).toEqual(COMMAND_NAMES);
    const script = source("kasasagi").match(/^case "\$\{1:-\}" in (.*)\) run_command "\$@" ;; esac$/m)?.[1];
    expect(script?.split(" | ")).toEqual(COMMAND_NAMES);
  });
  test("使い方と、同じ名前のフォルダの説明に、すべてある", async () => {
    const files = ["ja", "en"].flatMap((l) => [`src/i18n/${l}.ts`, `docker/messages/${l}.sh`]);
    for (const name of COMMAND_NAMES) {
      // guide だけは、ファイルを受け取らない
      const rest = name === "guide" ? "\\b" : " +<";
      const used = new RegExp(`^  (\\{command\\}|\\./kasasagi) ${name}${rest}`, "gm");
      for (const file of files)
        expect(source(file).match(used)?.length, `${file} ${name}`).toBeGreaterThan(1);
      for (const file of ["docs/usage.md", "docs/en/usage.md"])
        expect(source(file).match(/^- .*`\.\/check`.*$/m)?.[0], `${file} ${name}`).toContain(`\`${name}\``);
      expect((await command(name, "--help")).code).toBe(0);
    }
  });
});

describe("コンテナを使わないときの引数", () => {
  test("--local-db は、受け取って何もしない。--db がなければ断る", async () => {
    const lite = save("lite.kasasagi.json", { ...emptyModel("x", "sqlite") });
    // 接続する前に、DB の種類で断られる。標準出力には、何も混ざらない
    const { code, out, err } = await command("compare", lite, "--db", "--local-db");
    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toContain("--local-db は不要です");
    expect(err).toContain("SQLite");
    for (const args of [
      ["compare", lite, "--with", lite, "--local-db"],
      ["alter", lite, "--local-db"],
    ]) {
      expect((await command(...args)).err).toBe("--local-db は --db と一緒に使ってください\n");
    }
    expect((await command("check", lite, "--local-db")).err).toContain("指定が正しくありません: --local-db");
  });
  test("コマンドのあとの --help は、使い方を出して 0 で終わる", async () => {
    for (const args of [
      ["compare", "--help"],
      ["check", "x", "-h"],
    ]) {
      const { code, out, err } = await command(...args);
      expect({ code, err }).toEqual({ code: 0, err: "" });
      expect(out).toContain("kasasagi compare <モデル> --db");
    }
    expect((await command("check", "--", "--help")).code).toBe(2);
  });
  test("案内のコマンドは、そのまま打てる形にする。コンテナでは ./kasasagi", () => {
    const help = (env: Record<string, string>) =>
      spawnSync(process.execPath, [join(import.meta.dirname, "../../src/cli/main.ts"), "help"], {
        encoding: "utf8",
        env: { ...process.env, ...env },
      }).stdout;
    expect(help({})).toMatch(/^ {2}kasasagi check/m);
    // --local-db を付けて起動すると、空の値になる
    const inside = help({ KASASAGI_IN_CONTAINER: "" });
    expect(inside).toMatch(/^ {2}\.\/kasasagi check/m);
    expect(inside).not.toMatch(/(?<!\.\/)kasasagi (check|ddl|compare|alter|format|show|import) /);
  });
});

describe("認証情報", () => {
  test("パスワードと接続先の URL は受け取らない。断る文にも、値を出さない", async () => {
    const a = save("a.kasasagi.json", shop);
    for (const args of [
      ["compare", a, "--db", "--password", "himitsu"],
      ["compare", a, "--db", "--password=himitsu"],
      ["compare", a, "--db", "-phimitsu"],
      ["compare", a, "--db", "--pass=himitsu"],
      ["compare", a, "postgres://user:himitsu@db.example/app"],
      ["compare", a, "--with", "mysql://user:himitsu@db.example/app"],
      ["postgres://user:himitsu@db.example/app"],
      ["himitsu"],
      ["check", a, "himitsu"],
    ]) {
      const { code, out, err } = await command(...args);
      expect({ args, code }).toEqual({ args, code: 2 });
      expect(out + err).not.toContain("himitsu");
      expect(out + err).not.toContain("db.example");
    }
  });
});

describe("DB やファイルに仕込まれた文字", () => {
  const evil = "\u001b[31m::error::x\r\n::set-output name=a::b\n##[error]y ##vso[task.x]z\u202e\u0085\u2028";
  const sql = `CREATE TABLE "::error::t" (id INTEGER, "::warning::c" TEXT DEFAULT '${evil}',
    CHECK (id <> '${evil}')) /* ${evil} */;
    CREATE TABLE t (id INTEGER /* ${evil} */);
    CREATE VIEW "::v" AS SELECT id
::error::x FROM t;`;

  test("どの形の出力にも、命令として働く形では出ない", async () => {
    writeFileSync(at("evil.sql"), sql);
    const a = save(
      "a.kasasagi.json",
      model("sqlite", { name: "t", columns: [{ name: "id", type: "TEXT" }] }),
    );
    for (const format of ["text", "markdown", "json"]) {
      const { code, out, err } = await command("compare", a, "--with", at("evil.sql"), "--format", format);
      expect(err).toBe("");
      expect(code).toBe(1);
      expect(out).toContain("error");
      expectHarmless(out);
    }
    // JSON では、もとの値を正確に読める
    const { out } = await command("compare", a, "--with", at("evil.sql"), "--format", "json");
    const table = JSON.parse(out).differences.find((d: { name: string }) => d.name === "::error::t");
    expect(table.theirs.columns[1].default).toBe(`'${evil}'`);
  });

  test("壊れたファイルの内容も、そのままは出さない", async () => {
    const text = serializeModel(shop).replace('"name": "orders"', `"name": ${JSON.stringify(evil)}`);
    writeFileSync(at("a.kasasagi.json"), text);
    const { code, err } = await command("check", at("a.kasasagi.json"));
    expect(code).toBe(2);
    expectHarmless(err);
  });

  test("DDL は書き換えずに、端末へ出すのを断る。ファイルには書ける", async () => {
    const a = save(
      "a.kasasagi.json",
      model("postgresql", {
        name: "t",
        logicalName: "x",
        comment: "a\n::error::b",
        columns: [{ name: "id", type: "integer" }],
      }),
    );
    const found = await command("ddl", a);
    expect(found).toMatchObject({ code: 2, out: "" });
    expect(found.err).toContain("--output");
    expect(await command("ddl", a, "--output", at("out.sql"))).toMatchObject({ code: 0, out: "" });
    expect(readFileSync(at("out.sql"), "utf8")).toContain("\n::error::b");
  });

  test("markdown では、DB の中の文がリンクや呼びかけとして働かない", async () => {
    const a = save("a.kasasagi.json", shop);
    const b = save("b.kasasagi.json", {
      ...shop,
      tables: [
        ...shop.tables,
        { name: "`` @all <img src=x> [a](b)", columns: [{ name: "id", type: "integer" }] },
      ],
    });
    const { out } = await command("compare", a, "--with", b, "--format", "markdown");
    expect(out).toContain('``` "`` @all <img src=x> [a](b)" ```');
  });
});

describe("出力", () => {
  const changed = () =>
    edited((m) => {
      const [t] = m.tables;
      if (t?.columns[1]) t.columns[1].notNull = !t.columns[1].notNull;
      if (t) t.logicalName = "別の名前";
    });

  test("JSON の形", async () => {
    const [a, b] = [save("a.kasasagi.json", shop), save("b.kasasagi.json", changed())];
    const { out } = await command("compare", a, "--with", b, "--format", "json");
    const found = JSON.parse(out);
    expect(Object.keys(found)).toEqual([
      "outputVersion",
      "result",
      "mine",
      "theirs",
      "differences",
      "renameCandidates",
      "notCompared",
      "information",
      "reviewed",
      "unusedReviews",
      "ignored",
      "moved",
    ]);
    expect(found).toMatchObject({
      outputVersion: 1,
      result: "different",
      mine: { file: "a.kasasagi.json" },
      theirs: { kind: "model", database: "postgresql", file: "b.kasasagi.json" },
    });
    expect(found.differences).toHaveLength(2);
    const check = await command("check", a, "--format", "json");
    expect(JSON.parse(check.out)).toMatchObject({ outputVersion: 1, result: "ok" });
  });

  test("--ignore で説明や順番を見ない。見なかった数は出す", async () => {
    const [a, b] = [
      save("a.kasasagi.json", shop),
      save(
        "b.kasasagi.json",
        edited((m) => Object.assign(m.tables[0] ?? {}, { logicalName: "別" })),
      ),
    ];
    expect((await command("compare", a, "--with", b)).code).toBe(1);
    const found = await command("compare", a, "--with", b, "--ignore", "description");
    expect(found.code).toBe(0);
    expect(found.out).toMatch(/論理名とコメントの違い 1 件/);
  });

  test("改名の候補を示し、--rename で決めると、改名として出す", async () => {
    const a = save("a.kasasagi.json", shop);
    const [t] = shop.tables;
    const [table, column] = [t?.name ?? "", t?.columns[1]?.name ?? ""];
    const b = save("b.kasasagi.json", renameColumn(shop, table, column, "renamed_to"));
    const option = `${table}.${column}=${table}.renamed_to`;
    expect((await command("compare", a, "--with", b)).out).toContain(`--rename ${option}`);
    const found = JSON.parse(
      (await command("compare", a, "--with", b, "--rename", option, "--format", "json")).out,
    );
    expect(found.differences.filter((d: { op: string }) => d.op !== "rename")).toEqual([]);
    expect(found.renameCandidates).toEqual([]);
    // 前と後ろの両方が相手にあるなら、改名ではない
    const c = save(
      "c.kasasagi.json",
      edited((m) => m.tables[0]?.columns.push({ name: "renamed_to", type: "integer" })),
    );
    const refused = await command("compare", a, "--with", c, "--rename", option);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("改名");
  });
});

describe("確認済みの記録", () => {
  const files = () => {
    const a = save("a.kasasagi.json", shop);
    return [
      a,
      save(
        "b.kasasagi.json",
        edited((m) => m.tables.push({ name: "migrations", columns: [{ name: "id", type: "text" }] })),
      ),
      at("a.kasasagi-reviewed.json"),
    ] as const;
  };

  test("--accept で足すと除かれ、件数は出る。内容が変わると、また出る", async () => {
    const [a, b, reviewed] = files();
    const before = readFileSync(a, "utf8");
    const accepted = await command("compare", a, "--with", b, "--accept", "table:migrations");
    expect(accepted.code).toBe(0);
    expect(readFileSync(a, "utf8")).toBe(before);
    expect(JSON.parse(readFileSync(reviewed, "utf8"))).toEqual({
      formatVersion: 1,
      reviewed: [
        { id: "table:migrations", fingerprint: expect.stringMatching(/^sha256:[0-9a-f]{64}$/), memo: "" },
      ],
    });
    // 隣のファイルは、指定しなくても読む
    const again = await command("compare", a, "--with", b);
    expect(again.code).toBe(0);
    expect(again.out).toContain("確認済みの 1 件を除きました");

    // メモは、確認し直しても残る
    writeFileSync(reviewed, readFileSync(reviewed, "utf8").replace('"memo": ""', '"memo": "移行の表"'));
    save(
      "b.kasasagi.json",
      edited((m) => m.tables.push({ name: "migrations", columns: [{ name: "id", type: "bigint" }] })),
    );
    const changed = await command("compare", a, "--with", b);
    expect(changed.code).toBe(1);
    expect(changed.out).toContain("内容が変わりました");
    await command("compare", a, "--with", b, "--accept", "table:migrations");
    expect(readFileSync(reviewed, "utf8")).toContain("移行の表");

    // 使わなくなった記録は、知らせるだけで消さない
    save("b.kasasagi.json", shop);
    const unused = await command("compare", a, "--with", b);
    expect(unused.code).toBe(0);
    expect(unused.out).toMatch(/使っていない記録 1 件[\s\S]*table:migrations/);
    expect(readFileSync(reviewed, "utf8")).toContain("table:migrations");
  });

  test("図にできないものも確認済みにでき、式が変わるとまた出る", async () => {
    const a = save(
      "a.kasasagi.json",
      model("sqlite", { name: "t", columns: [{ name: "id", type: "INTEGER" }] }),
    );
    const write = (n: number) => writeFileSync(at("x.sql"), `CREATE TABLE t (id INTEGER CHECK (id > ${n}));`);
    write(0);
    const found = JSON.parse((await command("compare", a, "--with", at("x.sql"), "--format", "json")).out);
    const [{ id }] = found.notCompared;
    expect((await command("compare", a, "--with", at("x.sql"), "--accept", id)).code).toBe(0);
    write(5);
    expect((await command("compare", a, "--with", at("x.sql"))).code).toBe(3);
  });

  test("壊れた記録は、ないものとして扱わず、2 で止める。書けないときも 2", async () => {
    const [a, b, reviewed] = files();
    for (const text of [
      "{",
      '{"formatVersion":2,"reviewed":[]}',
      '{"formatVersion":1,"reviewed":[{"id":"x","fingerprint":"y"}]}',
    ]) {
      writeFileSync(reviewed, text);
      expect((await command("compare", a, "--with", b)).code).toBe(2);
      expect((await command("compare", a, "--with", b, "--accept", "table:migrations")).code).toBe(2);
      expect(readFileSync(reviewed, "utf8")).toBe(text);
    }
    await rm(reviewed);
    // 1 つでも見つからなければ、何も書かない
    expect(
      (await command("compare", a, "--with", b, "--accept", "table:migrations", "--accept", "table:none"))
        .code,
    ).toBe(2);
    expect(existsSync(reviewed)).toBe(false);
    // 管理者は、書き込めないフォルダにも書ける
    if (process.getuid?.() === 0) return;
    chmodSync(dir, 0o500);
    const refused = await command("compare", a, "--with", b, "--accept", "table:migrations");
    chmodSync(dir, 0o700);
    expect(refused.code).toBe(2);
  });

  test("まとめて確認済みにする指定はない", async () => {
    const [a, b] = files();
    for (const args of [["--accept", "all"], ["--accept", "*"], ["--accept-all"], ["--accept", ""]]) {
      expect((await command("compare", a, "--with", b, ...args)).code).toBe(2);
    }
  });
});

test("SQLite は、DB のファイルとも比べられる", async () => {
  const mine = model("sqlite", { name: "t", columns: [{ name: "id", type: "INTEGER" }] });
  const db = new DatabaseSync(at("x.db"));
  db.exec(generateDdl(mine));
  db.close();
  expect((await command("compare", save("a.kasasagi.json", mine), "--with", at("x.db"))).code).toBe(0);
});

describe("リンク", () => {
  test("モデルがリンクなら、確認済みの記録は、本当のファイルの隣のものを使う", async () => {
    mkdirSync(at("real"));
    const real = save("real/shop.kasasagi.json", shop);
    symlinkSync(real, at("link.kasasagi.json"));
    const other = save(
      "b.kasasagi.json",
      edited((m) => m.tables.push({ name: "added", columns: [] })),
    );
    const args = ["compare", at("link.kasasagi.json"), "--with", other];
    expect(await command(...args, "--accept", "table:added")).toMatchObject({ code: 0 });
    expect(readdirSync(at("real")).sort()).toEqual(["shop.kasasagi-reviewed.json", "shop.kasasagi.json"]);
    expect((await command("compare", real, "--with", other)).code).toBe(0);
  });
  test("先のないリンクの記録を、「記録がない」と扱わず、置き換えない", async () => {
    const a = save("a.kasasagi.json", shop);
    symlinkSync("none.json", at("a.kasasagi-reviewed.json"));
    const found = await command("compare", a, "--with", a);
    expect(found).toMatchObject({ code: 2, out: "" });
    expect(found.err).toContain("リンクの先のファイルがありません");
    expect(lstatSync(at("a.kasasagi-reviewed.json")).isSymbolicLink()).toBe(true);
  });
  test("--output が、モデルを指すリンクなら書かない", async () => {
    const a = save("a.kasasagi.json", shop);
    symlinkSync(a, at("out.sql"));
    const before = readFileSync(a, "utf8");
    expect(await command("ddl", a, "--output", at("out.sql"))).toMatchObject({ code: 2 });
    expect(readFileSync(a, "utf8")).toBe(before);
  });
});
