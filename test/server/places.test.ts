// 画面から開ける範囲。範囲の外に届く道がないことと、同じファイルの番号が 1 つになることを固定する。
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createApp } from "../../src/server/app.ts";
import { Places } from "../../src/server/places.ts";
import { received } from "../texts.ts";

const example = readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8");
const [TOKEN, HOST] = ["test-token", "127.0.0.1:5178"];
const DENIED = "その場所は開けません。なくなったか、開ける範囲の外にあります";

let dir: string;
let places: Places;
const at = (name: string) => join(dir, name);
const put = (name: string, text = example) => {
  mkdirSync(join(at(name), ".."), { recursive: true });
  writeFileSync(at(name), text);
  return at(name);
};
/** 範囲の外にある、本物の形をしたモデル。届いたら分かるように印を入れる */
const secret = example.replace("注文日時", "ひみつ");

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "kasasagi-places-")));
  put("home/proj/db/shop.kasasagi.json");
  put("home/proj/readme.txt", "x");
  put("home/proj/db/other.json", "{}");
  put("home/.hidden/x.kasasagi.json", secret);
  put("home/proj/.x.kasasagi.json", secret);
  put("outside/x.kasasagi.json", secret);
  put("home2/x.kasasagi.json", secret);
  places = await Places.withHome(at("home"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const call = async (method: string, url: string, body?: unknown) => {
  const app = createApp({
    places,
    token: TOKEN,
    publicPort: 5178,
    log: (text) => console.error(JSON.stringify(text)),
  });
  const res = await app.request(`http://${HOST}${url}`, {
    method,
    headers: { host: HOST, origin: `http://${HOST}`, "x-kasasagi-token": TOKEN },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: received(await res.json()) };
};
const browse = (place: string) => call("POST", "/api/browse", { place });
const open = (place: string, missing = false) => call("POST", "/api/open", { place, missing });
const idOf = async (place: string) => (await open(place)).body.id as string;

describe("一覧", () => {
  test("フォルダとモデルだけを、1 段だけ、名前の順に出す。ほかのファイルは、あることも伝えない", async () => {
    for (const n of ["b10", "b9", "あ", "A"]) put(`home/proj/${n}.kasasagi.json`);
    mkdirSync(at("home/proj/empty"));
    const { body } = await browse(at("home/proj"));
    expect(body).toMatchObject({ place: at("home/proj"), label: "~/proj", parent: at("home"), more: false });
    expect(body.folders).toEqual([
      { name: "db", place: at("home/proj/db") },
      { name: "empty", place: at("home/proj/empty") },
    ]);
    expect(body.models.map((m: { name: string }) => m.name)).toEqual(
      ["A", "b9", "b10", "あ"].map((n) => `${n}.kasasagi.json`),
    );
    expect(JSON.stringify(body)).not.toContain("readme");
    expect((await browse(at("home"))).body.parent).toBeNull();
  });
  test("リンクは、先が範囲の中のときだけ出す", async () => {
    symlinkSync(at("outside"), at("home/proj/out"));
    symlinkSync(at("outside/x.kasasagi.json"), at("home/proj/out.kasasagi.json"));
    symlinkSync(at("home/.hidden"), at("home/proj/hidden"));
    symlinkSync("none", at("home/proj/none.kasasagi.json"));
    symlinkSync("db/other.json", at("home/proj/other.kasasagi.json"));
    symlinkSync("loop", at("home/proj/loop"));
    symlinkSync("db", at("home/proj/in"));
    symlinkSync("db/shop.kasasagi.json", at("home/proj/in.kasasagi.json"));
    const { body } = await browse(at("home/proj"));
    expect(body.folders.map((f: { name: string }) => f.name)).toEqual(["db", "in"]);
    expect(body.models).toEqual([
      { name: "in.kasasagi.json", id: await idOf(at("home/proj/db/shop.kasasagi.json")) },
    ]);
  });
  test("数が多ければ、全部は出していないことを伝える。フォルダが多くても、モデルは隠れない", async () => {
    for (let i = 0; i < 501; i++) mkdirSync(at(`home/proj/d${i}`));
    put("home/proj/z.kasasagi.json");
    const { body } = await browse(at("home/proj"));
    expect(body.more).toBe(true);
    expect(body.folders).toHaveLength(500);
    expect(body.models).toHaveLength(1);
  });
  test("制御文字や、とても長い名前があっても、値を変えずに返し、開ける", async () => {
    const names = ["a\nb\u001b[31m", "\u202egnp", "な".repeat(80)].map((n) => `${n}.kasasagi.json`);
    for (const n of names) put(`home/odd/${n}`);
    const { body } = await browse(at("home/odd"));
    expect(body.models.map((m: { name: string }) => m.name).sort()).toEqual(names.sort());
    for (const m of body.models) expect((await call("GET", `/api/models/${m.id}/model`)).status).toBe(200);
  });
  test.skipIf(process.getuid?.() === 0)("読めないフォルダは、名前だけを出し、理由を伝える", async () => {
    chmodSync(at("home/proj/db"), 0o000);
    expect((await browse(at("home/proj"))).body.folders).toHaveLength(1);
    const found = await browse(at("home/proj/db"));
    chmodSync(at("home/proj/db"), 0o755);
    expect(found).toMatchObject({
      status: 422,
      body: { error: expect.stringContaining("権限がありません") },
    });
  });
});

describe("範囲の外", () => {
  const refused = { status: 422, body: { error: DENIED, code: "place" } };
  test("フォルダは、理由を分けずに断る", async () => {
    symlinkSync(at("outside"), at("home/out"));
    for (const place of [
      ...["outside", "home2", "none", "home/none", "home/.hidden", "home/out", "home/proj/readme.txt"].map(
        at,
      ),
      ...["home/proj/..", "home/../outside", "home/./proj", "home//proj", "home/proj/"].map(
        (p) => `${dir}/${p}`,
      ),
      ...[dir, "/", "/etc", "/proc/self/root", "/proc/self/cwd", "", ".", "..", "home", "~", "~/proj"],
      ...["C:\\", "file:///", `${at("home")}\0`, `/${"a".repeat(5000)}`],
    ]) {
      expect(await browse(place), place).toMatchObject(refused);
    }
  });
  test("ファイルは、理由を分けずに断る。なくなったものを開き直すときも同じ", async () => {
    symlinkSync(at("outside/x.kasasagi.json"), at("home/link.kasasagi.json"));
    symlinkSync(at("outside"), at("home/out"));
    symlinkSync(at("outside/new.kasasagi.json"), at("home/dangling.kasasagi.json"));
    execFileSync("mkfifo", [at("home/pipe.kasasagi.json")]);
    mkdirSync(at("home/folder.kasasagi.json"));
    for (const missing of [false, true]) {
      for (const place of [
        ...[
          "outside/x",
          "home2/x",
          "home/.hidden/x",
          "home/proj/.x",
          "home/link",
          "home/out/x",
          "home/dangling",
        ],
        ...["home/pipe", "home/folder", "none/x", "home/proj/../../outside/x", "home/out/new", "outside/new"],
      ]) {
        expect(await open(`${dir}/${place}.kasasagi.json`, missing), place).toMatchObject(refused);
      }
      for (const place of ["home/proj/readme.txt", "home/proj/db/other.json", "home/proj", "home/new.json"]) {
        expect(await open(at(place), missing), place).toMatchObject(refused);
      }
      for (const place of ["/etc/passwd", "x.kasasagi.json", "", `${at("home/a")}\0.kasasagi.json`]) {
        expect(await open(place, missing), place).toMatchObject(refused);
      }
    }
    expect(await open(at("home/none.kasasagi.json"))).toMatchObject(refused);
    expect(existsSync(at("outside/new.kasasagi.json"))).toBe(false);
  });
  test("なくなったファイルは、範囲の中なら、編集の残ったタブから作り直せる", async () => {
    const { body } = await open(at("home/proj/gone.kasasagi.json"), true);
    expect(existsSync(at("home/proj/gone.kasasagi.json"))).toBe(false);
    const { model } = (await call("GET", `/api/models/${body.id}/model`)).body;
    const url = `/api/models/${body.id}/model`;
    expect((await call("PUT", url, { model, baseRevision: "a".repeat(64) })).status).toBe(409);
    expect((await call("PUT", url, { model, baseRevision: null })).status).toBe(200);
    expect(existsSync(at("home/proj/gone.kasasagi.json"))).toBe(true);
  });
  test("ホームが決まらないか、/ なら、渡したものの中だけになる", async () => {
    for (const home of ["/", "", "home", at("none"), at("home/proj/readme.txt")]) {
      places = await Places.withHome(home);
      expect((await browse(at("home"))).status).toBe(422);
      expect((await browse("/")).status).toBe(422);
      expect((await call("GET", "/api/start")).body).toMatchObject({ folder: null, given: [] });
    }
  });
});

describe("開いたあとの差し替え", () => {
  /** 読む、保存する、2 つの記録をそれぞれ読む、書く、版をたずねる */
  const all = async (id: string) => {
    const model = JSON.parse(example);
    const review = { id: "table:x", fingerprint: `sha256:${"a".repeat(64)}`, baseRevision: null };
    return [
      await call("GET", `/api/models/${id}/model`),
      await call("PUT", `/api/models/${id}/model`, { model, baseRevision: null }),
      await call("GET", `/api/models/${id}/reviewed`),
      await call("PUT", `/api/models/${id}/reviewed`, review),
      await call("GET", `/api/models/${id}/revision`),
      await call("GET", `/api/models/${id}/not-imported`),
      await call("PUT", `/api/models/${id}/not-imported`, { baseRevision: null, forget: [] }),
    ];
  };
  const untouched = () => {
    expect(readFileSync(at("outside/x.kasasagi.json"), "utf8")).toBe(secret);
    expect(readdirSync(at("outside"))).toEqual(["x.kasasagi.json"]);
  };
  test("ファイルをリンクに替えられても、先を読まず、書かない", async () => {
    const id = await idOf(put("home/proj/x.kasasagi.json"));
    rmSync(at("home/proj/x.kasasagi.json"));
    symlinkSync(at("outside/x.kasasagi.json"), at("home/proj/x.kasasagi.json"));
    const [read, write, , , asked] = await all(id);
    for (const found of [read, write, asked]) expect(found?.status).toBe(422);
    expect(JSON.stringify([read, write, asked])).not.toContain("ひみつ");
    untouched();
  });
  test.each(["home/proj/db", "home/proj"])(
    "途中のフォルダ %s をリンクに替えられても、届かない",
    async (moved) => {
      put("home/proj/db/x.kasasagi.json");
      put("outside/db/x.kasasagi.json", secret);
      const id = await idOf(at("home/proj/db/x.kasasagi.json"));
      renameSync(at(moved), at("moved"));
      symlinkSync(at(moved.endsWith("db") ? "outside/db" : "outside"), at(moved));
      for (const found of await all(id)) {
        expect(found.status).toBe(422);
        expect(JSON.stringify(found)).not.toContain("ひみつ");
      }
      expect(readFileSync(at("outside/db/x.kasasagi.json"), "utf8")).toBe(secret);
      expect(readdirSync(at("outside/db"))).toEqual(["x.kasasagi.json"]);
    },
  );
  test("記録が範囲の外を指すリンクなら、読まず、書かない", async () => {
    const id = await idOf(at("home/proj/db/shop.kasasagi.json"));
    const record = JSON.stringify({ formatVersion: 1, reviewed: [] });
    put("outside/record.json", record);
    symlinkSync(at("outside/record.json"), at("home/proj/db/shop.kasasagi-reviewed.json"));
    const [read, , load, save] = await all(id);
    expect(read?.status).toBe(200);
    expect([load?.status, save?.status]).toEqual([422, 422]);
    expect(readFileSync(at("outside/record.json"), "utf8")).toBe(record);
  });
  test("取り込めなかったものの記録が、範囲の外を指すリンクでも、読まず、書かない", async () => {
    const id = await idOf(at("home/proj/db/shop.kasasagi.json"));
    const record = JSON.stringify({ formatVersion: 1, database: "mysql", notImported: [] });
    put("outside/record.json", record);
    symlinkSync(at("outside/record.json"), at("home/proj/db/shop.kasasagi-not-imported.json"));
    const found = await all(id);
    expect(found.slice(5).map((f) => f.status)).toEqual([422, 422]);
    const [model] = found.map((f) => f.body as { revision: string });
    const set = { database: "mysql", known: [], items: [] };
    const saved = await call("PUT", `/api/models/${id}/model`, {
      model: JSON.parse(example),
      baseRevision: model?.revision,
      notImported: { renamed: [], set },
    });
    expect(saved).toMatchObject({ status: 200, body: { recordUnread: true } });
    expect(readFileSync(at("outside/record.json"), "utf8")).toBe(record);
  });
  test("名前付きパイプに替えられても、止まらない", async () => {
    const id = await idOf(put("home/proj/x.kasasagi.json"));
    rmSync(at("home/proj/x.kasasagi.json"));
    execFileSync("mkfifo", [at("home/proj/x.kasasagi.json")]);
    expect((await call("GET", `/api/models/${id}/model`)).status).toBe(422);
  });
  // 確かめてから使うまでの間を突く。フォルダを、範囲の外へのリンクと、休まず入れ替え続ける
  test("読み書きの最中に入れ替え続けられても、外には届かない", async () => {
    const id = await idOf(at("home/proj/db/shop.kasasagi.json"));
    put("outside/db/shop.kasasagi.json", secret);
    symlinkSync(at("outside/db"), at("home/proj/evil"));
    const script = `
      const { renameSync } = require("node:fs");
      const [real, evil, spare] = process.argv.slice(1);
      process.send?.("ready");
      for (;;) { renameSync(real, spare); renameSync(evil, real); renameSync(real, evil); renameSync(spare, real); }`;
    const { spawn } = await import("node:child_process");
    const child = spawn(
      "node",
      ["-e", script, at("home/proj/db"), at("home/proj/evil"), at("home/proj/spare")],
      {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    await new Promise((done) => child.once("message", done));
    const model = JSON.parse(example);
    let [ok, no] = [0, 0];
    const until = performance.now() + 1500;
    while (performance.now() < until) {
      const read = await call("GET", `/api/models/${id}/model`);
      expect(JSON.stringify(read)).not.toContain("ひみつ");
      if (read.status !== 200) no++;
      else {
        ok++;
        model.layout.orders.x = ok;
        await call("PUT", `/api/models/${id}/model`, { model, baseRevision: read.body.revision });
      }
      const listed = await browse(at("home/proj/db"));
      if (listed.status === 200) expect(listed.body.place).toBe(at("home/proj/db"));
    }
    child.kill("SIGKILL");
    await new Promise((done) => child.once("exit", done));
    expect(Math.min(ok, no)).toBeGreaterThan(0);
    expect(readFileSync(at("outside/db/shop.kasasagi.json"), "utf8")).toBe(secret);
    expect(readdirSync(at("outside/db"))).toEqual(["shop.kasasagi.json"]);
  });
});

describe("同じファイルは、いつも 1 つの番号", () => {
  test("リンク、入れ子のフォルダ、2 回渡したもの、起動し直したあと", async () => {
    symlinkSync("proj", at("home/alias"));
    symlinkSync("db/shop.kasasagi.json", at("home/proj/link.kasasagi.json"));
    const file = at("home/proj/db/shop.kasasagi.json");
    const { id } = await places.addFile(file);
    await places.addFolder(at("home/proj"));
    await places.addFolder(at("home/proj/db"));
    await places.addFolder(at("home/alias/db"));
    await places.addFile(at("home/proj/link.kasasagi.json"));
    expect(places.given.map((g) => g.kind)).toEqual(["file", "folder", "folder"]);
    for (const name of ["proj/link", "alias/db/shop", "alias/link"]) {
      expect(await idOf(at(`home/${name}.kasasagi.json`))).toBe(id);
    }
    places = await Places.withHome(at("home"));
    expect(await idOf(file)).toBe(id);
    expect(id).toMatch(/^[\w-]{22}$/);
  });
  test("つづりが違っても、同じファイルなら同じ番号。違うファイルなら違う番号", async () => {
    // 大文字と小文字を区別しないディスクの代わりに、同じファイルにつながる 2 つの名前を使う
    const [composed, decomposed] = ["が", "が".normalize("NFD")].map((n) =>
      at(`home/${n}.kasasagi.json`),
    ) as [string, string];
    writeFileSync(composed, example);
    linkSync(composed, decomposed);
    linkSync(at("home/proj/db/shop.kasasagi.json"), at("home/proj/db/SHOP.kasasagi.json"));
    expect(await idOf(decomposed)).toBe(await idOf(composed));
    expect(await idOf(at("home/proj/db/SHOP.kasasagi.json"))).toBe(
      await idOf(at("home/proj/db/shop.kasasagi.json")),
    );
    const { body } = await browse(at("home/proj/db"));
    expect(new Set(body.models.map((m: { id: string }) => m.id)).size).toBe(1);

    put("home/case/a.kasasagi.json");
    put("home/case/A.kasasagi.json");
    expect(await idOf(at("home/case/A.kasasagi.json"))).not.toBe(await idOf(at("home/case/a.kasasagi.json")));
    // まだないファイルは、ディスクが大文字と小文字を区別するかで決める
    const [a, b] = [at("home/case/n.kasasagi.json"), at("home/case/N.kasasagi.json")];
    expect((await places.addFile(a)).id).not.toBe((await places.addFile(b)).id);
  });
  test("同時に開いても 1 つで、保存の順番待ちが効く", async () => {
    const file = at("home/proj/db/shop.kasasagi.json");
    const opened = await Promise.all(Array.from({ length: 8 }, () => places.open(file)));
    expect(new Set(opened.map((o) => o.store)).size).toBe(1);
    // まだないファイルは、ファイルの同じさでは見分けられない
    const none = at("home/proj/db/none.kasasagi.json");
    const absent = await Promise.all(Array.from({ length: 8 }, () => places.open(none, true)));
    expect(new Set(absent.map((o) => o.store)).size).toBe(1);
    const ids = await Promise.all(Array.from({ length: 8 }, () => idOf(file)));
    expect(new Set(ids).size).toBe(1);
    const { model, revision } = (await call("GET", `/api/models/${ids[0]}/model`)).body;
    const results = await Promise.all(
      [1, 2, 3, 4].map((x) => {
        const mine = structuredClone(model);
        mine.layout.orders.x = x;
        return call("PUT", `/api/models/${ids[0]}/model`, { model: mine, baseRevision: revision });
      }),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
  });
  test("ある番号への保存で、別のモデルは変わらない", async () => {
    const [a, b] = [put("home/a.kasasagi.json"), put("home/b.kasasagi.json", secret)];
    const { model, revision } = (await call("GET", `/api/models/${await idOf(a)}/model`)).body;
    model.layout.orders.x = 7;
    expect(
      (await call("PUT", `/api/models/${await idOf(b)}/model`, { model, baseRevision: revision })).status,
    ).toBe(409);
    expect(
      (await call("PUT", `/api/models/${await idOf(a)}/model`, { model, baseRevision: revision })).status,
    ).toBe(200);
    expect(readFileSync(b, "utf8")).toBe(secret);
  });
});

describe("起動のときに渡したもの", () => {
  test("範囲の外を指すリンクは、そのファイルだけを開き、先のフォルダは見せない", async () => {
    put("outside/y.kasasagi.json", secret);
    symlinkSync(at("outside/x.kasasagi.json"), at("home2/link.kasasagi.json"));
    const { id } = await places.addFile(at("home2/link.kasasagi.json"));
    const { body } = await call("GET", `/api/models/${id}/model`);
    expect(body).toMatchObject({ fileName: "x.kasasagi.json", place: at("outside/x.kasasagi.json") });
    expect((await open(at("outside/x.kasasagi.json"))).body.id).toBe(id);
    expect((await open(at("outside/y.kasasagi.json"))).status).toBe(422);
    expect((await browse(at("outside"))).status).toBe(422);
    // リンクのあるフォルダは、渡したファイルのフォルダなので見える
    expect((await browse(at("home2"))).body.models.map((m: { name: string }) => m.name)).toEqual([
      "link.kasasagi.json",
      "x.kasasagi.json",
    ]);
  });
  test(". で始まる場所も、渡せば開ける。その中の . で始まるものは見せない", async () => {
    mkdirSync(at("home/.hidden/.deep"));
    await places.addFolder(at("home/.hidden"));
    expect((await browse(at("home/.hidden"))).body).toMatchObject({
      parent: at("home"),
      folders: [],
      models: [{ name: "x.kasasagi.json" }],
    });
    expect((await browse(at("home/.hidden/.deep"))).status).toBe(422);
  });
  test("渡したものに応じて、初めに開くものが決まる", async () => {
    const start = async () => (await call("GET", "/api/start")).body;
    const shop = at("home/proj/db/shop.kasasagi.json");
    await places.addFolder(at("home/proj/db"));
    expect(await start()).toEqual({
      container: false,
      folder: at("home/proj/db"),
      given: [],
      open: await idOf(shop),
    });
    put("home/proj/db/two.kasasagi.json");
    expect(await start()).toEqual({ container: false, folder: at("home/proj/db"), given: [] });
    await places.addFile(at("home/new.kasasagi.json"));
    expect((await start()).given).toEqual([
      { kind: "folder", place: at("home/proj/db"), label: "~/proj/db" },
      {
        ...{ kind: "file", place: at("home/new.kasasagi.json"), label: "~/new.kasasagi.json" },
        ...{ id: expect.any(String), isNew: true },
      },
    ]);
  });
  test("前の起動の番号でも、渡したフォルダの直下なら開ける。ほかは、開かれていないと答える", async () => {
    const id = await idOf(at("home/proj/db/shop.kasasagi.json"));
    places = await Places.withHome(at("home"));
    expect(await call("GET", `/api/models/${id}/model`)).toMatchObject({
      status: 404,
      body: { code: "unknown" },
    });
    await places.addFolder(at("home/proj/db"));
    expect((await call("GET", `/api/models/${id}/model`)).status).toBe(200);
  });
});

describe("コンテナの中", () => {
  beforeEach(async () => {
    put("data/home/u/proj/a.kasasagi.json");
    put("data/x.kasasagi.json", secret);
    places = new Places({ prefix: at("data"), home: "/home/u" });
    await places.addFolder(at("data/home/u/proj"));
  });
  test("渡したフォルダの中だけを、ホストの場所で見せる", async () => {
    const { body } = await browse("/home/u/proj");
    expect(body).toMatchObject({ place: "/home/u/proj", label: "~/proj", parent: null });
    const opened = await call("GET", `/api/models/${body.models[0].id}/model`);
    expect(opened.body).toMatchObject({ place: "/home/u/proj/a.kasasagi.json", folder: "~/proj" });
    expect((await call("GET", "/api/start")).body.container).toBe(true);
    expect(JSON.stringify([body, opened.body, (await call("GET", "/api/start")).body])).not.toContain(dir);
  });
  test("上のフォルダ、コンテナの中の場所、ホームは開けない", async () => {
    for (const place of [
      "/",
      "/home/u",
      "/home",
      at("data/home/u/proj"),
      at("home"),
      "/app",
      "/proc",
      "/tmp",
    ]) {
      expect((await browse(place)).body, place).toEqual({ error: DENIED, code: "place" });
    }
    for (const place of ["/x.kasasagi.json", at("outside/x.kasasagi.json"), "/home/u/none.kasasagi.json"]) {
      expect((await open(place)).body, place).toEqual({ error: DENIED, code: "place" });
    }
  });
});

describe("道が 1 つであること", () => {
  test("API の入り口はこれだけ。増やすときは、範囲の確認を通しているかを見直す", () => {
    const app = createApp({
      places,
      token: TOKEN,
      publicPort: 5178,
      log: (text) => console.error(JSON.stringify(text)),
    });
    const routes = app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`);
    expect([...new Set(routes)].sort()).toEqual([
      "DELETE /api/models/:id/unsaved/:edit",
      "DELETE /api/recent",
      "GET /api/models/:id/model",
      "GET /api/models/:id/not-imported",
      "GET /api/models/:id/reviewed",
      "GET /api/models/:id/revision",
      "GET /api/models/:id/unsaved",
      "GET /api/models/:id/unsaved/:edit",
      "GET /api/recent",
      "GET /api/start",
      "GET /api/unsaved",
      "POST /api/browse",
      "POST /api/compare/files",
      "POST /api/create",
      "POST /api/enter",
      "POST /api/import",
      "POST /api/import/files",
      "POST /api/models/:id/unsaved/:edit/take",
      "POST /api/open",
      "PUT /api/models/:id/model",
      "PUT /api/models/:id/not-imported",
      "PUT /api/models/:id/reviewed",
      "PUT /api/models/:id/unsaved/:edit",
    ]);
  });
  test("API は、ファイルを自分で開かず、範囲の部品だけを使う", () => {
    const source = readFileSync(new URL("../../src/server/app.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/node:fs|node:child_process|ModelStore|FixedStore|folder\.ts/);
  });
  test.each([
    ["GET", "/api/start"],
    ["POST", "/api/browse"],
    ["POST", "/api/open"],
    ["POST", "/api/create"],
    ["GET", "/api/recent"],
    ["DELETE", "/api/recent"],
    ["GET", "/api/models/x/model"],
    ["PUT", "/api/models/x/reviewed"],
    ["GET", "/api/models/x/not-imported"],
    ["PUT", "/api/models/x/not-imported"],
    ["GET", "/api/unsaved"],
    ["GET", "/api/models/x/unsaved"],
    ["GET", "/api/models/x/unsaved/y"],
    ["PUT", "/api/models/x/unsaved/y"],
    ["POST", "/api/models/x/unsaved/y/take"],
    ["DELETE", "/api/models/x/unsaved/y"],
  ])("%s %s は、token と Origin がなければ使えない", async (method, url) => {
    const app = createApp({
      places,
      token: TOKEN,
      publicPort: 5178,
      log: (text) => console.error(JSON.stringify(text)),
    });
    const send = (headers: Record<string, string>) =>
      app.request(`http://${HOST}${url}`, { method, headers: { host: HOST, ...headers } });
    expect((await send({ origin: `http://${HOST}` })).status).toBe(403);
    expect((await send({ origin: "http://evil.example", "x-kasasagi-token": TOKEN })).status).toBe(403);
    expect((await send({ "x-kasasagi-token": TOKEN, host: "evil.example" })).status).toBe(403);
  });
  test("場所を、記録にもエラーの文にも出さない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const id = await idOf(at("home/proj/db/shop.kasasagi.json"));
    if (process.getuid?.() !== 0) chmodSync(at("home/proj/db"), 0o000);
    const found = [await call("GET", `/api/models/${id}/model`), await browse(at("outside"))];
    chmodSync(at("home/proj/db"), 0o755);
    expect(JSON.stringify([found, log.mock.calls])).not.toContain(dir);
    log.mockRestore();
  });
});
