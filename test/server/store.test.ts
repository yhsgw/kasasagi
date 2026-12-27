// 保存の部品。元の権限を保つことと、まだないファイルを作るときに、ほかで作られたものを上書きしないこと。
import {
  chmodSync,
  chownSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const linking = vi.hoisted(() => ({ refuse: undefined as string | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    link: (from: string, to: string) =>
      linking.refuse
        ? Promise.reject(Object.assign(new Error(), { code: linking.refuse }))
        : real.link(from, to),
  };
});
const { ConflictError, ModelStore } = await import("../../src/server/store.ts");
const { FixedStore } = await import("../../src/server/folder.ts");

let dir: string;
const at = (name: string) => join(dir, name);
const modeOf = (path: string) => (statSync(path).mode & 0o777).toString(8);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kasasagi-store-"));
  linking.refuse = undefined;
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
