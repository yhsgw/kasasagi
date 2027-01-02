// 取り込めなかった定義の記録: モデルの保存と一緒に書く、印を付ける、途中の失敗。
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { type NotImportedItem, serializeNotImported } from "../../src/core/not-imported.ts";
import { message, TextError } from "../../src/i18n/message.ts";
import { type SaveChange, saveWith } from "../../src/server/not-imported.ts";
import { ConflictError, ModelStore } from "../../src/server/store.ts";
import { openApp } from "./opened.ts";

const TOKEN = "t".repeat(43);
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "not-imported-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

const modelOf = (...names: string[]): Model => ({
  ...emptyModel("shop"),
  tables: names.map((name) => ({ name, columns: [{ name: "id", type: "integer" }] })),
});
const item = (name: string, table?: string, more: Partial<NotImportedItem> = {}): NotImportedItem => ({
  id: `note:check:${name}`,
  code: "check",
  name,
  ...(table === undefined ? {} : { table }),
  details: [`CHECK (${name})`],
  ...more,
});
const [a, b] = [item("orders.a", "orders"), item("customers.b", "customers")];
const textOf = (...notImported: NotImportedItem[]) =>
  serializeNotImported({ formatVersion: 1, database: "postgresql", notImported });
const change = (more: Partial<SaveChange> = {}): SaveChange => ({ renamed: [], fresh: false, ...more });
const setOf = (items: NotImportedItem[], known: string[] = []) => ({
  set: { database: "postgresql" as const, known, items },
});

const file = () => join(dir, "shop.kasasagi.json");
const record = () => join(dir, "shop.kasasagi-not-imported.json");
const items = () => JSON.parse(readFileSync(record(), "utf8")).notImported as NotImportedItem[];

describe("モデルの保存と一緒に書く", () => {
  const save = async (
    model: Model,
    c: SaveChange,
    stores = { model: new ModelStore(file()), record: new ModelStore(record()) },
    base?: string | null,
  ) => {
    const told: unknown[] = [];
    const revision = base === undefined ? await stores.model.revision() : base;
    const at = async () => stores.record;
    const saved = await saveWith(stores.model, at, c, serializeModel(model), revision, (t) => told.push(t));
    return { ...saved, told };
  };

  test("取り込みの分を書き、次の取り込みでは置き換える。中身の同じものの印は残す", async () => {
    await save(modelOf("orders", "customers"), change(setOf([a, b])));
    expect(items()).toEqual([b, a]);
    writeFileSync(record(), textOf({ ...a, handled: true, memo: "済" }, { ...b, handled: true }));
    const changed = { ...b, details: ["CHECK (changed)"] };
    await save(modelOf("orders"), change(setOf([a, changed], [a.id, b.id])));
    expect(items()).toEqual([changed, { ...a, handled: true, memo: "済" }]);
    await save(modelOf("orders"), change(setOf([], [a.id, b.id])));
    expect(items()).toEqual([]);
  });

  test("取り込めなかったものがなければ、作らない", async () => {
    await save(modelOf("orders"), change(setOf([])));
    await save(modelOf("sales"), change({ renamed: [["orders", "sales"]] }));
    expect(existsSync(record())).toBe(false);
  });

  test("改名に付いていく。入れ替えても取り違えない", async () => {
    await save(modelOf("orders", "customers"), change(setOf([a, b])));
    const renamed: [string, string][] = [
      ["orders", "customers"],
      ["customers", "orders"],
    ];
    await save(modelOf("customers", "orders"), change({ renamed }));
    expect(items().map((i) => [i.name, i.table])).toEqual([
      ["customers.b", "orders"],
      ["orders.a", "customers"],
    ]);
  });

  test("ほかで足されたものは消さず、改名にも付いていかせる", async () => {
    writeFileSync(record(), textOf(a, b));
    const more = setOf([item("orders.c", "sales")], [a.id]);
    await save(modelOf("orders"), change({ renamed: [["customers", "clients"]], ...more }));
    expect(items()).toEqual([{ ...b, table: "clients" }, item("orders.c", "sales")]);
  });

  test("中身が変わらなければ、手で直した書き方のまま触らない", async () => {
    const text = JSON.stringify({ formatVersion: 1, database: "postgresql", notImported: [a] });
    writeFileSync(record(), text);
    await save(modelOf("orders"), change(setOf([a], [a.id])));
    expect(readFileSync(record(), "utf8")).toBe(text);
  });

  test.each([
    ["壊れている", "{", "DUMMY"],
    ["新しい版の", '{"formatVersion": 2}', "DUMMY"],
  ])("%s記録は書き換えず、モデルだけを保存して、そう伝える", async (_, text) => {
    writeFileSync(record(), text);
    expect(await save(modelOf("orders"), change(setOf([a])))).toMatchObject({ unread: true });
    expect(readFileSync(record(), "utf8")).toBe(text);
    expect(existsSync(file())).toBe(true);
  });

  test("別名で保存する先に、前の記録があれば断る。モデルも作らない", async () => {
    writeFileSync(record(), textOf(a));
    await expect(save(modelOf("orders"), change({ fresh: true, ...setOf([b]) }))).rejects.toThrow(
      "shop.kasasagi-not-imported.json",
    );
    expect(existsSync(file())).toBe(false);
    expect(items()).toEqual([a]);
  });

  test("別名で保存する元の記録が空なら、先にも空の記録を作る。元になければ作らない", async () => {
    await save(modelOf("orders"), change({ fresh: true, ...setOf([]) }));
    expect(items()).toEqual([]);
    rmSync(file());
    rmSync(record());
    await save(modelOf("orders"), change({ fresh: true }));
    expect(existsSync(record())).toBe(false);
  });

  test("先の記録が使えないリンクなら、その理由で断る", async () => {
    const broken = async () => {
      throw new TextError(message("server.linkMissing", { file: "shop.kasasagi-not-imported.json" }));
    };
    await expect(
      saveWith(new ModelStore(file()), broken, change({ fresh: true }), "{}", null, () => {}),
    ).rejects.toThrow("リンクの先のファイルがありません: shop.kasasagi-not-imported.json");
    expect(existsSync(file())).toBe(false);
  });

  test("モデルがほかで変わっていれば、どちらも書かない", async () => {
    writeFileSync(file(), serializeModel(modelOf("orders")));
    await expect(save(modelOf("x"), change(setOf([a])), undefined, null)).rejects.toThrow(ConflictError);
    expect(existsSync(record())).toBe(false);
  });

  class Failing extends ModelStore {
    readonly work: (write: () => Promise<string>) => Promise<string>;
    constructor(path: string, work: (write: () => Promise<string>) => Promise<string>) {
      super(path);
      this.work = work;
    }
    override write(text: string, base: string | null): Promise<string> {
      return this.work(() => super.write(text, base));
    }
  }
  const full = () => Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" }));

  test("モデルを書けなければ、記録を前の内容に戻す。なかったなら消す", async () => {
    const broken = new Failing(file(), full);
    const stores = { model: broken, record: new ModelStore(record()) };
    await expect(save(modelOf("orders"), change(setOf([a])), stores)).rejects.toThrow("full");
    expect(existsSync(record())).toBe(false);
    const before = `\ufeff${textOf(a)}  \n`;
    writeFileSync(record(), before);
    await expect(save(modelOf("orders"), change(setOf([b], [a.id])), stores)).rejects.toThrow("full");
    expect(readFileSync(record(), "utf8")).toBe(before);
  });

  test("記録を書いてからモデルを書く。記録を書けなければ、モデルも書かない", async () => {
    const order: string[] = [];
    const logged = (name: string, path: string) =>
      new Failing(path, (write) => {
        order.push(name);
        return write();
      });
    await save(modelOf("orders"), change(setOf([a])), {
      model: logged("model", file()),
      record: logged("record", record()),
    });
    expect(order).toEqual(["record", "model"]);
    const before = readFileSync(file(), "utf8");
    const stores = { model: new ModelStore(file()), record: new Failing(record(), full) };
    await expect(save(modelOf("x"), change(setOf([b])), stores)).rejects.toThrow("記録");
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  test("定義が減る保存では、モデルを書き終えるまで減らさない。途中で止まっても、知らせる側になる", async () => {
    writeFileSync(record(), textOf(a, { ...b, handled: true }));
    const seen: string[][] = [];
    const model = new Failing(file(), (write) => {
      seen.push(items().map((i) => i.name));
      return write();
    });
    const c = item("orders.c", "orders");
    await save(modelOf("orders"), change(setOf([c], [a.id, b.id])), {
      model,
      record: new ModelStore(record()),
    });
    expect(seen).toEqual([["customers.b", "orders.a", "orders.c"]]);
    expect(items()).toEqual([c]);
  });

  test("減らす前に、ほかで印が付いても失わない。減らせなければ、多いまま残し、保存は終える", async () => {
    writeFileSync(record(), textOf(a, b));
    const marking = new Failing(file(), (write) => {
      writeFileSync(record(), textOf(a, { ...b, handled: true }));
      return write();
    });
    const less = change(setOf([b], [a.id, b.id]));
    await save(modelOf("orders"), less, { model: marking, record: new ModelStore(record()) });
    expect(items()).toEqual([{ ...b, handled: true }]);

    writeFileSync(record(), textOf(a, b));
    const stuck = { model: new ModelStore(file()), record: new Failing(record(), full) };
    const { told } = await save(modelOf("sales"), less, stuck);
    expect(readFileSync(file(), "utf8")).toBe(serializeModel(modelOf("sales")));
    expect(JSON.stringify(told)).toContain("server.notImportedMore");
    expect(items()).toEqual([b, a]);
  });

  test("記録を戻せなければ、そのことを伝える", async () => {
    let times = 0;
    const once = new Failing(record(), (write) => (times++ === 0 ? write() : full()));
    writeFileSync(record(), textOf(a));
    const model = new Failing(file(), full);
    const told: unknown[] = [];
    const at = async () => once;
    await expect(
      saveWith(model, at, change(setOf([b], [a.id])), "{}", null, (t) => told.push(t)),
    ).rejects.toThrow("full");
    expect(JSON.stringify(told)).toContain("server.notImportedLeft");
  });

  test("書く間にほかで記録が変わったら、読み直して当て直す", async () => {
    writeFileSync(record(), textOf(a));
    let times = 0;
    const racing = new Failing(record(), (write) => {
      if (times++ === 0) writeFileSync(record(), textOf({ ...a, handled: true }, b));
      return write();
    });
    const stores = { model: new ModelStore(file()), record: racing };
    await save(modelOf("sales"), change({ renamed: [["orders", "sales"]] }), stores);
    expect(items()).toEqual([b, { ...a, table: "sales", handled: true }]);
  });

  test("続けて保存しても、改名を 2 回当てない", async () => {
    writeFileSync(record(), textOf(a, b));
    const stores = { model: new ModelStore(file()), record: new ModelStore(record()) };
    const swap = change({
      renamed: [
        ["orders", "customers"],
        ["customers", "orders"],
      ],
    });
    const text = serializeModel(modelOf("customers", "orders"));
    const at = async () => stores.record;
    const both = [1, 2].map(() => saveWith(stores.model, at, swap, text, null, () => {}));
    const done = await Promise.allSettled(both);
    expect(done.map((d) => d.status)).toEqual(["fulfilled", "rejected"]);
    expect(items().map((i) => i.table)).toEqual(["orders", "customers"]);
  });
});

describe("API", () => {
  const open = async () => {
    const { app, id } = await openApp(file(), { token: TOKEN, publicPort: 5177 });
    return async (method: string, path: string, body?: unknown) => {
      const res = await app.request(`http://127.0.0.1:5177/api/models/${id}/${path}`, {
        method,
        headers: {
          host: "127.0.0.1:5177",
          origin: "http://127.0.0.1:5177",
          "x-kasasagi-token": TOKEN,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: await res.json() };
    };
  };

  test("ないとき、あるとき、読めないときを分ける", async () => {
    const call = await open();
    const fileName = "shop.kasasagi-not-imported.json";
    expect((await call("GET", "not-imported")).body).toEqual({ fileName, revision: null, found: null });
    writeFileSync(record(), textOf(a));
    expect((await call("GET", "not-imported")).body).toMatchObject({ found: { notImported: [a] } });
    writeFileSync(record(), '{"DUMMY');
    const { body } = await call("GET", "not-imported");
    expect(body.found).toEqual({ problem: "broken", position: { line: 1, column: 8 } });
    expect(JSON.stringify(body)).not.toContain("DUMMY");
  });

  test("対応済みにし、戻す。メモは残る", async () => {
    writeFileSync(record(), textOf({ ...a, memo: "メモ" }, b));
    const call = await open();
    let { revision: baseRevision } = (await call("GET", "not-imported")).body;
    ({ revision: baseRevision } = (
      await call("PUT", "not-imported", { baseRevision, id: a.id, handled: true })
    ).body);
    expect(items()).toEqual([b, { ...a, handled: true, memo: "メモ" }]);
    const old = await call("PUT", "not-imported", { baseRevision: "x", id: b.id, handled: true });
    expect(old.status).toBe(409);
    await call("PUT", "not-imported", { baseRevision, id: a.id, handled: false });
    expect(items()).toEqual([b, { ...a, memo: "メモ" }]);
  });

  test("記録から消せるのは、保存したモデルにないテーブルのものだけ", async () => {
    writeFileSync(file(), serializeModel(modelOf("orders")));
    const loose = item("f");
    writeFileSync(record(), textOf(a, b, loose));
    const call = await open();
    const { revision: baseRevision } = (await call("GET", "not-imported")).body;
    const forget = [a.id, b.id, loose.id];
    expect((await call("PUT", "not-imported", { baseRevision, forget })).status).toBe(200);
    expect(items()).toEqual([loose, a]);
  });

  test("今の DB に合わせる。記録がなければ作る", async () => {
    const call = await open();
    const made = await call("PUT", "not-imported", { baseRevision: null, ...setOf([a]) });
    expect(made).toMatchObject({ status: 200, body: { found: { notImported: [a] } } });
    expect(items()).toEqual([a]);
  });

  test("壊れた記録と、形の違う要求では、何も書かない", async () => {
    const call = await open();
    const odd = { database: "postgresql", known: [], items: [{ ...a, extra: 1 }] };
    for (const body of [{}, { baseRevision: null, set: odd }, { baseRevision: null, id: 1, handled: true }])
      expect((await call("PUT", "not-imported", body)).status).toBe(400);
    const save = { model: modelOf("orders"), baseRevision: null, notImported: { renamed: [], set: odd } };
    expect((await call("PUT", "model", save)).status).toBe(400);
    expect(existsSync(record()) || existsSync(file())).toBe(false);
    writeFileSync(record(), "{");
    const { revision: baseRevision } = (await call("GET", "not-imported")).body;
    const refused = await call("PUT", "not-imported", { baseRevision, ...setOf([a]) });
    expect(refused).toMatchObject({ status: 422, body: { code: "record" } });
    expect(readFileSync(record(), "utf8")).toBe("{");
  });

  test("リンクから開いたモデルでは、先のファイルの隣に書く", async () => {
    mkdirSync(join(dir, "real"));
    const real = join(dir, "real", "x.kasasagi.json");
    writeFileSync(real, serializeModel(modelOf("orders")));
    symlinkSync(real, file());
    const call = await open();
    await call("PUT", "not-imported", { baseRevision: null, ...setOf([a]) });
    expect(existsSync(record())).toBe(false);
    expect(existsSync(join(dir, "real", "x.kasasagi-not-imported.json"))).toBe(true);
  });

  test("添えるものがなければ、記録には触らない", async () => {
    writeFileSync(record(), "{");
    const spy = vi.spyOn(console, "error");
    const call = await open();
    const saved = await call("PUT", "model", { model: modelOf("orders"), baseRevision: null });
    expect(saved.body).toEqual({ revision: expect.any(String) });
    expect(readFileSync(record(), "utf8")).toBe("{");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
