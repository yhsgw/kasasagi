import { chmod, lstat, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createApp } from "../../src/server/app.ts";
import { ModelStore } from "../../src/server/store.ts";

const example = await readFile(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8");
const TOKEN = "test-token";
const HOST = "127.0.0.1:5178";

let dir: string;
let path: string;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kasasagi-"));
  path = join(dir, "shop.kasasagi.json");
  await writeFile(path, example);
  app = createApp({ store: new ModelStore(path), token: TOKEN, publicPort: 5178 });
});
afterEach(() => rm(dir, { recursive: true }));

const call = (method: string, headers: Record<string, string> = {}, body?: unknown, url = "/api/model") =>
  app.request(`http://${HOST}${url}`, {
    method,
    headers: {
      host: HOST,
      "x-kasasagi-token": TOKEN,
      ...(method === "GET" ? {} : { origin: `http://${HOST}` }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
const load = async () => (await call("GET")).json();

describe("読み込みと保存", () => {
  test("配置だけを変えて保存すると、layout の行だけが変わる", async () => {
    const { model, revision } = await load();
    model.layout.orders = { x: 500, y: 120 };
    expect((await call("PUT", {}, { model, baseRevision: revision })).status).toBe(200);
    const before = example.split("\n");
    const after = (await readFile(path, "utf8")).split("\n");
    expect(after).toHaveLength(before.length);
    expect(after.filter((l, i) => l !== before[i])).toEqual(['    "orders": { "x": 500, "y": 120 }']);
  });

  test("ファイルがなければ空のモデルを返し、保存で作る", async () => {
    await rm(path);
    const { model, revision, fileName, undecided } = await load();
    expect(undecided).toBe(true);
    expect({ revision, fileName, name: model.name, tables: model.tables }).toEqual({
      revision: null,
      fileName: "shop.kasasagi.json",
      name: "shop",
      tables: [],
    });
    expect(await readdir(dir)).toEqual([]);
    expect((await call("PUT", {}, { model, baseRevision: null })).status).toBe(200);
    expect(await readdir(dir)).toEqual(["shop.kasasagi.json"]);
    expect((await load()).undecided).toBe(false);
  });

  test("新しいモデルの DB の種類は、起動するときにも決められる", async () => {
    await rm(path);
    app = createApp({ store: new ModelStore(path), token: TOKEN, publicPort: 5178, database: "mysql" });
    expect(await load()).toMatchObject({ undecided: false, model: { database: "mysql", formatVersion: 2 } });
  });

  test("開いたあとに他で変更されたファイルは、上書きしない", async () => {
    const { model, revision } = await load();
    await writeFile(path, example.replace("注文日時", "受注日時"));
    const res = await call("PUT", {}, { model, baseRevision: revision });
    expect(res.status).toBe(409);
    expect(await readFile(path, "utf8")).toContain("受注日時");
  });

  test("同時に 2 回保存しても、古い版からの保存は 1 つしか通らない", async () => {
    const { model, revision } = await load();
    const other = structuredClone(model);
    model.layout.orders.x = 1;
    other.layout.orders.x = 2;
    const results = await Promise.all(
      [model, other].map((m) => call("PUT", {}, { model: m, baseRevision: revision })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  test("一時ファイルを残さず、権限とシンボリックリンクを保つ", async () => {
    await chmod(path, 0o600);
    const link = join(dir, "link.kasasagi.json");
    await symlink(path, link);
    app = createApp({ store: new ModelStore(link), token: TOKEN, publicPort: 5178 });
    const { model, revision } = await load();
    model.layout.orders.x = 1;
    expect((await call("PUT", {}, { model, baseRevision: revision })).status).toBe(200);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, "utf8")).toContain('"orders": { "x": 1,');
    expect((await readdir(dir)).sort()).toEqual(["link.kasasagi.json", "shop.kasasagi.json"]);
  });

  test.each([
    ["先のない", "none.kasasagi.json", /リンクの先のファイルがありません/],
    ["循環する", "link.kasasagi.json", /リンクが循環しています/],
  ])("%s リンクを、「ファイルがない」と扱わず、置き換えない", async (_title, target, reason) => {
    const link = join(dir, "link.kasasagi.json");
    const { model } = await load();
    await symlink(target, link);
    app = createApp({ store: new ModelStore(link), token: TOKEN, publicPort: 5178 });
    for (const res of [await call("GET"), await call("PUT", {}, { model, baseRevision: null })]) {
      expect(res.status).toBe(422);
      expect(await res.text()).toMatch(reason);
    }
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["link.kasasagi.json", "shop.kasasagi.json"]);
  });

  test("壊れたファイルは、場所つきのエラーを返す", async () => {
    await writeFile(path, example.replace('"type": "bigint"', '"type": 1'));
    const res = await call("GET");
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("tables[0](customers).columns[0](id).type");
  });

  test("正しくないモデルや、未知の項目は保存しない", async () => {
    const { model, revision } = await load();
    const bad = await call("PUT", {}, { model: { ...model, password: "secret" }, baseRevision: revision });
    expect(bad.status).toBe(422);
    expect((await call("PUT", {}, "{")).status).toBe(400);
    expect((await call("PUT", {}, { model })).status).toBe(400);
    expect(await readFile(path, "utf8")).toBe(example);
  });
});

describe("他からの利用を防ぐ", () => {
  test.each([
    ["トークンなし", "GET", { "x-kasasagi-token": "" }],
    ["トークン違い", "GET", { "x-kasasagi-token": "test-tokex" }],
    ["別の Host(DNS リバインディング)", "GET", { host: "evil.example:5178" }],
    ["ポート違いの Host", "GET", { host: "127.0.0.1:80" }],
    ["別サイトの Origin", "GET", { origin: "http://evil.example" }],
    ["別ポートの Origin", "PUT", { origin: "http://127.0.0.1:3000" }],
    ["Origin が null", "PUT", { origin: "null" }],
  ])("%s は 403", async (_title, method, headers) => {
    const res = await call(
      method,
      headers as unknown as Record<string, string>,
      method === "PUT" ? {} : undefined,
    );
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("customers");
  });

  test("取り込みも、同じ確認を通らなければ使えない", async () => {
    const url = "/api/import";
    expect((await call("POST", { "x-kasasagi-token": "" }, {}, url)).status).toBe(403);
    expect((await call("POST", { origin: "http://evil.example" }, {}, url)).status).toBe(403);
    expect((await call("POST", {}, { connection: {} }, url)).status).toBe(400);
    expect((await call("POST", { "x-kasasagi-token": "" }, {}, `${url}/files`)).status).toBe(403);
    expect((await call("POST", { origin: "http://evil.example" }, {}, `${url}/files`)).status).toBe(403);
    expect((await call("POST", {}, {}, `${url}/files`)).status).toBe(400);
  });

  test("書き込みは Origin がなければ 403", async () => {
    const res = await app.request(`http://${HOST}/api/model`, {
      method: "PUT",
      headers: { host: HOST, "x-kasasagi-token": TOKEN },
      body: "{}",
    });
    expect(res.status).toBe(403);
  });

  test("localhost でも使える", async () => {
    expect((await call("GET", { host: "localhost:5178" })).status).toBe(200);
  });

  test("安全のためのヘッダーを付け、API の応答はキャッシュさせない", async () => {
    const res = await call("GET");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("書き出したファイルからの取り込み", () => {
  const send = (database: string, ...contents: string[]) => {
    const form = new FormData();
    form.set("database", database);
    form.set("name", "x");
    for (const text of contents) form.append("file", new File([text], "schema.json"));
    return app.request(`http://${HOST}/api/import/files`, {
      method: "POST",
      headers: { host: HOST, origin: `http://${HOST}`, "x-kasasagi-token": TOKEN },
      body: form,
    });
  };
  const definition = (more: object = {}) =>
    JSON.stringify({
      ...{ format: "kasasagi-mysql-1", version: "9.7.4", database: "shop", tables: null, columns: null },
      ...{ indexes: null, foreignKeys: null, checks: null, triggers: null, routines: null, events: null },
      ...more,
    });

  test("問い合わせの結果を、モデルにして返す", async () => {
    const res = await send("mysql", `${definition()}\n`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ model: { database: "mysql", tables: [] }, skipped: [] });
  });
  test.each<[string, string, string[], number, RegExp]>([
    ["違うファイル", "mysql", ["{}"], 502, /ファイルを読めません/],
    [
      "古い版",
      "mysql",
      [definition({ version: "8.0.44" })],
      502,
      /MySQL 8.0.44 です。対応しているのは 8.4 と 9.7/,
    ],
    [
      "MySQL のモデルで、MariaDB の結果",
      "mysql",
      [definition({ format: "kasasagi-mariadb-1", version: "11.8.2-MariaDB" })],
      502,
      /MariaDB 11\.8\.2 です。DB の種類に MariaDB を選んだモデルで/,
    ],
    [
      "MariaDB のモデルで、MySQL の結果",
      "mariadb",
      [definition()],
      502,
      /DB の種類に MySQL を選んだモデルで/,
    ],
    ["ファイルを読まない DB", "postgresql", ["{}"], 502, /ファイルから取り込めません/],
    ["知らない DB", "other", ["{}"], 400, /正しくありません/],
    ["ファイルがない", "mysql", [], 400, /正しくありません/],
  ])("%s は断る", async (_title, database, contents, status, message) => {
    const res = await send(database, ...contents);
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: string }).error).toMatch(message);
  });
  test("確かめていない版は、続けて知らせる", async () => {
    const res = await send("mysql", definition({ version: "9.8.0" }));
    expect(await res.json()).toMatchObject({ skipped: [{ kind: "DB の版", name: "9.8.0" }] });
  });
});
