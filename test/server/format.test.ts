// モデルのファイルを整える format。利用者のファイルを書き換えるので、失うものがないことを、いちばんに確かめる。
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { InvalidFile } from "../../src/core/issue-report.ts";
import { DATABASES, emptyModel, FORMAT_VERSION, formatVersionOf, type Model } from "../../src/core/model.ts";
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { ACCEPTED as BIGQUERY, trickyBigQuery } from "../bigquery-samples.ts";
import { generateModel, withViews } from "../generate.ts";
import { forMariadb, ACCEPTED as MARIADB, trickyMariadb } from "../mariadb-samples.ts";
import { forMysql, ACCEPTED as MYSQL, trickyMysql } from "../mysql-samples.ts";
import { builtinNamesModel, cyclicModel, trickyModel } from "../samples.ts";
import { ACCEPTED as SQLITE, trickySqlite } from "../sqlite-samples.ts";
import { bigqueryViews, mysqlViews, postgresqlViews, sqliteViews } from "../view-samples.ts";
import { openApp } from "./opened.ts";

/** 書き込みの途中で起こすこと */
const failing = vi.hoisted(() => ({
  code: undefined as string | undefined,
  at: "write" as "open" | "write" | "rename",
  meanwhile: undefined as (() => void) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const problem = () => Object.assign(new Error("himitsu"), { code: failing.code });
  return {
    ...real,
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      const content = await real.readFile(...args);
      const { meanwhile } = failing;
      failing.meanwhile = undefined;
      // 読み終えたところで、ほかの人が書き換える
      meanwhile?.();
      return content;
    },
    open: async (...args: Parameters<typeof real.open>) => {
      if (failing.code && failing.at === "open") throw problem();
      const handle = await real.open(...args);
      if (failing.code && failing.at === "write") {
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async (text) => {
          // 半分だけ書けたところで、いっぱいになる
          await write(String(text).slice(0, 40));
          throw problem();
        };
      }
      return handle;
    },
  };
});
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      if (failing.code && failing.at === "rename")
        throw Object.assign(new Error("himitsu"), { code: failing.code });
      real.renameSync(from, to);
    },
  };
});
const { run } = await import("../../src/cli/command.ts");

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "format-"));
  vi.stubEnv("TMPDIR", dir);
  Object.assign(failing, { code: undefined, at: "write", meanwhile: undefined });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});
const at = (name: string) => join(dir, name);
function save(content: string | Uint8Array | object, name = "m.kasasagi.json"): string {
  const text = typeof content === "string" || content instanceof Uint8Array;
  writeFileSync(at(name), text ? content : JSON.stringify(content));
  return at(name);
}
async function command(...args: string[]) {
  let [out, err] = ["", ""];
  const code = await run([...args, "--lang", "ja"], {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}
const JSON_FORMAT = ["--format", "json"];

/** 古い更新の時刻にしておき、書かれたら分かるようにする */
const OLD = new Date("2020-01-02T03:04:05Z");
/** 動かしても、中身、時刻、権限、フォルダの中のどれも変わらないこと */
async function expectUntouched<T>(path: string, work: () => Promise<T>): Promise<T> {
  utimesSync(path, OLD, OLD);
  const look = () => {
    const { ino, mode, mtimeMs } = statSync(path);
    return { ino, mode, mtimeMs, bytes: readFileSync(path).toString("hex"), names: readdirSync(dir) };
  };
  const before = look();
  const result = await work();
  expect(look()).toEqual(before);
  return result;
}

const shop = parseModel(readFileSync("examples/shop.kasasagi.json", "utf8"));
/** 整っていないが、読めるもの */
const untidy = (model: Model = shop) => JSON.stringify(model);

const files = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".kasasagi.json"))
    .map((f) => join(folder, f));
const accepted = (database: Model["database"], list: [string, Partial<Model>][]) =>
  list.map(([title, part]): [string, Model] => {
    const views = part.views ?? [];
    const formatVersion = formatVersionOf(database, views.length > 0);
    return [
      `${database}: ${title}`,
      parseModel(JSON.stringify({ ...emptyModel("x", database), ...part, formatVersion })),
    ];
  });
const numbered = (title: string, models: Model[]) =>
  models.map((m, i): [string, Model] => [`${title} ${i + 1}`, m]);
/** 例と、テストで使うモデルの全部。まとめて 1 件にすると、見本が増えるほど時間切れに近づくので、1 つずつ分ける */
const SAMPLES: [title: string, model: Model][] = [
  ...["examples", "test/frozen", "test/package"]
    .flatMap(files)
    .map((f): [string, Model] => [relative(".", f), parseModel(readFileSync(f, "utf8"))]),
  ...numbered("postgresql", [trickyModel(), cyclicModel(), builtinNamesModel(), postgresqlViews()]),
  ...numbered("mysql", [trickyMysql(), mysqlViews(forMysql)]),
  ...accepted("mysql", MYSQL),
  ...numbered("mariadb", [trickyMariadb(), mysqlViews(forMariadb)]),
  ...accepted("mariadb", MARIADB),
  ...numbered("sqlite", [trickySqlite(), sqliteViews()]),
  ...accepted("sqlite", SQLITE),
  ...numbered("bigquery", [trickyBigQuery(), bigqueryViews()]),
  ...accepted("bigquery", BIGQUERY),
  ...numbered(
    "作ったもの",
    [1, 2, 3].flatMap((s) => [generateModel(20, s), withViews(generateModel(12, s), 6, s)]),
  ),
];

const reversed = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).reverse()) as T;
/** 同じ内容の、違う書き方。並びに意味のないものを逆にし、既定値を書き足す */
function scrambled(m: Model): string {
  const tables = m.tables.map((t) =>
    reversed({
      ...t,
      columns: t.columns.map((c) => reversed({ ...c, notNull: c.notNull ?? false })),
      uniques: [...(t.uniques ?? [])].reverse(),
      indexes: (t.indexes ?? [])
        .map((i) => ({
          ...i,
          unique: i.unique ?? false,
          columns: i.columns.map((c) => ({ order: "asc", ...c })),
        }))
        .reverse(),
    }),
  );
  const relations = m.relations.map((r) => reversed({ onDelete: "noAction", onUpdate: "noAction", ...r }));
  return JSON.stringify(
    reversed({
      ...m,
      formatVersion: formatVersionOf(m.database, m.views.length > 0),
      domains: [...m.domains].reverse(),
      tables: tables.reverse(),
      views: m.views.map(reversed).reverse(),
      relations: relations.reverse(),
      layout: reversed(m.layout),
    }),
    null,
    "\t",
  );
}
/** 比べるための形。並びに意味のないものと、書いても書かなくても同じ既定値の違いをならす */
function contentOf(text: string | Uint8Array): unknown {
  const m = parseModel(Buffer.from(text).toString("utf8"));
  const plain = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(plain);
    if (typeof value !== "object" || value === null) return value;
    const kept = Object.entries(value)
      .filter(([k, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0 && k !== "columns"))
      .filter(([k, v]) => !((k === "notNull" || k === "unique") && v === false))
      .filter(
        ([k, v]) => !(k === "order" && v === "asc") && !(/^on(Delete|Update)$/.test(k) && v === "noAction"),
      )
      .map(([k, v]) => {
        const free = ["domains", "tables", "views", "relations", "uniques", "indexes"].includes(k);
        const items = plain(v);
        return [k, free ? [...(items as object[])].map((i) => JSON.stringify(i)).sort() : items];
      });
    return Object.fromEntries(
      kept.sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)) as [string, unknown][],
    );
  };
  const { formatVersion: _, ...rest } = m;
  return plain(rest);
}

/** 画面で開いて、そのまま保存したときのファイル */
async function savedOnScreen(path: string): Promise<string> {
  const { app, id } = await openApp(path, { token: "t", publicPort: 1 });
  const url = `http://127.0.0.1:1/api/models/${id}/model`;
  const headers = { host: "127.0.0.1:1", origin: "http://127.0.0.1:1", "x-kasasagi-token": "t" };
  const { model, revision } = await (await app.request(url, { headers })).json();
  const body = JSON.stringify({ baseRevision: revision, model });
  const saved = await app.request(url, { method: "PUT", headers, body });
  expect(saved.status).toBe(200);
  return readFileSync(path, "utf8");
}

describe("結果は、画面の保存と 1 バイトも違わない", () => {
  test("例とテスト用のモデルは、5 種類の DB とビューを含む", () => {
    const all = SAMPLES.map(([, model]) => model);
    for (const database of DATABASES)
      for (const views of [true, false])
        expect(
          all.some((m) => m.database === database && m.views.length > 0 === views),
          `${database} ${views}`,
        ).toBe(true);
    expect(all.length).toBeGreaterThan(140);
  });

  test.each(SAMPLES)("%s", async (_title, model) => {
    const messy = scrambled(model);
    for (const [title, given] of [
      ["並びと書き方が違う", messy],
      ["BOM", `\ufeff${messy}`],
      ["CRLF", messy.replaceAll("\n", "\r\n")],
      ["1 行", untidy(JSON.parse(messy))],
      ["整っているが BOM がある", `\ufeff${serializeModel(model)}`],
      ["終わりの改行がない", serializeModel(model).trimEnd()],
    ] as const) {
      const path = save(given);
      expect(await command("format", path), title).toEqual({
        ...{ code: 0, err: "" },
        out: "m.kasasagi.json: 整えました\n",
      });
      const text = readFileSync(path, "utf8");
      expect(text, title).toBe(await savedOnScreen(save(given, "screen.kasasagi.json")));
      expect(text, title).toBe(serializeModel(model));
      expect(contentOf(text), title).toEqual(contentOf(given));
      // 2 回目は、書かない
      const again = await expectUntouched(path, () => command("format", path));
      expect(again).toEqual({ code: 0, out: "m.kasasagi.json: 整っています\n", err: "" });
    }
  });

  test("余った場所と欠けた場所。余っていれば止まり、欠けていても足さない", async () => {
    const extra = { ...shop, layout: { ...shop.layout, gone: { x: 1, y: 2 } } };
    const path = save(extra);
    const found = await expectUntouched(path, () => command("format", path, ...JSON_FORMAT));
    expect(found.code).toBe(2);
    expect(JSON.parse(found.out)).toMatchObject({
      issues: [{ code: "unknownTable", pointer: "/layout/gone" }],
    });
    const { orders: _, ...layout } = shop.layout;
    const missing = save({ ...shop, layout });
    expect((await command("format", missing)).code).toBe(0);
    expect(parseModel(readFileSync(missing, "utf8")).layout).toEqual(layout);
  });

  test("値の中の改行、見えない文字、対になっていない文字も、そのまま残る", async () => {
    const comment = "a\r\n\u0000\u2028\u200b\ufffd\ud800b🐦";
    const model = { ...emptyModel("x", "postgresql"), tables: [{ name: "t", comment, columns: [] }] };
    const path = save(model);
    expect((await command("format", path)).code).toBe(0);
    expect(parseModel(readFileSync(path, "utf8")).tables[0]?.comment).toBe(comment);
  });
});

describe("--check は、書き換えない", () => {
  test("整っていなければ 1、整っていれば 0", async () => {
    const messy = save(untidy());
    expect(await expectUntouched(messy, () => command("format", messy, "--check"))).toEqual({
      ...{ code: 1, err: "" },
      out: "m.kasasagi.json: 整っていません。--check を付けずに動かすと整います\n",
    });
    const tidy = save(serializeModel(shop));
    expect(await expectUntouched(tidy, () => command("format", "--check", tidy))).toEqual({
      ...{ code: 0, out: "m.kasasagi.json: 整っています\n", err: "" },
    });
  });

  test("JSON", async () => {
    const report = async (path: string, ...more: string[]) => {
      const { code, out, err } = await command("format", path, ...more, ...JSON_FORMAT);
      expect(err).toBe("");
      return { code, ...JSON.parse(out) };
    };
    const more = { outputVersion: 1, file: "m.kasasagi.json" };
    const path = save(untidy());
    expect(await report(path, "--check")).toEqual({ code: 1, result: "wouldChange", ...more });
    expect(await report(path)).toEqual({ code: 0, result: "changed", ...more });
    expect(await report(path)).toEqual({ code: 0, result: "unchanged", ...more });
    expect(await report(path, "--check")).toEqual({ code: 0, result: "unchanged", ...more });
  });
});

test("文書の例は、本当に出るもの", async () => {
  const views = [{ name: "v", sql: ["select 1 as a"], columns: [] }];
  const path = save({ ...emptyModel("x", "postgresql"), views }, "myapp.kasasagi.json");
  const { out } = await command("format", path, ...JSON_FORMAT);
  for (const file of ["docs/commands.md", "docs/en/commands.md"]) {
    const examples = [...readFileSync(file, "utf8").matchAll(/^```json\n([\s\S]*?)^```$/gm)];
    expect(examples.map(([, code]) => JSON.parse(code as string))).toContainEqual(JSON.parse(out));
  }
});

describe("formatVersion", () => {
  const VIEW = [{ name: "v", sql: ["select 1 as a"], columns: [] }];
  const cases = DATABASES.flatMap((database) =>
    [false, true].flatMap((hasViews) =>
      Array.from({ length: FORMAT_VERSION }, (_, i) => ({ database, hasViews, version: i + 1 })),
    ),
  );
  const write = (database: Model["database"], hasViews: boolean, version: unknown) => ({
    ...emptyModel("x", database),
    ...(hasViews ? { views: VIEW } : {}),
    formatVersion: version,
  });

  test.each(cases)("$database、ビュー $hasViews、版 $version", async ({ database, hasViews, version }) => {
    const right = formatVersionOf(database, hasViews);
    const path = save(JSON.stringify(write(database, hasViews, version)));
    const fix = version === right ? {} : { formatVersion: { from: version, to: right } };
    const looked = await expectUntouched(path, () => command("format", path, "--check", ...JSON_FORMAT));
    expect(looked).toMatchObject({ code: 1, err: "" });
    expect(JSON.parse(looked.out)).toEqual({
      ...{ outputVersion: 1, result: "wouldChange", file: "m.kasasagi.json" },
      ...fix,
    });
    const found = await command("format", path);
    expect(found).toEqual({
      ...{ code: 0, err: "" },
      out: `m.kasasagi.json: 整えました\n${version === right ? "" : `  - formatVersion を ${version} から ${right} に直しました\n`}`,
    });
    // ほかは変わらない
    expect(readFileSync(path, "utf8")).toBe(
      serializeModel(parseModel(JSON.stringify(write(database, hasViews, right)))),
    );
  });

  test.each([
    ["新しい版", FORMAT_VERSION + 1, "newerFormatVersion"],
    ["0", 0, "invalidFormatVersion"],
    ["負の数", -1, "invalidFormatVersion"],
    ["小数", 1.5, "invalidFormatVersion"],
    ["文字", "1", "invalidFormatVersion"],
    ["null", null, "invalidFormatVersion"],
    ["ない", undefined, "invalidFormatVersion"],
  ])("%s は直さない", async (_, version, code) => {
    for (const database of DATABASES) {
      const path = save(write(database, false, version));
      for (const more of [[], ["--check"]]) {
        const found = await expectUntouched(path, () => command("format", path, ...more, ...JSON_FORMAT));
        expect(found.code).toBe(2);
        expect(JSON.parse(found.out)).toMatchObject({ result: "invalid", issues: [{ code }] });
      }
    }
  });

  test("DB の種類が分からなければ、直さない", async () => {
    for (const database of ["db9", undefined]) {
      const path = save({ ...write("mysql", false, 1), database });
      expect((await expectUntouched(path, () => command("format", path))).code).toBe(2);
    }
  });
});

const COLUMN = '{ "name": "id", "type": "integer" }';
const withTables = (tables: string, more = "") =>
  `{ "format": "kasasagi", "formatVersion": 1, "name": "m", "database": "postgresql", "schema": "public",\n"tables": ${tables}${more} }`;

describe("読むと消える内容があれば、書き換えずに 2 で終わる", () => {
  const issueOf = async (content: string | Uint8Array) => {
    const path = save(content);
    let issues: InvalidFile["issues"] = [];
    for (const more of [[], ["--check"]]) {
      const found = await expectUntouched(path, () => command("format", path, ...more, ...JSON_FORMAT));
      expect(found.code).toBe(2);
      const { issues: got, ...rest } = JSON.parse(found.out) as InvalidFile;
      expect(rest).toEqual({ outputVersion: 1, result: "invalid", file: "m.kasasagi.json" });
      for (const { message } of got) expect(found.err).toContain(message);
      issues = got;
    }
    return issues.map(({ severity, message: _, ...i }) => {
      expect(severity).toBe("error");
      return i;
    });
  };
  const code = "duplicateProperty";

  test.each<[title: string, text: string, ...issues: object[]]>([
    [
      "カラムの type",
      withTables(`[{ "name": "t", "columns": [\n  { "name": "id", "type": "integer", "type": "text" }] }]`),
      { code, at: { table: "t", column: "id" }, pointer: "/tables/0/columns/0/type", line: 3, column: 38 },
    ],
    [
      "同じ値でも断る",
      withTables(`[{ "name": "t", "columns": [\n{ "name": "id", "type": "text", "type": "text" }] }]`),
      { code, at: { table: "t", column: "id" }, pointer: "/tables/0/columns/0/type", line: 3, column: 33 },
    ],
    [
      "書き方が違う同じ名前",
      withTables(`[{ "name": "t", "columns": [\n{ "name": "id", "type": "text", "\\u0074ype": "x" }] }]`),
      { code, at: { table: "t", column: "id" }, pointer: "/tables/0/columns/0/type", line: 3, column: 33 },
    ],
    [
      "一番上",
      withTables("[]", `,\n"tables": [{ "name": "u", "columns": [${COLUMN}] }]`),
      { code, pointer: "/tables", line: 3, column: 1 },
    ],
    [
      "3 回",
      withTables("[]", ',\n"tables": [],\n  "tables": []'),
      { code, pointer: "/tables", line: 3, column: 1 },
      { code, pointer: "/tables", line: 4, column: 3 },
    ],
    [
      "layout の、同じテーブル。名前に / と ~",
      withTables(
        `[{ "name": "a/~b", "columns": [${COLUMN}] }]`,
        ',\n"layout": { "a/~b": { "x": 1, "y": 1 },\n"a/~b": { "x": 9, "y": 9 } }',
      ),
      { code, at: { table: "a/~b" }, pointer: "/layout/a~1~0b", line: 4, column: 1 },
    ],
    [
      "外側も重複していれば、内側は行と桁だけ",
      withTables(`[{ "name": "t",\n"name": "s", "columns": [] }]`, ',\n"tables": []'),
      { code, line: 3, column: 1 },
      { code, pointer: "/tables", line: 4, column: 1 },
    ],
    ["format", withTables("[]", ',\n"format": "kasasagi"'), { code, pointer: "/format", line: 3, column: 1 }],
    [
      "中身にほかの誤りがあっても、先に知らせる",
      withTables("[]", ',\n"zzz": 1, "zzz": 2'),
      { code, pointer: "/zzz", line: 3, column: 11 },
    ],
  ])("重複: %s", async (_title, text, ...issues) => {
    expect(await issueOf(text)).toEqual(issues);
  });

  test("重複の文は、場所と直し方が分かる。値は出さない", async () => {
    const path = save(
      withTables(`[{ "name": "t", "columns": [\n{ "name": "id", "type": "himitsu", "type": "text" }] }]`),
    );
    expect(await command("format", path)).toEqual({
      ...{ code: 2, out: "" },
      err: "同じ項目が 2 回以上書かれているところがあります。どちらを使うか決められないので、読めません\n  tables[0](t).columns[0](id).type: 3 行目の 36 文字目に、同じ項目がもう一度書かれています。どちらかを消してください\n",
    });
  });

  test("別の { } の同じ名前と、値の中の文字は、重複ではない", async () => {
    const comment = '{\\"name\\": 1, \\"name\\": 2} \\\\';
    const path = save(
      withTables(
        `[{ "name": "t", "comment": "${comment}", "columns": [${COLUMN}] }, { "name": "u", "columns": [${COLUMN}] }]`,
      ),
    );
    expect((await command("format", path)).code).toBe(0);
  });

  const bytes = (before: string, ...middle: number[]) =>
    Buffer.concat([Buffer.from(before), Buffer.from(middle), Buffer.from('" }] }] }')]);
  const start = withTables(
    '[{ "name": "t", "columns": [\n{ "name": "id", "type": "integer", "comment": "',
  ).slice(0, -2);
  test.each<[title: string, content: Uint8Array, line: number, column: number]>([
    ["Shift_JIS", bytes(start, 0x8e, 0xf3, 0x92, 0x8d), 3, 48],
    ["前に、正しい日本語と絵文字と U+FFFD がある", bytes(`${start}あ🐦\ufffd`, 0x8e, 0xf3), 3, 51],
    ["途中で切れた文字", bytes(start, 0xe3, 0x81), 3, 48],
    ["UTF-8 で書いてはいけない文字(CESU-8)", bytes(start, 0xed, 0xa0, 0x80), 3, 48],
    ["BOM は数えない", bytes(`\ufeff${start}`, 0xff), 3, 48],
    ["UTF-16", Buffer.from(`\ufeff${serializeModel(shop)}`, "utf16le"), 1, 1],
  ])("UTF-8 でない: %s", async (_title, content, line, column) => {
    expect(await issueOf(content)).toEqual([{ code: "notUtf8", line, column }]);
  });

  test.each(LANGUAGES)("モデルではないファイルでは、名前も値も出さない: %s", async (language) => {
    for (const [content, code] of [
      ['{ "himitsu": 1, "himitsu": 2 }', "notModel"],
      ['{ "format": "kasasagi", "himitsu": 1, "himitsu": 2, "format": "himitsu" }', "notModel"],
      ['{ "himitsu": "himitsu", x', "notJson"],
      [Buffer.from([...Buffer.from('{ "himitsu": "'), 0x8e, 0xf3]), "notUtf8"],
    ] as const) {
      const path = save(content);
      const found = await expectUntouched(path, () =>
        command("format", path, ...JSON_FORMAT, `--lang=${language}`),
      );
      expect(found.code).toBe(2);
      expect(JSON.parse(found.out)).toMatchObject({ issues: [{ code }] });
      expect(found.out + found.err).not.toContain("himitsu");
    }
  });

  test("check と同じ結果になる", async () => {
    for (const content of [withTables("[]", ', "tables": []'), bytes(start, 0x8e, 0xf3)]) {
      const path = save(content);
      for (const more of [[], JSON_FORMAT])
        expect(await command("format", path, ...more)).toEqual(await command("check", path, ...more));
    }
  });
});

describe("書き換えないもの", () => {
  test("読めないモデルは、check と同じ JSON で知らせる", async () => {
    const layout = { gone: { x: 0, y: 0 } };
    for (const content of [
      "",
      "{",
      "[]",
      "{}",
      { ...shop, tables: 1 },
      { ...shop, layout },
      { ...shop, zzz: 1 },
    ]) {
      const path = save(content);
      const found = await expectUntouched(path, () => command("format", path, ...JSON_FORMAT));
      expect(found.code).toBe(2);
      expect(found).toEqual(await command("check", path, ...JSON_FORMAT));
    }
  });

  test("名前が .kasasagi.json でないものと、名前は合うが、先の名前が違うリンク", async () => {
    const path = save(untidy(), "m.json");
    expect(await expectUntouched(path, () => command("format", path))).toMatchObject({
      ...{ code: 2, out: "" },
      err: "モデルのファイルの名前は .kasasagi.json で終わるようにしてください\n",
    });
    symlinkSync("m.json", at("link.kasasagi.json"));
    for (const more of [[], ["--check"]]) {
      const found = await expectUntouched(path, () => command("format", at("link.kasasagi.json"), ...more));
      expect(found).toMatchObject({
        code: 2,
        out: "",
        err: "リンクの先のファイルの名前も .kasasagi.json で終わるようにしてください\n",
      });
    }
  });

  test("ないファイル、フォルダ、先のないリンク、循環しているリンク。何も作らない", async () => {
    mkdirSync(at("folder.kasasagi.json"));
    symlinkSync("gone.kasasagi.json", at("broken.kasasagi.json"));
    symlinkSync("loop.kasasagi.json", at("loop.kasasagi.json"));
    const names = readdirSync(dir);
    for (const name of ["none", "folder", "broken", "loop"]) {
      const found = await command("format", at(`${name}.kasasagi.json`), ...JSON_FORMAT);
      expect(found, name).toMatchObject({ code: 2, out: "" });
      expect(found.err, name).not.toBe("");
    }
    expect(readdirSync(dir)).toEqual(names);
  });

  test("2 つ以上のファイルと、知らない指定は、check と同じに断る", async () => {
    const [a, b] = [save(untidy(), "a.kasasagi.json"), save(untidy(), "b.kasasagi.json")];
    for (const args of [[a, b], [], [a, "--strict2"], [a, "--format", "yaml"]]) {
      const found = await expectUntouched(a, () => command("format", ...args));
      expect(found).toEqual(await command("check", ...args));
      expect(found).toMatchObject({ code: 2, out: "" });
    }
    expect((await expectUntouched(a, () => command("format", a, "--strict"))).code).toBe(2);
    expect(readFileSync(b, "utf8")).toBe(untidy());
  });
});

describe("書き込み", () => {
  test("リンクは、リンクのまま。先のファイルを書き換える", async () => {
    mkdirSync(at("real"));
    const real = save(untidy(), "real/a.kasasagi.json");
    symlinkSync("real/a.kasasagi.json", at("one.kasasagi.json"));
    symlinkSync("one.kasasagi.json", at("two.kasasagi.json"));
    expect((await command("format", at("two.kasasagi.json"))).out).toBe("two.kasasagi.json: 整えました\n");
    expect(readFileSync(real, "utf8")).toBe(serializeModel(shop));
    for (const name of ["one", "two"])
      expect(lstatSync(at(`${name}.kasasagi.json`)).isSymbolicLink()).toBe(true);
    expect(readdirSync(at("real"))).toEqual(["a.kasasagi.json"]);
  });

  test.each([0o664, 0o600, 0o640, 0o444])("権限 %o は変わらない", async (mode) => {
    const path = save(untidy());
    chmodSync(path, mode);
    expect((await command("format", path)).code).toBe(0);
    expect(statSync(path).mode & 0o777).toBe(mode);
  });

  test("ハードリンクのもう一方は、元のまま残る", async () => {
    const path = save(untidy());
    linkSync(path, at("other.kasasagi.json"));
    expect((await command("format", path)).code).toBe(0);
    expect(readFileSync(at("other.kasasagi.json"), "utf8")).toBe(untidy());
  });

  test.each([
    ["ENOSPC", "write", "ディスクの空きが足りません(ENOSPC)"],
    ["EDQUOT", "write", "使えるディスクの量を超えています(EDQUOT)"],
    ["EIO", "write", "思わぬ失敗で終わりました(EIO)"],
    ["EACCES", "open", "ファイルかフォルダを使う権限がありません(EACCES)"],
    ["EROFS", "open", "読み取り専用のディスクなので、書き込めません(EROFS)"],
    ["EPERM", "rename", "ファイルかフォルダを使う権限がありません(EPERM)"],
  ] as const)(
    "途中で失敗しても、元のファイルが残り、一時ファイルは残らない: %s %s",
    async (code, where, reason) => {
      const path = save(untidy());
      Object.assign(failing, { code, at: where });
      const found = await expectUntouched(path, () => command("format", path, ...JSON_FORMAT));
      expect(found).toEqual({
        code: 2,
        out: "",
        err: `m.kasasagi.json は書き換えていません: ${reason}\n`,
      });
    },
  );

  test.skipIf(process.getuid?.() === 0)("書けないフォルダ", async () => {
    mkdirSync(at("locked"));
    const path = save(untidy(), "locked/m.kasasagi.json");
    chmodSync(at("locked"), 0o555);
    try {
      const found = await expectUntouched(path, () => command("format", path));
      expect(found).toMatchObject({ code: 2, out: "" });
      expect(found.err).toContain("権限がありません(EACCES)");
      expect((await command("format", path, "--check")).code).toBe(1);
      expect(readdirSync(at("locked"))).toEqual(["m.kasasagi.json"]);
    } finally {
      chmodSync(at("locked"), 0o755);
    }
  });

  test("読んだあとに変わっていたら、書かずに止まる", async () => {
    for (const theirs of [serializeModel({ ...shop, name: "ほかの人" }), "", undefined]) {
      const path = save(untidy());
      failing.meanwhile = () => (theirs === undefined ? unlinkSync(path) : writeFileSync(path, theirs));
      const found = await command("format", path, ...JSON_FORMAT);
      expect(found).toEqual({
        ...{ code: 2, out: "" },
        err: "m.kasasagi.json は書き換えていません: ファイルが、開いたあとに変更されています\n",
      });
      expect(existsSync(path) ? readFileSync(path, "utf8") : undefined).toBe(theirs);
      expect(readdirSync(dir)).toEqual(theirs === undefined ? [] : ["m.kasasagi.json"]);
    }
  });
});
