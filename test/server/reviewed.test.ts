// 画面から、確認済みの記録を読み書きする入り口。
import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { receivedText } from "../../src/i18n/received.ts";
import type { createApp } from "../../src/server/app.ts";
import { withoutConnection } from "../../src/server/import/connection.ts";
import type { Imported } from "../../src/server/import/index.ts";
import { written } from "../notes.ts";
import { say } from "../texts.ts";
import { openApp } from "./opened.ts";

const example = await readFile(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8");
const [TOKEN, HOST] = ["test-token", "127.0.0.1:5178"];
const [A, B] = [`sha256:${"a".repeat(64)}`, `sha256:${"b".repeat(64)}`];

let dir: string;
let path: string;
let app: ReturnType<typeof createApp>;
const at = (name: string) => join(dir, name);
let id: string;
const open = async (model: string) => {
  ({ app, id } = await openApp(model, { token: TOKEN, publicPort: 5178 }));
};
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kasasagi-reviewed-"));
  await writeFile(at("shop.kasasagi.json"), example);
  path = at("shop.kasasagi-reviewed.json");
  await open(at("shop.kasasagi.json"));
});
afterEach(() => rm(dir, { recursive: true }));

const call = (
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
  url = `/api/models/${id}/reviewed`,
) =>
  app.request(`http://${HOST}${url}`, {
    method,
    headers: { host: HOST, "x-kasasagi-token": TOKEN, origin: `http://${HOST}`, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const load = async () => (await call("GET")).json() as Promise<{ revision: string | null }>;
const put = async (id: string, fingerprint: string | null, baseRevision?: string | null) =>
  call("PUT", {
    id,
    fingerprint,
    baseRevision: baseRevision === undefined ? (await load()).revision : baseRevision,
  });

test("ないときは空で返し、ファイルを作らない。1 件ずつ足し、外せる", async () => {
  expect(await load()).toEqual({ fileName: "shop.kasasagi-reviewed.json", revision: null, reviewed: [] });
  expect((await put("table:x", null)).status).toBe(200);
  expect(await readdir(dir)).toEqual(["shop.kasasagi.json"]);

  expect((await put("view:v:sql", A)).status).toBe(200);
  expect(await (await put("table:x", B)).json()).toMatchObject({
    reviewed: [
      { id: "view:v:sql", fingerprint: A, memo: "" },
      { id: "table:x", fingerprint: B, memo: "" },
    ],
  });
  expect(await readFile(path, "utf8")).toBe(
    `${JSON.stringify(
      {
        formatVersion: 1,
        reviewed: [
          { id: "table:x", fingerprint: B, memo: "" },
          { id: "view:v:sql", fingerprint: A, memo: "" },
        ],
      },
      null,
      2,
    )}\n`,
  );
  expect(await readFile(at("shop.kasasagi.json"), "utf8")).toBe(example);

  // 手で書いたメモは、確認し直しても残る
  await writeFile(path, (await readFile(path, "utf8")).replace('"memo": ""', '"memo": "移行の表"'));
  await put("table:x", A);
  expect(await readFile(path, "utf8")).toContain("移行の表");
  await put("table:x", null);
  expect(JSON.parse(await readFile(path, "utf8")).reviewed.map((r: { id: string }) => r.id)).toEqual([
    "view:v:sql",
  ]);
});

test("ほかで変わっていたら、書かずに知らせる。同時に送っても、片方だけが通る", async () => {
  await put("a", A);
  const { revision } = await load();
  await put("b", A);
  const late = await put("c", A, revision);
  expect(late.status).toBe(409);
  expect(await readFile(path, "utf8")).not.toContain('"c"');
  const now = (await load()).revision;
  const both = await Promise.all([put("d", A, now), put("e", A, now)]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
});

test("壊れた記録は、ないものとして扱わず、上書きもしない", async () => {
  await writeFile(path, "{}");
  const found = await call("GET");
  expect(found.status).toBe(422);
  expect(await found.text()).toContain("shop.kasasagi-reviewed.json");
  expect((await put("a", A, null)).status).toBe(422);
  expect(await readFile(path, "utf8")).toBe("{}");
});

test("一時ファイルを残さず、権限とシンボリックリンクを保つ", async () => {
  await put("a", A);
  await rm(at("real.json"), { force: true });
  await writeFile(at("real.json"), await readFile(path, "utf8"));
  await chmod(at("real.json"), 0o600);
  await rm(path);
  await symlink(at("real.json"), path);
  expect((await put("b", B)).status).toBe(200);
  expect(await readFile(at("real.json"), "utf8")).toContain('"b"');
  expect((await stat(at("real.json"))).mode & 0o777).toBe(0o600);
  expect((await readdir(dir)).sort()).toEqual([
    "real.json",
    "shop.kasasagi-reviewed.json",
    "shop.kasasagi.json",
  ]);
  // 記録でないものを指すリンクでは、その先を書き換えない
  await writeFile(at("real.json"), "大事な内容");
  expect((await put("c", A, null)).status).toBe(422);
  expect(await readFile(at("real.json"), "utf8")).toBe("大事な内容");
});

test("書く場所は、開いているモデルの隣だけ。要求からは選べない", async () => {
  for (const more of [
    { path: at("x.json") },
    { file: "../x.json" },
    { fileName: "x.json" },
    { reviewed: [] },
    { memo: "x" },
  ]) {
    const res = await call("PUT", { id: "a", fingerprint: A, baseRevision: null, ...more });
    expect(res.status).toBe(400);
  }
  for (const id of ["../../x", "/etc/x", "x.json"]) expect((await put(id, A)).status).toBe(200);
  expect((await readdir(dir)).sort()).toEqual(["shop.kasasagi-reviewed.json", "shop.kasasagi.json"]);

  await open(at("別 の図.kasasagi.json"));
  await put("a", A);
  expect(await readdir(dir)).toContain("別 の図.kasasagi-reviewed.json");
  // 名前の決まりが違っても、モデルのファイルそのものには書かない
  await open(at("odd"));
  await put("a", A);
  expect(await readdir(dir)).toContain("odd-reviewed.json");
});

test("形の違うものと、まとめて足すものは断る", async () => {
  for (const body of [
    {},
    { id: "", fingerprint: A, baseRevision: null },
    { id: "a", fingerprint: "sha256:x", baseRevision: null },
    { id: "a", baseRevision: null },
    { id: "a", fingerprint: A },
    { id: ["a", "b"], fingerprint: A, baseRevision: null },
    [{ id: "a", fingerprint: A, baseRevision: null }],
  ]) {
    expect((await call("PUT", body)).status).toBe(400);
  }
  expect(await readdir(dir)).toEqual(["shop.kasasagi.json"]);
});

describe("他からの利用を防ぐ", () => {
  test.each([
    ["トークンなし", { "x-kasasagi-token": "" }],
    ["別サイトの Origin", { origin: "http://evil.example" }],
    ["Origin が null", { origin: "null" }],
    ["別の Host", { host: "evil.example:5178" }],
  ])("%s は 403", async (_title, headers) => {
    for (const [method, url] of [
      ["GET", `/api/models/${id}/reviewed`],
      ["PUT", `/api/models/${id}/reviewed`],
      ["POST", "/api/compare/files"],
    ] as const) {
      const body = method === "GET" ? undefined : { id: "a", fingerprint: A, baseRevision: null };
      expect((await call(method, body, headers as unknown as Record<string, string>, url)).status).toBe(403);
    }
    expect(await readdir(dir)).toEqual(["shop.kasasagi.json"]);
  });

  test("書き込みは Origin がなければ 403", async () => {
    const res = await app.request(`http://${HOST}/api/models/${id}/reviewed`, {
      method: "PUT",
      headers: { host: HOST, "x-kasasagi-token": TOKEN },
      body: "{}",
    });
    expect(res.status).toBe(403);
  });
});

test("つながらない理由から、入力した接続先、利用者の名前、パスワードを除く", () => {
  const input = { host: "db.example", user: "dare", password: "himitsu+1" };
  const text = 'no entry for host "10.0.0.5", user "dare", at db.example with himitsu+1 (2001:db8::1)';
  expect(withoutConnection(text, input)).toBe('no entry for host "***", user "***", at *** with *** (***)');
  expect(withoutConnection("darekaの表 version 11.8.2", input)).toBe("darekaの表 version 11.8.2");
});

describe("比べる相手のファイル", () => {
  const send = (database: string, ...files: [string, string][]) => {
    const form = new FormData();
    form.set("database", database);
    form.set("name", "x");
    for (const [name, text] of files) form.append("file", new File([text], name));
    return app.request(`http://${HOST}/api/compare/files`, {
      method: "POST",
      headers: { host: HOST, origin: `http://${HOST}`, "x-kasasagi-token": TOKEN },
      body: form,
    });
  };
  test("モデルか、書き出した定義かは、中身で見分ける", async () => {
    const model = await send("postgresql", ["何か.txt", `\uFEFF${example}`]);
    expect(await model.json()).toMatchObject({
      model: { name: "shop" },
      skipped: [],
      theirs: { kind: "model", database: "postgresql", file: "何か.txt" },
    });
    const sql = await send("sqlite", ["x.kasasagi.json", "CREATE TABLE t (id INTEGER CHECK (id > 0));"]);
    const body = (await sql.json()) as Imported;
    expect({ ...body, skipped: written(body.skipped) }).toMatchObject({
      model: { tables: [{ name: "t" }] },
      skipped: [{ kind: "CHECK 制約" }],
      theirs: { kind: "file", database: "sqlite" },
    });
  });
  test.each<[string, string, [string, string][], number, RegExp]>([
    ["違う DB のモデル", "mysql", [["a.kasasagi.json", example]], 502, /種類が違うモデル/],
    ["PostgreSQL の、モデルでないもの", "postgresql", [["a.sql", "x"]], 502, /\.kasasagi\.json だけ/],
    [
      "モデルを 2 つ",
      "postgresql",
      [
        ["a", example],
        ["b", example],
      ],
      502,
      /1 つだけ/,
    ],
    ["壊れたモデル", "postgresql", [["a", example.replace('"bigint"', "1")]], 422, /誤りがあります/],
    ["ファイルなし", "postgresql", [], 400, /正しくありません/],
  ])("%s は断る", async (_title, database, files, status, message) => {
    const res = await send(database, ...files);
    expect(res.status).toBe(status);
    expect(say(receivedText(((await res.json()) as { error: unknown }).error))).toMatch(message);
  });
});
