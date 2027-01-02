// 保存の部品。元の権限を保つことと、まだないファイルを作るときに、ほかで作られたものを上書きしないこと。
import { spawn } from "node:child_process";
import {
  chmodSync,
  chownSync,
  constants,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const linking = vi.hoisted(() => ({ refuse: undefined as string | undefined }));
/** 保存が、待たずに続けて行う操作のあいだに、ほかのプログラムがすること。1 回だけ動かす */
const between = vi.hoisted(() => ({
  beforeLink: undefined as (() => void) | undefined,
  beforeRename: undefined as (() => void) | undefined,
  afterRename: undefined as (() => void) | undefined,
}));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const once = (when: keyof typeof between) => {
    const act = between[when];
    between[when] = undefined;
    act?.();
  };
  return {
    ...real,
    linkSync: (from: string, to: string) => {
      once("beforeLink");
      if (linking.refuse) throw Object.assign(new Error(), { code: linking.refuse });
      real.linkSync(from, to);
    },
    renameSync: (from: string, to: string) => {
      once("beforeRename");
      real.renameSync(from, to);
      once("afterRename");
    },
  };
});
/** 待つ open に渡された、開き方 */
const opened = vi.hoisted((): unknown[] => []);
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: (...args: Parameters<typeof real.open>) => {
      opened.push(args[1]);
      return real.open(...args);
    },
    link: (from: string, to: string) =>
      linking.refuse
        ? Promise.reject(Object.assign(new Error(), { code: linking.refuse }))
        : real.link(from, to),
  };
});
const { ConflictError, ModelStore } = await import("../../src/server/store.ts");
const { FixedStore } = await import("../../src/server/folder.ts");
const { Recent } = await import("../../src/server/recent.ts");

let dir: string;
const at = (name: string) => join(dir, name);
const modeOf = (path: string) => (statSync(path).mode & 0o777).toString(8);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kasasagi-store-"));
  linking.refuse = undefined;
  Object.assign(between, { beforeLink: undefined, beforeRename: undefined, afterRename: undefined });
  opened.length = 0;
});
afterEach(() => rmSync(dir, { recursive: true }));

test.each([0o664, 0o600, 0o666, 0o640, 0o444])("権限 %o のファイルを保存しても、変わらない", async (mode) => {
  const umask = process.umask();
  expect(umask & 0o022).toBe(0o022);
  writeFileSync(at("x"), "a");
  chmodSync(at("x"), mode);
  for (const store of [new ModelStore(at("x")), new FixedStore(at("x"))]) {
    const base = (await store.read())?.revision ?? null;
    await store.write(`${base}`, base);
    expect(modeOf(at("x"))).toBe(mode.toString(8));
  }
  expect(readdirSync(dir)).toEqual(["x"]);
});

test.runIf(process.getuid?.() === 0)("グループを引き継ぐ", async () => {
  writeFileSync(at("x"), "a");
  chownSync(at("x"), 0, 1234);
  const store = new ModelStore(at("x"));
  await store.write("b", (await store.read())?.revision ?? null);
  expect(statSync(at("x")).gid).toBe(1234);
});

test.each([
  ["普通のディスク", undefined],
  ["ハードリンクを使えないディスク", "EPERM"],
])(
  "%s で、2 つの起動が同じ新しい名前を同時に作っても、片方だけが成功し、上書きしない",
  async (_title, refuse) => {
    linking.refuse = refuse;
    for (let i = 0; i < 40; i++) {
      const path = at(`n${i}`);
      const texts = ["一", "二", "三"];
      const results = await Promise.allSettled(texts.map((t) => new FixedStore(path).write(t, null)));
      const won = results.flatMap((r, n) => (r.status === "fulfilled" ? [texts[n]] : []));
      expect(won).toEqual([readFileSync(path, "utf8")]);
      for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(ConflictError);
    }
    expect(readdirSync(dir)).toHaveLength(40);
    expect(modeOf(at("n0"))).toBe("644");
  },
);

// 待つ open の途中で止める合図が来ると、片付けたあとにファイルができる。いつ来るかは決められないので、使わないことを確かめる
test("新しいファイルを、待つ open では作らない", async () => {
  for (const refuse of [undefined, "EPERM"]) {
    linking.refuse = refuse;
    const store = new ModelStore(at(`x${refuse}`));
    await store.write("b", await store.write("a", null));
  }
  await new Recent(at("recent.json")).add("/a");
  expect(readdirSync(dir).sort()).toEqual(["recent.json", "xEPERM", "xundefined"]);
  expect(opened).toHaveLength(5);
  for (const flags of opened) {
    expect(flags).toBeTypeOf("number");
    expect((flags as number) & constants.O_CREAT).toBe(0);
  }
});

test("最近使ったファイルの記録も、一時ファイルができた直後に止められたら、残さない", async () => {
  const src = (name: string) => JSON.stringify(new URL(`../../src/server/${name}.ts`, import.meta.url).href);
  const script = `
    import fsp from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    const { open } = fsp;
    fsp.open = async (...args) => {
      await open(...args);
      return new Promise(() => setInterval(() => undefined, 1000));
    };
    syncBuiltinESMExports();
    const { cleanOnSignal } = await import(${src("cleanup")});
    const { Recent } = await import(${src("recent")});
    cleanOnSignal();
    void new Recent(${JSON.stringify(at("recent.json"))}).add("/a");`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
  const ended = new Promise((done) => child.on("close", (_code, by) => done(by)));
  try {
    await vi.waitUntil(() => readdirSync(dir).length === 1, { timeout: 20_000, interval: 5 });
    child.kill("SIGINT");
    expect(await ended).toBe("SIGINT");
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    child.kill("SIGKILL");
  }
});

describe("保存とほぼ同時に、ほかのプログラムが書いても、その内容を失わない", () => {
  const inPlace = () => writeFileSync(at("x"), "ほか");
  const replacing = () => {
    writeFileSync(at("other"), "ほか");
    renameSync(at("other"), at("x"));
  };
  const ways = { その場で書く: inPlace, 置き換える: replacing, 消す: () => rmSync(at("x")) };
  const stores = { ModelStore, FixedStore };
  const names = (...more: string[]) => ["x", ...more].sort();
  beforeEach(() => writeFileSync(at("x"), "元"));
  const save = async (store: InstanceType<typeof ModelStore>) =>
    store.write("こちら", (await store.read())?.revision ?? null);

  for (const [name, Store] of Object.entries(stores))
    for (const refuse of [undefined, "EPERM"])
      for (const [way, act] of Object.entries(ways))
        test(`${name}、ハードリンク ${refuse ?? "あり"}: 新しい中身を用意している間に${way}`, async () => {
          linking.refuse = refuse;
          const store = new Store(at("x"));
          // 今の内容を確かめたあと、一時ファイルを用意する前に呼ばれる
          Object.assign(store, {
            target: async (path: string) => {
              act();
              return path;
            },
          });
          await expect(save(store)).rejects.toBeInstanceOf(ConflictError);
          if (way === "消す") expect(readdirSync(dir)).toEqual([]);
          else {
            expect(readFileSync(at("x"), "utf8")).toBe("ほか");
            expect(readdirSync(dir)).toEqual(names());
          }
        });

  test.each([
    ["リンクを残す直前に、その場で書く", "beforeLink", inPlace],
    ["リンクを残す直前に、置き換える", "beforeLink", replacing],
    ["置き換える直前に、その場で書く", "beforeRename", inPlace],
    ["置き換える直前に、書くために空にする", "beforeRename", () => writeFileSync(at("x"), "")],
  ] as const)("%s", async (_title, when, act) => {
    let expected = { ino: 0, text: "" };
    between[when] = () => {
      act();
      expected = { ino: statSync(at("x")).ino, text: readFileSync(at("x"), "utf8") };
    };
    await expect(save(new FixedStore(at("x")))).rejects.toBeInstanceOf(ConflictError);
    // 書いている途中のプログラムが続きを書けるよう、中身の写しではなく、そのファイルに戻す
    expect(statSync(at("x")).ino).toBe(expected.ino);
    expect(readFileSync(at("x"), "utf8")).toBe(expected.text);
    expect(readdirSync(dir)).toEqual(names());
  });

  test("戻す前に、もう一度ほかで書き換えられたら、新しいほうを残す", async () => {
    between.beforeRename = inPlace;
    between.afterRename = () => writeFileSync(at("x"), "もっと新しい");
    await expect(save(new FixedStore(at("x")))).rejects.toBeInstanceOf(ConflictError);
    expect(readFileSync(at("x"), "utf8")).toBe("もっと新しい");
    expect(readdirSync(dir)).toEqual(names());
  });

  test("戻せなければ、ほかの内容の入ったファイルを消さずに残す", async () => {
    between.beforeRename = inPlace;
    between.afterRename = () => {
      between.beforeRename = () => {
        throw Object.assign(new Error(), { code: "EIO" });
      };
    };
    await expect(save(new FixedStore(at("x")))).rejects.toMatchObject({ code: "EIO" });
    const [kept, ...rest] = readdirSync(dir).filter((name) => name !== "x");
    expect(rest).toEqual([]);
    expect(readFileSync(at(kept as string), "utf8")).toBe("ほか");
  });

  test("リンクに差し替えられたら、先のファイルを読まずに断る", async () => {
    writeFileSync(at("secret"), "元");
    between.beforeLink = () => {
      rmSync(at("x"));
      symlinkSync(at("secret"), at("x"));
    };
    await expect(save(new FixedStore(at("x")))).rejects.toBeInstanceOf(ConflictError);
    expect(readFileSync(at("secret"), "utf8")).toBe("元");
    expect(readdirSync(dir)).toEqual(names("secret"));
  });

  test.each(["EPERM", "ENOTSUP", "EMLINK"])("ハードリンクを使えなくても(%s)、保存できる", async (code) => {
    linking.refuse = code;
    await save(new FixedStore(at("x")));
    expect(readFileSync(at("x"), "utf8")).toBe("こちら");
    expect(readdirSync(dir)).toEqual(names());
  });

  test("保存できたら、リンクは残らない", async () => {
    await save(new FixedStore(at("x")));
    expect(statSync(at("x")).nlink).toBe(1);
    expect(readdirSync(dir)).toEqual(names());
  });
});
