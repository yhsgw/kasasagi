// 新しく作る、別名で保存、最近使ったファイル。
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createApp } from "../../src/server/app.ts";
import { fileNameOf } from "../../src/server/new-name.ts";
import { Places } from "../../src/server/places.ts";
import { Recent, recentPath } from "../../src/server/recent.ts";
import { received } from "../texts.ts";

const example = readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8");
const [TOKEN, HOST] = ["test-token", "127.0.0.1:5178"];
const DENIED = "その場所は開けません。なくなったか、開ける範囲の外にあります";
const model = JSON.parse(example);

let dir: string;
let places: Places;
const at = (name: string) => join(dir, name);
const put = (name: string, text = example) => {
  mkdirSync(join(at(name), ".."), { recursive: true });
  writeFileSync(at(name), text);
  return at(name);
};
beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "kasasagi-create-")));
  put("home/db/shop.kasasagi.json");
  put("outside/x.kasasagi.json");
  places = await Places.withHome(at("home"));
});
afterEach(() => rmSync(dir, { recursive: true }));

const call = async (method: string, url: string, body?: unknown, from = places) => {
  const app = createApp({
    places: from,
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
const create = (folder: string, name: string) => call("POST", "/api/create", { folder, name });
const save = (id: string, baseRevision: string | null = null, content: unknown = model) =>
  call("PUT", `/api/models/${id}/model`, { model: content, baseRevision });

describe("名前", () => {
  test.each([
    ["myapp", "myapp"],
    ["  myapp\t", "myapp"],
    ["\u3000販売 管理\u3000", "販売 管理"],
    ["myapp.kasasagi.json", "myapp"],
    ["myapp .KASASAGI.JSON ", "myapp"],
    ["v1.2", "v1.2"],
    ["か\u3099", "が"],
    ["console", "console"],
    ["a".repeat(210), "a".repeat(210)],
  ])("%j は使える", (typed, name) => {
    expect(fileNameOf(typed)).toBe(`${name}.kasasagi.json`);
  });
  test.each([
    ["", "入力して"],
    [" \t\u3000", "入力して"],
    [".kasasagi.json", "入力して"],
    [".hidden", "始まる名前"],
    ["..", "始まる名前"],
    ["../x", "始まる名前"],
    ["a/b", "は使えません"],
    ["a\\b", "は使えません"],
    ["C:x", "は使えません"],
    ["a?", "は使えません"],
    ["a\nb", "見えない文字"],
    ["a\0b", "見えない文字"],
    ["a\u202eb", "見えない文字"],
    ["a\u200bb", "見えない文字"],
    ["CON", "Windows"],
    ["nul.txt", "Windows"],
    ["com1", "Windows"],
    ["LPT³", "Windows"],
    ["a".repeat(211), "長すぎます"],
    ["あ".repeat(71), "長すぎます"],
  ])("%j は断る", (typed, reason) => {
    expect(() => fileNameOf(typed)).toThrow(reason);
  });
  test("いちばん長い名前でも、保存でき、隣に置く記録も作れる", async () => {
    const { body } = await create(at("home/db"), "あ".repeat(70));
    const { revision } = (await save(body.id)).body;
    expect((await save(body.id, revision, { ...model, name: "x" })).status).toBe(200);
    const review = { id: "table:x", fingerprint: `sha256:${"a".repeat(64)}`, baseRevision: null };
    expect((await call("PUT", `/api/models/${body.id}/reviewed`, review)).status).toBe(200);
    const set = { database: "postgresql", known: [], items: [] };
    for (const more of [{ id: "note:x:1", code: "check", name: "x", details: [] }]) {
      const fit = { baseRevision: null, set: { ...set, items: [more] } };
      expect((await call("PUT", `/api/models/${body.id}/not-imported`, fit)).status).toBe(200);
    }
  });
});

describe("新しく作る", () => {
  test("保存するまで、ファイルはできない。DB の種類は、開いてから選ぶ", async () => {
    const { status, body } = await create(at("home/db"), "new");
    expect(status).toBe(200);
    expect(body).toEqual({ id: expect.stringMatching(/^[\w-]{22}$/), fileName: "new.kasasagi.json" });
    const opened = (await call("GET", `/api/models/${body.id}/model`)).body;
    expect(opened).toMatchObject({ undecided: true, gone: false, revision: null, folder: "~/db" });
    expect(opened.model).toMatchObject({ name: "new", tables: [] });
    expect(readdirSync(at("home/db"))).toEqual(["shop.kasasagi.json"]);
    expect((await save(body.id)).status).toBe(200);
    expect(readdirSync(at("home/db")).sort()).toEqual(["new.kasasagi.json", "shop.kasasagi.json"]);
  });
  test("範囲の外と、フォルダでない場所には作れない。使えない名前でも、先に場所を断る", async () => {
    symlinkSync(at("outside"), at("home/out"));
    mkdirSync(at("home/.hidden"));
    await places.addFile(at("outside/x.kasasagi.json"), { alone: true });
    for (const folder of [
      ...["outside", "home/out", "home/.hidden", "home/none", "home/db/shop.kasasagi.json", ""].map(at),
      ...[`${dir}/home/../outside`, "/", "/etc", "", "home", "~"],
    ]) {
      for (const name of ["new", "a/b"]) {
        const found = await create(folder, name);
        expect(found, folder).toMatchObject({ status: 422, body: { error: DENIED, code: "place" } });
      }
    }
    for (const name of ["../../outside/new", "/etc/x", "db/new"]) {
      expect((await create(at("home/db"), name)).body.code).toBe("name");
    }
    expect(readdirSync(at("outside"))).toEqual(["x.kasasagi.json"]);
  });
  test("同じ名前と、大文字と小文字や文字の組み立て方だけが違う名前は断る。何もしない", async () => {
    put("home/db/か\u3099.kasasagi.json", "{");
    symlinkSync("none", at("home/db/link.kasasagi.json"));
    mkdirSync(at("home/db/folder.kasasagi.json"));
    for (const name of ["shop", "SHOP", "Shop.kasasagi.json", "が", "link", "folder"]) {
      const found = await create(at("home/db"), name);
      expect(found, name).toMatchObject({ status: 422, body: { code: "name" } });
      expect(found.body.error).toContain("同じ名前のファイルがあります");
    }
    expect(readFileSync(at("home/db/shop.kasasagi.json"), "utf8")).toBe(example);
  });
  test("名前を決めてから保存するまでに、ほかで同じ名前のファイルができたら、上書きしない", async () => {
    const { body } = await create(at("home/db"), "new");
    put("home/db/new.kasasagi.json", "ほかの人のもの");
    expect((await save(body.id)).status).toBe(409);
    expect(readFileSync(at("home/db/new.kasasagi.json"), "utf8")).toBe("ほかの人のもの");
  });
  test("2 つのタブが同じ名前を選んだら、先に保存した方だけが残る", async () => {
    const [a, b] = await Promise.all([create(at("home/db"), "new"), create(at("home/db"), "new")]);
    expect(a.body.id).toBe(b.body.id);
    const results = await Promise.all([1, 2].map((x) => save(a.body.id, null, { ...model, name: `n${x}` })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
  test("消したモデルと同じ名前で、作り直せる", async () => {
    const { id } = (await call("POST", "/api/open", { place: at("home/db/shop.kasasagi.json") })).body;
    rmSync(at("home/db/shop.kasasagi.json"));
    expect((await call("GET", `/api/models/${id}/model`)).body.gone).toBe(true);
    expect((await create(at("home/db"), "shop")).body.id).toBe(id);
    expect((await call("GET", `/api/models/${id}/model`)).body.gone).toBe(false);
  });
  test.skipIf(process.getuid?.() === 0)(
    "書けないフォルダは、一覧で分かり、名前を入れた直後に断る",
    async () => {
      const browse = () => call("POST", "/api/browse", { place: at("home/db") });
      expect((await browse()).body.writable).toBe(true);
      chmodSync(at("home/db"), 0o555);
      const [listed, made] = [await browse(), await create(at("home/db"), "new")];
      chmodSync(at("home/db"), 0o755);
      expect(listed.body.writable).toBe(false);
      expect(made).toMatchObject({ status: 422, body: { code: "name" } });
      expect(made.body.error).toContain("書き込めない");
    },
  );
});

describe("最近使ったファイル", () => {
  const file = () => at("state/kasasagi/recent.json");
  const kept = () => JSON.parse(readFileSync(file(), "utf8")).recent;
  const load = (id: string) => call("GET", `/api/models/${id}/model`);
  const idOf = async (place: string) => (await call("POST", "/api/open", { place })).body.id as string;
  const settled = () => places.recent?.list();
  const names = async () =>
    (await call("GET", "/api/recent")).body.recent.map((r: { name: string }) => r.name.split(".")[0]);
  beforeEach(() => {
    places.recent = new Recent(file());
  });

  test("開けたか、保存できたモデルの場所だけを、新しい順に 10 件、本人だけが読める形で残す", async () => {
    const shop = at("home/db/shop.kasasagi.json");
    const id = await idOf(shop);
    await settled();
    expect(existsSync(at("state"))).toBe(false);
    await load(id);
    const { body } = await create(at("home/db"), "new");
    await load(body.id);
    const broken = await idOf(put("home/broken.kasasagi.json", "{"));
    await load(broken);
    await settled();
    expect(kept()).toEqual([shop]);
    await save(body.id);
    await settled();
    expect(kept()).toEqual([at("home/db/new.kasasagi.json"), shop]);
    expect(readFileSync(file(), "utf8")).toBe(
      `${JSON.stringify({ formatVersion: 1, recent: kept() }, null, 2)}\n`,
    );
    for (let i = 0; i < 12; i++) await load(await idOf(put(`home/n${i}.kasasagi.json`)));
    await load(await idOf(at("home/n5.kasasagi.json")));
    expect(await names()).toEqual(["n5", "n11", "n10", "n9", "n8", "n7", "n6", "n4", "n3", "n2"]);
    expect((statSync(file()).mode & 0o777).toString(8)).toBe("600");
    expect((statSync(at("state/kasasagi")).mode & 0o777).toString(8)).toBe("700");
    expect(readdirSync(at("state/kasasagi"))).toEqual(["recent.json"]);
  });
  test("範囲の外のものと、なくなったものは、送らない", async () => {
    await places.addFile(at("outside/x.kasasagi.json"));
    await load(await idOf(at("outside/x.kasasagi.json")));
    await load(await idOf(put("home/gone.kasasagi.json")));
    await load(await idOf(put("home/pipe.kasasagi.json")));
    await load(await idOf(at("home/db/shop.kasasagi.json")));
    expect(await names()).toEqual(["shop", "pipe", "gone", "x"]);
    rmSync(at("home/gone.kasasagi.json"));
    rmSync(at("home/pipe.kasasagi.json"));
    symlinkSync(at("outside/x.kasasagi.json"), at("home/pipe.kasasagi.json"));
    const { recent } = places;
    places = await Places.withHome(at("home"));
    places.recent = recent;
    const { body } = await call("GET", "/api/recent");
    expect(body).toEqual({
      recent: [
        { name: "shop.kasasagi.json", folder: "~/db", id: await idOf(at("home/db/shop.kasasagi.json")) },
      ],
      any: true,
    });
    // 番号から、そのまま開ける
    expect((await load(body.recent[0].id)).status).toBe(200);
    // 出せるものがなくても、消せる
    rmSync(at("home/db/shop.kasasagi.json"));
    expect((await call("GET", "/api/recent")).body).toEqual({ recent: [], any: true });
    expect((await call("DELETE", "/api/recent")).body).toEqual({ recent: [], any: false });
    expect(existsSync(file())).toBe(false);
  });
  test("書き換えられた記録からも、範囲の外は開けない", async () => {
    const wrong = [
      at("outside/x.kasasagi.json"),
      "/etc/passwd",
      "x",
      `${at("home")}/../outside/x.kasasagi.json`,
    ];
    put("state/kasasagi/recent.json", JSON.stringify({ formatVersion: 1, recent: wrong }));
    expect((await call("GET", "/api/recent")).body.recent).toEqual([]);
  });
  test.each([
    ["壊れている", "{", true],
    ["空", "", true],
    ["形が違う", '{"formatVersion":1,"recent":"x"}', true],
    ["大きすぎる", " ".repeat(200_000), true],
    ["新しい版", '{"formatVersion":2,"recent":[]}', false],
  ])("記録が%sなら、ないものとし、編集は止めない", async (_title, text, rewritten) => {
    put("state/kasasagi/recent.json", text);
    expect((await call("GET", "/api/recent")).body.recent).toEqual([]);
    expect((await load(await idOf(at("home/db/shop.kasasagi.json")))).status).toBe(200);
    await settled();
    expect(readFileSync(file(), "utf8") !== text).toBe(rewritten);
  });
  test("記録がリンクに替えられていたら、先を読まず、書かない。消すのはリンクだけ", async () => {
    const other = put(
      "other.json",
      JSON.stringify({ formatVersion: 1, recent: [at("home/db/shop.kasasagi.json")] }),
    );
    mkdirSync(at("state/kasasagi"), { recursive: true });
    symlinkSync(other, file());
    const before = readFileSync(other, "utf8");
    expect((await call("GET", "/api/recent")).body.recent).toEqual([]);
    await load(await idOf(put("home/y.kasasagi.json")));
    await settled();
    expect(readFileSync(other, "utf8")).toBe(before);
    expect((await call("DELETE", "/api/recent")).status).toBe(200);
    expect(existsSync(file())).toBe(false);
    expect(readFileSync(other, "utf8")).toBe(before);
  });
  test("置き場所を作れなくても、開いて保存できる", async () => {
    put("state", "ファイル");
    const id = await idOf(at("home/db/shop.kasasagi.json"));
    const { revision } = (await load(id)).body;
    expect((await save(id, revision)).status).toBe(200);
    expect((await call("GET", "/api/recent")).body).toEqual({ recent: [], any: false });
  });
  test("2 つの起動が同時に書き続けても、壊れない", async () => {
    // Recent どうしは何も共有しないので、1 つのプロセスの中でも、2 つの起動と同じように競う
    let writing = 2;
    const write = async (name: string) => {
      const recent = new Recent(file());
      for (let i = 0; i < 40; i++) await recent.add(`/${name}${i}`);
      writing--;
    };
    const writers = Promise.all([write("a"), write("b")]);
    let seen = 0;
    while (writing > 0) {
      if (existsSync(file())) {
        expect(kept().length).toBeGreaterThan(0);
        seen++;
      }
      await new Promise((r) => setImmediate(r));
    }
    await writers;
    expect(seen).toBeGreaterThan(5);
    expect(kept()).toHaveLength(10);
    expect(readdirSync(at("state/kasasagi"))).toEqual(["recent.json"]);
  });
  test("置き場所は、OS の決まりに従う。残さないように指定できる", () => {
    expect(recentPath("linux", {}, "/h")).toBe("/h/.local/state/kasasagi/recent.json");
    expect(recentPath("linux", { XDG_STATE_HOME: "/s" }, "/h")).toBe("/s/kasasagi/recent.json");
    expect(recentPath("linux", { XDG_STATE_HOME: "s" }, "/h")).toBe("/h/.local/state/kasasagi/recent.json");
    expect(recentPath("darwin", { XDG_STATE_HOME: "/s" }, "/h")).toBe(
      "/h/Library/Application Support/kasasagi/recent.json",
    );
    expect(recentPath("linux", { KASASAGI_NO_RECENT: "1" }, "/h")).toBeUndefined();
    expect(recentPath("linux", {}, "")).toBeUndefined();
  });
});
