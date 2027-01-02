// 保存していない編集の控え。どこで止まっても、前のものか新しいもののどちらかが読めること、守り、上限、期限。
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readModelFile, serializeModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { createApp } from "../../src/server/app.ts";
import type { SaveChange } from "../../src/server/not-imported.ts";
import { Places } from "../../src/server/places.ts";
import { FolderShelf, MemoryShelf, type Shelf, Unsaved } from "../../src/server/unsaved.ts";

/** ディスクに書き終えるまで待った順 */
const order = vi.hoisted((): string[] => []);
const failing = vi.hoisted(() => ({ code: undefined as string | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const [write, sync] = [handle.writeFile.bind(handle), handle.sync.bind(handle)];
      handle.writeFile = async (text) => {
        if (failing.code) {
          await write(String(text).slice(0, 40));
          throw Object.assign(new Error("himitsu"), { code: failing.code });
        }
        order.push("write");
        await write(text);
      };
      handle.sync = async () => {
        order.push((await handle.stat()).isDirectory() ? "sync folder" : "sync file");
        await sync();
      };
      return handle;
    },
    rename: async (from: string, to: string) => {
      order.push("rename");
      await real.rename(from, to);
    },
  };
});

let dir: string;
const at = (path: string) => join(dir, path);
const ID = "a".repeat(22);
const [ONE, TWO] = ["1".repeat(36), "2".repeat(36)];
const shop = readModelFile(readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url))).model;
const named = (name: string): Model => ({ ...shop, name });
const base = { revision: "r0", model: shop };
const file = (edit: string, id = ID) => at(`state/kasasagi/unsaved/${id}.${edit}.json`);
const folder = () => at("state/kasasagi/unsaved");
const fresh = (limit?: number) => new Unsaved(new FolderShelf(folder()), limit);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kasasagi-unsaved-"));
  order.length = 0;
  failing.code = undefined;
});
afterEach(() => rmSync(dir, { recursive: true }));

const read = async (unsaved: Unsaved, edit = ONE) => {
  const found = await unsaved.read(ID, edit);
  if (!found) return undefined;
  return "problem" in found ? found.problem : found.model.name;
};
const reason = (work: Promise<unknown>) =>
  work.then(
    () => "できた",
    (e) => e.text?.key ?? e.constructor.name,
  );

describe.each([
  ["フォルダ", (): Shelf => new FolderShelf(folder())],
  ["メモリ", (): Shelf => new MemoryShelf()],
])("%s", (_title, shelf) => {
  test("残し、読み、番号を替え、消す", async () => {
    const unsaved = new Unsaved(shelf());
    expect(await unsaved.list(ID)).toEqual([]);
    await unsaved.put(ID, ONE, "/x", named("一"), 1, base);
    // もとの内容は、2 回目からは省ける
    await unsaved.put(ID, ONE, "/x", named("二"), 2);
    const found = await unsaved.read(ID, ONE);
    expect(found).toMatchObject({ base, model: named("二") });
    expect((await unsaved.list(ID)).map((e) => e.edit)).toEqual([ONE]);
    expect(await unsaved.list("b".repeat(22))).toEqual([]);
    await unsaved.take(ID, ONE, TWO, found?.version as string);
    expect(await read(unsaved)).toBeUndefined();
    expect(await read(unsaved, TWO)).toBe("二");
    await unsaved.settle(ID, TWO, 0);
    await unsaved.settle(ID, TWO, 0);
    expect(await unsaved.list(ID)).toEqual([]);
  });

  test("初めて送った控えが、その先の内容の保存よりあとに届いても、残さない", async () => {
    const unsaved = new Unsaved(shelf());
    await unsaved.settle(ID, ONE, 1, named("二"));
    await unsaved.put(ID, ONE, "/x", named("一"), 1, base);
    expect(await unsaved.list(ID)).toEqual([]);
    await unsaved.put(ID, ONE, "/x", named("三"), 2, base);
    expect(await read(unsaved)).toBe("三");
  });

  test("起動し直したあとの保存では、内容の違う控えを残し、遅れて届いた古いものだけを断る", async () => {
    const kept = shelf();
    await new Unsaved(kept).put(ID, ONE, "/x", named("三"), 3, base);
    const again = new Unsaved(kept);
    await again.settle(ID, ONE, 2, named("二"));
    await again.put(ID, ONE, "/x", named("一"), 1, base);
    expect(await read(again)).toBe("三");
    await again.settle(ID, ONE, 2, named("二"));
    expect(await read(again)).toBe("三");
  });

  test("もとの内容を知らなければ、送り直しを求める。前のものは残る", async () => {
    const kept = shelf();
    await new Unsaved(kept).put(ID, ONE, "/x", named("一"), 1, base);
    const again = new Unsaved(kept);
    expect(await reason(again.put(ID, ONE, "/x", named("二"), 1))).toBe("BaseNeeded");
    expect(await read(again)).toBe("一");
    await again.put(ID, ONE, "/x", named("二"), 1, { revision: "r1", model: named("もと") });
    expect(await again.read(ID, ONE)).toMatchObject({ base: { revision: "r1", model: named("もと") } });
  });

  test("見せたあとで変わったものは、戻さず、消さない。同じものは 1 回しか戻せない", async () => {
    const unsaved = new Unsaved(shelf());
    await unsaved.put(ID, ONE, "/x", named("一"), 1, base);
    const seen = (await unsaved.read(ID, ONE))?.version as string;
    await unsaved.put(ID, ONE, "/x", named("二"), 2);
    expect(await reason(unsaved.take(ID, ONE, TWO, seen))).toBe("UnsavedMoved");
    expect(await reason(unsaved.remove(ID, ONE, seen))).toBe("UnsavedMoved");
    expect(await read(unsaved)).toBe("二");
    const now = (await unsaved.read(ID, ONE))?.version as string;
    // 替えた答えが届かず、もう一度頼まれても、できたと答える
    await unsaved.take(ID, ONE, "4".repeat(36), now);
    await unsaved.take(ID, ONE, "4".repeat(36), now);
    await unsaved.take(ID, "4".repeat(36), ONE, now);
    const both = [unsaved.take(ID, ONE, TWO, now), unsaved.take(ID, ONE, "3".repeat(36), now)];
    expect(await Promise.all(both.map(reason))).toEqual(["できた", "UnsavedMoved"]);
  });

  test("合わせて上限を超えるなら、古いものを消さずに断る。自分の前の分は数えない", async () => {
    const kept = shelf();
    await new Unsaved(kept).put(ID, ONE, "/x", named("一"), 1, base);
    const size = (await kept.list())[0]?.size as number;
    const tight = new Unsaved(kept, size * 2 - 1);
    await tight.put(ID, ONE, "/x", named("二"), 1, base);
    expect(await reason(tight.put(ID, TWO, "/x", named("三"), 1, base))).toBe("unsaved.limit");
    expect(await read(tight)).toBe("二");
    await tight.settle(ID, ONE, 1);
    expect(await reason(tight.put(ID, TWO, "/x", named("三"), 1, base))).toBe("できた");
  });
});

describe("置き場所", () => {
  test("本人だけが読める。名前から、モデルの名前と場所は分からない。書き終えるまで待つ", async () => {
    await fresh().put(ID, ONE, "/home/u/himitsu.kasasagi.json", shop, 1, base);
    expect(readdirSync(folder())).toEqual([`${ID}.${ONE}.json`]);
    expect((statSync(folder()).mode & 0o777).toString(8)).toBe("700");
    expect((statSync(file(ONE)).mode & 0o777).toString(8)).toBe("600");
    expect(order).toEqual(["write", "sync file", "rename", "sync folder"]);
    expect(Object.keys(JSON.parse(readFileSync(file(ONE), "utf8")))).toEqual([
      "formatVersion",
      "place",
      "editedAt",
      "baseRevision",
      "base",
      "model",
    ]);
  });

  test("ほかの人も使えるフォルダと、リンクのフォルダには、書かず、読まない", async () => {
    await fresh().put(ID, ONE, "/x", named("一"), 1, base);
    chmodSync(folder(), 0o750);
    expect(await reason(fresh().put(ID, ONE, "/x", named("二"), 1, base))).toBe("unsaved.denied");
    expect(await reason(fresh().read(ID, ONE))).toBe("unsaved.denied");
    chmodSync(folder(), 0o700);
    renameSync(folder(), at("other"));
    symlinkSync(at("other"), folder());
    expect(await reason(fresh().put(ID, ONE, "/x", named("二"), 1, base))).toBe("unsaved.denied");
    expect(await reason(fresh().read(ID, ONE))).toBe("unsaved.denied");
    expect(readFileSync(at(`other/${ID}.${ONE}.json`), "utf8")).toContain('"一"');
  });

  test("置き場所までの途中は、リンクでもよい", async () => {
    mkdirSync(at("real"));
    symlinkSync(at("real"), at("state"));
    await fresh().put(ID, ONE, "/x", named("一"), 1, base);
    expect(await read(fresh())).toBe("一");
  });

  test("控えがリンクに替えられていたら、先を読まず、先を書き換えない", async () => {
    await fresh().put(ID, ONE, "/x", named("一"), 1, base);
    renameSync(file(ONE), at("other.json"));
    symlinkSync(at("other.json"), file(ONE));
    expect(await read(fresh())).toBeUndefined();
    expect(await fresh().list(ID)).toEqual([]);
    await fresh().put(ID, ONE, "/x", named("二"), 1, base);
    expect(readFileSync(at("other.json"), "utf8")).toContain('"一"');
  });

  test("書けない場所、決まらない場所、途中の失敗では、理由だけを伝え、前のものを壊さない", async () => {
    writeFileSync(at("state"), "ファイル");
    expect(await reason(fresh().put(ID, ONE, "/x", shop, 1, base))).toBe("unsaved.denied");
    const nowhere = new Unsaved(new FolderShelf(undefined));
    expect(await reason(nowhere.put(ID, ONE, "/x", shop, 1, base))).toBe("unsaved.denied");
    expect(await nowhere.list(ID)).toEqual([]);
    rmSync(at("state"));
    await fresh().put(ID, ONE, "/x", named("一"), 1, base);
    for (const [code, key] of [
      ["ENOSPC", "unsaved.full"],
      ["EDQUOT", "unsaved.full"],
      ["EACCES", "unsaved.denied"],
      ["EIO", "unsaved.otherReason"],
    ] as const) {
      failing.code = code;
      const problem = await fresh()
        .put(ID, ONE, "/x", named("二"), 1, base)
        .catch((e) => e);
      expect(problem.text.key).toBe(key);
      expect(JSON.stringify(problem) + String(problem)).not.toMatch(/himitsu|state/);
    }
    failing.code = undefined;
    expect(await read(fresh())).toBe("一");
    expect(readdirSync(folder())).toHaveLength(1);
  });
});

test("古い形、新しい形、壊れたものを見分け、どれも消さない", async () => {
  await fresh().put(ID, ONE, "/x", named("一"), 1, base);
  const text = readFileSync(file(ONE), "utf8");
  const raw = JSON.parse(text);
  const cases: [string, string][] = [
    [text.slice(0, 500), "broken"],
    ["", "broken"],
    [JSON.stringify({ ...raw, more: 1 }), "broken"],
    [JSON.stringify({ ...raw, model: { ...raw.model, tables: [{}] } }), "broken"],
    [JSON.stringify({ ...raw, formatVersion: 2, more: 1 }), "newer"],
    [JSON.stringify({ ...raw, model: { ...raw.model, formatVersion: 99, more: 1 } }), "newer"],
  ];
  for (const [content, problem] of cases) {
    writeFileSync(file(ONE), content);
    expect(await read(fresh())).toBe(problem);
    expect(readFileSync(file(ONE), "utf8")).toBe(content);
  }
});

test("30 日を過ぎたものと、落ちて残った書きかけだけを消す。新しい版のものと、関係のないファイルには触らない", async () => {
  const unsaved = fresh();
  const names = ["1", "2", "3", "4"].map((n) => n.repeat(36)) as [string, string, string, string];
  for (const edit of names) await unsaved.put(ID, edit, "/x", shop, 1, base);
  const [old, recent, newer] = names;
  writeFileSync(file(newer), JSON.stringify({ formatVersion: 2 }));
  const partial = `${file(names[3])}.${"a".repeat(12)}.tmp`;
  renameSync(file(names[3]), partial);
  writeFileSync(join(folder(), "memo.txt"), "");
  const days = (n: number) => new Date(Date.now() - n * 86_400_000);
  for (const path of [file(old), file(newer), partial, join(folder(), "memo.txt")])
    utimesSync(path, days(31), days(31));
  utimesSync(file(recent), days(29), days(29));
  await unsaved.expire();
  expect(readdirSync(folder()).sort()).toEqual([`${ID}.${recent}.json`, `${ID}.${newer}.json`, "memo.txt"]);
  await new Unsaved(new FolderShelf(at("none"))).expire();
  expect(existsSync(at("none"))).toBe(false);
});

test.each(["base", "model"])("中の %s だけが新しい版の形でも、30 日では消さない", async (part) => {
  const unsaved = fresh();
  await unsaved.put(ID, ONE, "/x", shop, 1, base);
  const kept = JSON.parse(readFileSync(file(ONE), "utf8"));
  kept[part].formatVersion = 99;
  writeFileSync(file(ONE), JSON.stringify(kept));
  const old = new Date(Date.now() - 31 * 86_400_000);
  utimesSync(file(ONE), old, old);
  expect(await unsaved.read(ID, ONE)).toMatchObject({ problem: "newer" });
  await unsaved.expire();
  expect(existsSync(file(ONE))).toBe(true);
});

const src = (name: string) => JSON.stringify(new URL(`../../src/${name}.ts`, import.meta.url).href);
/** 別のプロセスで動かし、SIGKILL で止まるまで待つ */
async function crash(script: string): Promise<void> {
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const by = await new Promise((done) => child.on("close", (_code, signal) => done(signal)));
  expect(by).toBe("SIGKILL");
}

describe("取り込めなかった定義の記録に当てる変更", () => {
  const item = { id: "note:check:a.n", code: "check" as const, name: "a.n", details: ["CHECK (n > 0)"] };
  const change = (items: object[]) =>
    ({
      renamed: [["a", "b"]],
      set: { database: "sqlite", known: ["x"], items },
      fresh: false,
    }) as unknown as SaveChange;
  test("内容と一緒に残り、読める。なければ、項目もない", async () => {
    const unsaved = fresh();
    await unsaved.put(ID, ONE, "x", shop, 1, base, change([item]));
    expect(await unsaved.read(ID, ONE)).toMatchObject({ notImported: change([item]), model: shop });
    await unsaved.put(ID, ONE, "x", shop, 2);
    expect(await unsaved.read(ID, ONE)).not.toHaveProperty("notImported");
  });
  test.each([
    ["newer", { ...item, code: "知らない種類" }],
    ["broken", { ...item, extra: 1 }],
  ])("読めない中身は、変更だけを落とさず、全体を %s とする", async (problem, one) => {
    const unsaved = fresh();
    await unsaved.put(ID, ONE, "x", shop, 1, base, change([one]));
    expect(await read(unsaved)).toBe(problem);
  });
});

describe("止まった所と、残るもの", () => {
  // 書いている途中は、大きな中身の半分だけを書いて止める
  const stages: [string, string, string][] = [
    ["作った直後", "open", "一"],
    ["半分書いた所", "write", "一"],
    ["書き終える前", "sync", "一"],
    ["置き換える直前", "before", "一"],
    ["置き換えた直後", "after", "二"],
    ["フォルダを書き終える前", "folder", "二"],
  ];
  test.each(stages)("%s: 前のものか新しいもののどちらかが、全部読める", async (_title, stage, left) => {
    await fresh().put(ID, ONE, "/x", named("一"), 1, base);
    await crash(`
      import fsp from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const stage = ${JSON.stringify(stage)};
      const die = () => process.kill(process.pid, "SIGKILL");
      const { open, rename } = fsp;
      fsp.open = async (...args) => {
        const handle = await open(...args);
        const isFolder = (await handle.stat()).isDirectory();
        if (!isFolder && stage === "open") die();
        const { writeFile, sync } = handle;
        handle.writeFile = async (text) => {
          if (stage === "write") { await writeFile.call(handle, text.slice(0, text.length / 2)); die(); }
          await writeFile.call(handle, text);
        };
        handle.sync = async () => {
          if (stage === (isFolder ? "folder" : "sync")) die();
          await sync.call(handle);
        };
        return handle;
      };
      fsp.rename = async (...args) => {
        if (stage === "before") die();
        await rename(...args);
        if (stage === "after") die();
      };
      syncBuiltinESMExports();
      const { Unsaved, FolderShelf } = await import(${src("server/unsaved")});
      const base = ${JSON.stringify(base)};
      await new Unsaved(new FolderShelf(${JSON.stringify(folder())}))
        .put("${ID}", "${ONE}", "/x", { ...base.model, name: "二" }, 1, base);`);
    const after = fresh();
    expect(await after.list(ID)).toHaveLength(1);
    expect(await read(after)).toBe(left);
    // 止まったあとも、続けて残せる
    await after.put(ID, ONE, "/x", named("三"), 1, base);
    expect(await read(after)).toBe("三");
  });

  test.each([
    ["モデルを書く前", "rename", false],
    ["モデルを書いたあと、控えを消す前", "remove", true],
  ])("保存の途中、%s", async (_title, stage, isSaved) => {
    const path = at("x.kasasagi.json");
    writeFileSync(path, serializeModel(shop));
    await crash(`
      import fs from "node:fs";
      import fsp from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const die = () => process.kill(process.pid, "SIGKILL");
      const { rm } = fsp;
      const { renameSync } = fs;
      const stage = ${JSON.stringify(stage)};
      fsp.rm = async (path, ...rest) => {
        if (stage === "remove" && String(path).includes("${ONE}")) die();
        await rm(path, ...rest);
      };
      fs.renameSync = (...args) => { if (stage === "rename") die(); renameSync(...args); };
      syncBuiltinESMExports();
      const { Unsaved, FolderShelf } = await import(${src("server/unsaved")});
      const { createApp } = await import(${src("server/app")});
      const { Places } = await import(${src("server/places")});
      const places = new Places();
      const { id } = await places.addFile(${JSON.stringify(path)});
      const unsaved = new Unsaved(new FolderShelf(${JSON.stringify(folder())}));
      const app = createApp({ places, unsaved, token: "t", publicPort: 5178, log() {} });
      const call = async (method, path, body) => (await app.request("http://127.0.0.1:5178/api/models/" + id + path, {
        method,
        headers: { host: "127.0.0.1:5178", origin: "http://127.0.0.1:5178", "x-kasasagi-token": "t" },
        ...(body && { body: JSON.stringify(body) }),
      })).json();
      const { revision, model } = await call("GET", "/model");
      const next = { ...model, name: "編集" };
      await call("PUT", "/unsaved/${ONE}", { model: next, count: 1, base: model, baseRevision: revision });
      await call("PUT", "/model", { model: next, baseRevision: revision, edit: "${ONE}", count: 1 });
      await new Promise((done) => setTimeout(done, 5000));`);
    const text = readFileSync(path, "utf8");
    expect(text === serializeModel(named("編集"))).toBe(isSaved);
    expect(text === serializeModel(shop)).toBe(!isSaved);
    const [name] = readdirSync(folder());
    const kept = JSON.parse(readFileSync(join(folder(), name as string), "utf8"));
    expect(kept.model.name).toBe("編集");
  });
});

describe("API", () => {
  const ORIGIN = "http://127.0.0.1:5178";
  let app: ReturnType<typeof createApp>;
  let id: string;
  const logs: unknown[] = [];
  const sent = { base: shop, baseRevision: "r0" };
  let count = 0;
  /** count を書かなければ、画面と同じように、控えを送るたびに 1 つ進め、保存には、そこまでの番号を添える */
  const call = async (method: string, path: string, given?: object, token = "t") => {
    const isKeeping = method === "PUT" && path.includes("/unsaved/");
    if (isKeeping) count++;
    const isSaving = given !== undefined && "edit" in given;
    const body = isKeeping || isSaving ? { count, ...given } : given;
    const res = await app.request(`${ORIGIN}/api/models/${path}`, {
      method,
      headers: { host: "127.0.0.1:5178", origin: ORIGIN, "x-kasasagi-token": token },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  const open = async (unsaved: Unsaved | undefined) => {
    const places = new Places();
    writeFileSync(at("x.kasasagi.json"), serializeModel(shop));
    ({ id } = await places.addFile(at("x.kasasagi.json")));
    app = createApp({ places, unsaved, token: "t", publicPort: 5178, log: (text) => logs.push(text) });
  };
  beforeEach(() => open(fresh()));

  test("残し、尋ねられ、読み、引き取り、消す。token がなければ、どれも断る", async () => {
    const one = `${id}/unsaved/${ONE}`;
    expect((await call("GET", `${id}/unsaved`)).body).toEqual({ enabled: true, edits: [] });
    expect((await call("PUT", one, { model: named("一") })).body.code).toBe("base");
    expect((await call("PUT", one, { model: named("一"), ...sent })).status).toBe(200);
    expect((await call("GET", `${id}/unsaved`)).body.edits).toEqual([{ edit: ONE, recent: true }]);
    utimesSync(file(ONE, id), new Date(Date.now() - 61_000), new Date(Date.now() - 61_000));
    expect((await call("GET", `${id}/unsaved`)).body.edits).toEqual([{ edit: ONE, recent: false }]);
    const { body } = await call("GET", one);
    expect(body).toMatchObject({ base, model: named("一") });
    const taken = { as: TWO, version: body.version };
    for (const [method, path, body] of [
      ["GET", `${id}/unsaved`],
      ["GET", one],
      ["PUT", one, { model: shop, ...sent }],
      ["POST", `${one}/take`, taken],
      ["DELETE", one, {}],
    ] as const)
      expect((await call(method, path, body, "x")).status).toBe(403);
    expect((await call("POST", `${one}/take`, { ...taken, version: "x" })).body.code).toBe("moved");
    expect((await call("POST", `${one}/take`, taken)).status).toBe(200);
    expect((await call("GET", one)).body.code).toBe("moved");
    expect((await call("DELETE", `${id}/unsaved/${TWO}`, { version: "x" })).status).toBe(409);
    expect((await call("DELETE", `${id}/unsaved/${TWO}`, { count: 99 })).status).toBe(200);
    expect(readdirSync(folder())).toEqual([]);
  });

  test("知らない項目、使えない番号、読めないモデルは断る", async () => {
    const one = `${id}/unsaved/${ONE}`;
    for (const body of [
      { model: { ...shop, password: "himitsu" }, ...sent },
      { model: shop, base: { ...shop, host: "himitsu" }, baseRevision: "r0" },
      { model: shop, base: shop },
      { model: shop, ...sent, token: "himitsu" },
    ])
      expect((await call("PUT", one, body)).status).toBeGreaterThanOrEqual(400);
    for (const edit of ["short", "..%2F..%2Fx", "a".repeat(65), `${ONE}.x`])
      expect((await call("PUT", `${id}/unsaved/${edit}`, { model: shop, ...sent })).status).toBe(400);
    expect((await call("POST", `${one}/take`, { as: "../x", version: "" })).status).toBe(400);
    expect(existsSync(folder())).toBe(false);
  });

  test("保存すると、その画面の控えだけを消す。断られたら、消さない", async () => {
    const { revision } = (await call("GET", `${id}/model`)).body;
    for (const edit of [ONE, TWO])
      await call("PUT", `${id}/unsaved/${edit}`, { model: named("一"), base: shop, baseRevision: revision });
    const save = (baseRevision: string) =>
      call("PUT", `${id}/model`, { model: named("一"), baseRevision, edit: ONE });
    expect((await save("x")).status).toBe(409);
    expect(readdirSync(folder())).toHaveLength(2);
    expect((await save(revision)).status).toBe(200);
    await vi.waitFor(() => expect(readdirSync(folder())).toEqual([`${id}.${TWO}.json`]));
  });

  const nameKept = () =>
    existsSync(file(ONE, id)) ? JSON.parse(readFileSync(file(ONE, id), "utf8")).model.name : undefined;
  const keep = (name: string, count: number) =>
    call("PUT", `${id}/unsaved/${ONE}`, { model: named(name), ...sent, count });
  const save = async (name: string, count: number) => {
    const { revision: baseRevision } = (await call("GET", `${id}/model`)).body;
    const { status } = await call("PUT", `${id}/model`, {
      model: named(name),
      baseRevision,
      edit: ONE,
      count,
    });
    expect(status).toBe(200);
    // 控えは、答えたあとで消える
    await new Promise((r) => setTimeout(r, 100));
  };

  test("保存より先に、あとの編集の控えが届いていても、消さない。保存した内容までのものは消す", async () => {
    await keep("一", 1);
    await keep("二", 2);
    await save("一", 1);
    expect(nameKept()).toBe("二");
    await save("二", 2);
    expect(nameKept()).toBeUndefined();
    // 手が止まる前に保存したので、控えが保存した内容より古いとき
    await keep("三", 3);
    await save("四", 3);
    expect(nameKept()).toBeUndefined();
  });

  test("画面があきらめた控えが、あとから届いても、新しいものを上書きせず、消したものを作り直さない", async () => {
    await keep("二", 2);
    expect((await keep("一", 1)).status).toBe(200);
    expect(nameKept()).toBe("二");
    await save("二", 3);
    await keep("三", 3);
    expect(nameKept()).toBeUndefined();
    // 保存した内容まで元に戻したとき
    await keep("四", 4);
    await call("DELETE", `${id}/unsaved/${ONE}`, { count: 5 });
    await keep("五", 5);
    expect(nameKept()).toBeUndefined();
    await keep("六", 6);
    expect(nameKept()).toBe("六");
  });

  test("戻してすぐに直して保存したら、次の控えを送る前でも、戻した控えを消す", async () => {
    await keep("一", 7);
    const { version } = (await call("GET", `${id}/unsaved/${ONE}`)).body;
    await call("POST", `${id}/unsaved/${ONE}/take`, { as: TWO, version });
    const { revision: baseRevision } = (await call("GET", `${id}/model`)).body;
    const body = { model: named("二"), baseRevision, edit: TWO, count: 0 };
    expect((await call("PUT", `${id}/model`, body)).status).toBe(200);
    await vi.waitFor(() => expect(readdirSync(folder())).toEqual([]));
  });

  test("起動し直して、控えの新しさが分からなければ、保存した内容と同じときだけ消す", async () => {
    await keep("一", 1);
    await open(fresh());
    await save("二", 9);
    expect(nameKept()).toBe("一");
    await open(fresh());
    await save("一", 9);
    expect(nameKept()).toBeUndefined();
  });

  test("残さないように言われたら、書かず、前のものがあることも言わない", async () => {
    await call("PUT", `${id}/unsaved/${ONE}`, { model: shop, ...sent });
    await open(undefined);
    expect((await call("GET", `${id}/unsaved`)).body).toEqual({ enabled: false, edits: [] });
    expect((await call("PUT", `${id}/unsaved/${TWO}`, { model: shop, ...sent })).status).toBe(400);
    expect(readdirSync(folder())).toEqual([`${id}.${ONE}.json`]);
  });

  test("一覧に出すのは、開ける範囲のものだけ。移したファイルと、フォルダごとなくなったものも出し、開ける", async () => {
    const inside = at("home/work/x.kasasagi.json");
    mkdirSync(at("home/work"), { recursive: true });
    mkdirSync(at("home/.secret"));
    writeFileSync(inside, serializeModel(shop));
    writeFileSync(at("outside.kasasagi.json"), serializeModel(shop));
    writeFileSync(at("home/.secret/x.kasasagi.json"), serializeModel(shop));
    const unsaved = fresh();
    const keep = (edit: string, place: string, revision: string | null = "r0") =>
      unsaved.put(ID, edit, place, named("一"), 1, { revision, model: shop });
    await keep("1".repeat(36), inside);
    await keep("2".repeat(36), at("outside.kasasagi.json"));
    await keep("3".repeat(36), at("home/work/../../outside.kasasagi.json"));
    await keep("4".repeat(36), at("home/.secret/x.kasasagi.json"));
    await keep("5".repeat(36), at("home/work/x.txt"));
    await keep("6".repeat(36), at('home/gone/","base":/y.kasasagi.json'));
    await keep("7".repeat(36), at("home/new.kasasagi.json"), null);
    writeFileSync(file("8".repeat(36)), "{");
    writeFileSync(file("9".repeat(36)), JSON.stringify({ formatVersion: 2, place: inside }));
    const places = await Places.withHome(at("home"));
    app = createApp({ places, unsaved, token: "t", publicPort: 5178, log: (text) => logs.push(text) });
    const listed = (await call("GET", "../unsaved")).body.edits as Record<string, unknown>[];
    expect(listed.map((e) => [String(e.edit)[0], e.name, e.folder, e.missing]).sort()).toEqual([
      ["1", "x.kasasagi.json", "~/work", false],
      ["6", "y.kasasagi.json", '~/gone/","base":', true],
      ["7", "new.kasasagi.json", "~", true],
    ]);
    const idOf = (n: string) => listed.find((e) => String(e.edit)[0] === n)?.id;
    expect((await call("GET", `${idOf("6")}/model`)).body).toMatchObject({ gone: true, revision: null });
    expect((await call("GET", `${idOf("7")}/model`)).body).toMatchObject({ gone: false, revision: null });
    expect((await call("GET", `${idOf("1")}/model`)).body).toMatchObject({ gone: false, place: inside });
    // フォルダのない場所には、保存できない。作りもしない
    const body = { model: shop, baseRevision: null };
    expect((await call("PUT", `${idOf("6")}/model`, body)).status).toBe(422);
    expect(existsSync(at("home/gone"))).toBe(false);
    expect(logs).toEqual([]);
  });

  describe("フォルダがリンクに替わり、同じ画面の控えが、前と後の場所に分かれたとき", () => {
    const place = () => at("home/db/x.kasasagi.json");
    let places: Places;
    const start = async () => {
      places = await Places.withHome(at("home"));
      app = createApp({ places, unsaved: fresh(), token: "t", publicPort: 5178, log: () => {} });
      return reopen();
    };
    /** 開いているタブは、知らない番号だと言われると、場所から番号をもらい直す */
    const reopen = async () => (await places.open(place())).id;
    let clock = 0;
    /** 続けて書いても、どちらが新しいか分かるように、時刻を 1 分ずつ進める */
    const keep = async (id: string, name: string) => {
      const { status } = await call("PUT", `${id}/unsaved/${ONE}`, { model: named(name), ...sent });
      expect(status).toBe(200);
      const time = new Date(Date.now() - 3_600_000 + 60_000 * clock++);
      utimesSync(join(folder(), `${id}.${ONE}.json`), time, time);
    };
    const toLink = () => {
      renameSync(at("home/db"), at("home/db2"));
      symlinkSync(at("home/db2"), at("home/db"));
    };
    const toFolder = () => {
      unlinkSync(at("home/db"));
      renameSync(at("home/db2"), at("home/db"));
    };
    const listed = async () => (await call("GET", "../unsaved")).body.edits;
    const shown = async (id: string) => (await call("GET", `${id}/unsaved/${ONE}`)).body;
    /** 控えに残っている編集 */
    const left = () =>
      readdirSync(folder())
        .map((f) => JSON.parse(readFileSync(join(folder(), f), "utf8")).model.name)
        .sort();
    let old = "";
    beforeEach(async () => {
      mkdirSync(at("home/db"), { recursive: true });
      writeFileSync(place(), serializeModel(shop));
      old = await start();
      await keep(old, "編集1");
      toLink();
    });

    test.each(["保存", "戻す", "捨てる"])(
      "新しいほうを使い、もう片方は、消さずにあとで尋ねる: %s",
      async (how) => {
        const now = await start();
        expect(now).not.toBe(old);
        // 前の場所のものしかなければ、それを、今の番号で使える
        expect(await listed()).toMatchObject([{ id: now, edit: ONE }]);
        expect((await shown(now)).model.name).toBe("編集1");
        await keep(now, "編集2");
        expect(await listed()).toHaveLength(1);
        expect((await call("GET", `${now}/unsaved`)).body.edits).toHaveLength(1);
        const { version, model } = await shown(now);
        expect(model.name).toBe("編集2");
        const { revision } = (await call("GET", `${now}/model`)).body;
        const done = {
          保存: () => call("PUT", `${now}/model`, { model, baseRevision: revision, edit: ONE }),
          戻す: () => call("POST", `${now}/unsaved/${ONE}/take`, { as: TWO, version }),
          捨てる: () => call("DELETE", `${now}/unsaved/${ONE}`, { version }),
        }[how] as () => ReturnType<typeof call>;
        expect((await done()).status).toBe(200);
        await vi.waitFor(() => expect(left()).toEqual(how === "戻す" ? ["編集1", "編集2"] : ["編集1"]));
        expect((await shown(now)).model.name).toBe("編集1");
      },
    );

    test("元のフォルダに戻したあとで古いほうを捨てても、新しい編集は残る", async () => {
      const linked = await start();
      await listed();
      await keep(linked, "編集2");
      toFolder();
      expect(await reopen()).toBe(old);
      await keep(old, "編集3");
      const edits = await listed();
      expect(edits.map((e: { id: string }) => e.id)).toEqual([old, linked]);
      const { version, model } = await shown(linked);
      expect(model.name).toBe("編集2");
      await call("DELETE", `${linked}/unsaved/${ONE}`, { version });
      expect(left()).toEqual(["編集3"]);
      expect((await shown(old)).model.name).toBe("編集3");
    });

    test("もう一度リンクにしても、いちばん新しい編集を見せて、戻す", async () => {
      const linked = await start();
      await keep(linked, "編集2");
      toFolder();
      expect(await reopen()).toBe(old);
      await keep(old, "編集3");
      toLink();
      expect(await listed()).toMatchObject([{ id: linked, edit: ONE }]);
      const { version, model } = await shown(linked);
      expect(model.name).toBe("編集3");
      await call("POST", `${linked}/unsaved/${ONE}/take`, { as: TWO, version });
      expect(left()).toEqual(["編集2", "編集3"]);
      expect((await call("GET", `${linked}/unsaved/${TWO}`)).body.model.name).toBe("編集3");
      // 答えが届かず、もう一度頼まれても、できたと答え、もう片方には触らない
      const again = await call("POST", `${linked}/unsaved/${ONE}/take`, { as: TWO, version });
      expect(again.status).toBe(200);
      expect(left()).toEqual(["編集2", "編集3"]);
    });
  });

  test("残せない理由だけを返し、場所と中身を、答えにも記録にも出さない", async () => {
    failing.code = "ENOSPC";
    const { status, body } = await call("PUT", `${id}/unsaved/${ONE}`, { model: shop, ...sent });
    expect([status, body]).toEqual([422, { error: { key: "unsaved.full" }, code: "unsaved" }]);
    expect(logs).toEqual([]);
  });

  test("控えが遅くても、保存を待たせない", async () => {
    let free = () => {};
    const slow = new MemoryShelf();
    slow.write = () =>
      new Promise((done) => {
        free = done;
      });
    await open(new Unsaved(slow));
    const { revision } = (await call("GET", `${id}/model`)).body;
    const kept = call("PUT", `${id}/unsaved/${ONE}`, { model: shop, ...sent });
    await new Promise((r) => setTimeout(r, 50));
    const body = { model: named("一"), baseRevision: revision, edit: ONE };
    expect((await call("PUT", `${id}/model`, body)).status).toBe(200);
    free();
    expect((await kept).status).toBe(200);
  });
});
