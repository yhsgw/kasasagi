// 読むと黙って消える内容(同じ項目の重複、UTF-8 ではない文字)があるファイルを、画面とすべてのコマンドが断ること。
// 断ったファイルを変えないことと、正しいファイルを断らないこと。場所の細かい例は format.test.ts にある。
import { readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { COMMAND_NAMES, run } from "../../src/cli/command.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { InvalidFile } from "../../src/core/issue-report.ts";
import { type Database, emptyModel } from "../../src/core/model.ts";
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { receivedText } from "../../src/i18n/received.ts";
import { say } from "../texts.ts";
import { openApp } from "./opened.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "strict-"));
  vi.stubEnv("TMPDIR", dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});
function save(content: string | Uint8Array, name = "m.kasasagi.json"): string {
  writeFileSync(join(dir, name), content);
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
const OLD = new Date("2020-01-02T03:04:05Z");
/** 動かしても、中身、時刻、フォルダの中のどれも変わらないこと */
async function expectUntouched<T>(path: string, work: () => Promise<T>): Promise<T> {
  utimesSync(path, OLD, OLD);
  const look = () => ({
    names: readdirSync(dir),
    mtime: statSync(path).mtimeMs,
    ino: statSync(path).ino,
    bytes: readFileSync(path).toString("hex"),
  });
  const before = look();
  const result = await work();
  expect(look()).toEqual(before);
  return result;
}

const example = readFileSync("examples/shop.kasasagi.json", "utf8");
const [before, after] = example.split("注文日時").map((part) => Buffer.from(part)) as [Buffer, Buffer];
/** 重複した項目の前の値は、消えるはずだったもの。文にも出さない */
const REPEATED = example.replace(
  '"name": "orders"',
  '"name": "orders", "comment": "himitsu", "comment": "x"',
);
/** 論理名の 1 つが Shift_JIS のまま */
const SHIFT_JIS = Buffer.concat([before, Buffer.from([0x8e, 0xf3, 0x92, 0x8d]), after]);
const placeOf = (text: string, found: string) => {
  const lines = text.slice(0, text.indexOf(found)).split("\n");
  return { line: lines.length, column: [...(lines.at(-1) ?? "")].length + 1 };
};
const BROKEN: [code: string, content: string | Buffer, issue: object][] = [
  [
    "duplicateProperty",
    REPEATED,
    {
      ...{ at: { table: "orders" }, pointer: "/tables/1/comment" },
      ...placeOf(REPEATED, '"comment": "x"'),
    },
  ],
  ["notUtf8", SHIFT_JIS, placeOf(example, "注文日時")],
];

/** モデルを読むコマンドの、読み方のすべて。path は断られるファイル、good は読めるもの */
const READERS: Record<string, (path: string, good: string) => string[][]> = {
  check: (path) => [[path], [path, "--strict"]],
  ddl: (path) => [[path], [path, "--output", join(dir, "out.sql")]],
  compare: (path, good) => [
    [path, "--with", good],
    [path, "--db"],
    [good, "--with", path],
    [good, "--with", path, "--accept", "tables.orders"],
  ],
  alter: (path) => [[path], [path, "--db", "--output", join(dir, "out.sql")]],
  format: (path) => [[path], [path, "--check"]],
  show: (path) => [[path], [path, "--table", "orders"], [path, "--table", "gone"]],
};
test("コマンドを足したら、ここにも足す。モデルを読まないのは import と guide だけ", () => {
  expect([...Object.keys(READERS), "import", "guide"].sort()).toEqual([...COMMAND_NAMES].sort());
});

describe.each(BROKEN)("コマンド: %s", (code, content, issue) => {
  test.each(Object.entries(READERS))("%s は断り、何も変えない", async (name, uses) => {
    const good = save(example, "good.kasasagi.json");
    const path = save(content);
    for (const language of LANGUAGES)
      for (const args of uses(path, good)) {
        const title = [name, ...args].join(" ");
        const plain = await expectUntouched(path, () => command(name, ...args, "--lang", language));
        expect(plain, title).toMatchObject({ code: 2, out: "" });
        const { line, column } = issue as { line: number; column: number };
        expect(plain.err).toMatch(
          language === "ja" ? `${line} 行目の ${column} 文字目` : `line ${line}, column ${column}`,
        );
        // 読むだけのコマンドでも合う文で、消えるはずだった値は出さない。整っていないとも言わない
        expect(plain.err).not.toMatch(/himitsu|整え|整って|書き換え|format/i);
        if (name === "ddl") continue;
        const json = await expectUntouched(path, () =>
          command(name, ...args, "--format", "json", "--lang", language),
        );
        expect(json, title).toMatchObject({ code: 2, err: plain.err });
        expect(JSON.parse(json.out), title).toEqual({
          ...{ outputVersion: 1, result: "invalid", file: "m.kasasagi.json" },
          issues: [{ severity: "error", code, ...issue, message: expect.any(String) }],
        });
        expect(json.out).not.toContain("himitsu");
      }
  });

  test("compare --with の相手は、名前が違っても、モデルなら同じに断る", async () => {
    const good = save(example, "good.kasasagi.json");
    const path = save(content, "other.txt");
    const found = await expectUntouched(path, () =>
      command("compare", good, "--with", path, "--format", "json", "--lang", "ja"),
    );
    expect(found.code).toBe(2);
    expect(JSON.parse(found.out) as InvalidFile).toMatchObject({ file: "other.txt", issues: [{ code }] });
  });
});

test("文は、場所と直し方が分かる", async () => {
  const all: string[] = [];
  for (const language of LANGUAGES)
    for (const [, content] of BROKEN)
      all.push((await command("check", save(content), "--lang", language)).err);
  expect(all).toMatchInlineSnapshot(`
    [
      "同じ項目が 2 回以上書かれているところがあります。どちらを使うか決められないので、読めません
      tables[1](orders).comment: 24 行目の 47 文字目に、同じ項目がもう一度書かれています。どちらかを消してください
    ",
      "UTF-8 ではない文字があるので、読めません(30 行目の 49 文字目)。元の文字コードで開いてから、UTF-8 で保存し直してください
    ",
      "Can't be read because the same property is written more than once, and there is no way to tell which one to use
      tables[1](orders).comment: The property is written again at line 24, column 47. Delete one of them
    ",
      "Can't be read because it contains text that isn't valid UTF-8 (line 30, column 49). Open the file in its original encoding, and then save it as UTF-8
    ",
    ]
  `);
});

describe("モデルではないファイルの読み方は変わらない", () => {
  const empty = (database: Database) => save(serializeModel(emptyModel("x", database)));
  test.each(["o.sql", "o.kasasagi.json"])("UTF-8 ではない SQL とも比べられる: %s", async (name) => {
    const sql = Buffer.concat([
      Buffer.from("-- "),
      Buffer.from([0x8e, 0xf3]),
      Buffer.from("\nCREATE TABLE t (a INT);"),
    ]);
    const found = await command("compare", empty("sqlite"), "--with", save(sql, name), "--lang", "ja");
    expect(found).toMatchObject({ code: 1, err: "" });
  });
  test("別の JSON の中身を、理由の文に出さない", async () => {
    const text = JSON.stringify({ a: 'x\u0001";create table himitsu (himitsu himitsu himitsu, (' });
    const bad = Buffer.from(text.replace("\\u0001", "\u0001")).map((b) => (b === 1 ? 0xff : b));
    for (const [name, reason] of [
      ["o.json", "kasasagi のファイルではありません"],
      ["o.kasasagi.json", "UTF-8 ではない文字がある"],
    ] as const) {
      const found = await command("compare", empty("sqlite"), "--with", save(bad, name), "--lang", "ja");
      expect(found).toMatchObject({ code: 2, out: "" });
      expect(found.err).toContain(reason);
      expect(found.err).not.toContain("himitsu");
    }
  });
});

describe("正しいファイルは、今までどおり読める", () => {
  const named = (name: string) => example.replace('"注文日時"', () => name);
  test.each<[string, string, string]>([
    ["先頭の BOM", `\ufeff${example}`, "注文日時"],
    ["もとから書かれている U+FFFD", named('"\ufffd注\ufffd"'), "\ufffd注\ufffd"],
    ["エスケープで書いた U+FFFD", named('"\\ufffd"'), "\ufffd"],
    ["エスケープで書いた、組にならない文字", named('"\\ud800"'), "\ud800"],
    ["エスケープで書いた名前と文字", named('"\\u6ce8"').replace('"tables"', '"\\u0074ables"'), "注"],
    ["値の中の、重複に見える文字", named('"{\\"a\\": 1, \\"a\\": 2}"'), '{"a": 1, "a": 2}'],
    ["U+10FFFF と絵文字", named('"\u{10ffff}🐦"'), "\u{10ffff}🐦"],
    ["CRLF", example.replaceAll("\n", "\r\n"), "注文日時"],
  ])("%s", async (_title, text, name) => {
    const path = save(text);
    for (const [command_, uses] of Object.entries(READERS)) {
      if (command_ === "alter" || command_ === "ddl") continue;
      const [args = []] = uses(path, path);
      if (command_ === "format") args.push("--check");
      const found = await expectUntouched(path, () => command(command_, ...args, "--lang", "ja"));
      expect(found.err, command_).toBe("");
      expect(found.code, command_).toBeLessThan(2);
    }
    expect((await command("ddl", path, "--output", join(dir, "out.sql"))).code).toBe(0);
    const { status, body } = await (await screen(path)).get();
    expect(status).toBe(200);
    expect(JSON.stringify(body.model)).toContain(JSON.stringify(name));
  });
  test("例は、どれも同じ名前(name、columns など)を別のところに持ち、読める", async () => {
    for (const name of readdirSync("examples").filter((f) => f.endsWith(".kasasagi.json"))) {
      const path = save(readFileSync(`examples/${name}`));
      expect((await command("check", path)).code, name).not.toBe(2);
      expect((await (await screen(path)).get()).status, name).toBe(200);
    }
  });
});

const HOST = "127.0.0.1:1";
/** 画面と同じ問い合わせ */
async function screen(path: string) {
  const { app, id } = await openApp(path, { token: "t", publicPort: 1 });
  const headers = { host: HOST, origin: `http://${HOST}`, "x-kasasagi-token": "t" };
  const send = async (url: string, method = "GET", body?: BodyInit) => {
    const sent = { method, headers, ...(body === undefined ? {} : { body }) };
    const res = await app.request(`http://${HOST}/api/${url}`, sent);
    return { status: res.status, body: await res.json() };
  };
  return {
    get: () => send(`models/${id}/model`),
    revision: async () => (await send(`models/${id}/revision`)).body.revision as string,
    put: (baseRevision: string | null) =>
      send(
        `models/${id}/model`,
        "PUT",
        JSON.stringify({ baseRevision, model: { ...parseModel(example), name: "mine" } }),
      ),
    compare: (content: string | Uint8Array) => {
      const form = new FormData();
      form.set("database", "postgresql");
      form.set("name", "x");
      form.append("file", new File([new Uint8Array(Buffer.from(content))], "other.txt"));
      return send("compare/files", "POST", form);
    },
  };
}

describe.each(BROKEN)("画面: %s", (code, content) => {
  const reason = code === "notUtf8" ? /UTF-8 ではない文字がある/ : /同じ項目が 2 回以上/;
  const expectRefused = ({ status, body }: { status: number; body: Record<string, unknown> }) => {
    expect(status).toBe(422);
    expect(say(receivedText(body.error))).toMatch(reason);
    expect(body.issues).toHaveLength(code === "notUtf8" ? 0 : 1);
    // 版も中身も渡さない。版があると、読めないまま上書きできる
    expect(Object.keys(body).sort()).toEqual(["error", "issues"]);
    expect(JSON.stringify(body)).not.toContain("himitsu");
  };

  test("開けず、直せば開ける", async () => {
    const path = save(content);
    const { get } = await screen(path);
    expectRefused(await expectUntouched(path, get));
    save(example);
    expect((await get()).status).toBe(200);
  });

  test("開いている間に変わったら、読み直しも保存も断る", async () => {
    const path = save(example);
    const { get, put } = await screen(path);
    const { revision } = (await get()).body;
    save(content);
    expect((await expectUntouched(path, () => put(revision))).status).toBe(409);
    expectRefused(await expectUntouched(path, get));
    expect((await expectUntouched(path, () => put(null))).status).toBe(409);
  });

  test("読めないファイルの版を持っていても、上書きできない", async () => {
    const path = save(content);
    const { put, revision, get } = await screen(path);
    const base = await revision();
    expectRefused(await expectUntouched(path, () => put(base)));
    save(example);
    const saved = await put((await get()).body.revision);
    expect(saved.status).toBe(200);
    // 続けて保存でき、そのあとに読めないファイルに変われば、また断る
    expect((await put(saved.body.revision)).status).toBe(200);
    save(content);
    expectRefused(await expectUntouched(path, () => put(base)));
  });

  test("比べる相手にもできない", async () => {
    const { compare } = await screen(save(example));
    expect((await compare(example)).status).toBe(200);
    expectRefused(await compare(content));
  });
});
