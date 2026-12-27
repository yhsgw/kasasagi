// 開いたフォルダを直接指す方法がない OS(macOS)での、フォルダの確かめ方。
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  readlink: () => Promise.reject(new Error("/proc はない")),
}));
const { FixedStore, inFolder } = await import("../../src/server/folder.ts");

let dir: string;
const at = (name: string) => join(dir, name);
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "kasasagi-folder-")));
  for (const name of ["in/deep", "out/deep"]) mkdirSync(at(name), { recursive: true });
  writeFileSync(at("in/deep/x"), "中");
  writeFileSync(at("out/deep/x"), "外");
});
afterEach(() => rmSync(dir, { recursive: true }));

test("読み書きでき、一時ファイルを残さない", async () => {
  const store = new FixedStore(at("in/deep/x"));
  const found = await store.read();
  expect(found?.text).toBe("中");
  await store.write("新しい中", found?.revision ?? null);
  expect((await store.read())?.text).toBe("新しい中");
  expect(readdirSync(at("in/deep"))).toEqual(["x"]);
});

test("途中のフォルダをリンクに替えられたら、使う前にも、使っている間でも断る", async () => {
  const store = new FixedStore(at("in/deep/x"));
  const swap = () => {
    renameSync(at("in"), at("moved"));
    symlinkSync(at("out"), at("in"));
  };
  await expect(inFolder(at("in/deep"), async () => swap())).rejects.toThrow("置き換えられています");
  await expect(store.read()).rejects.toThrow("置き換えられています");
  await expect(store.write("x", null)).rejects.toThrow("置き換えられています");
  expect(readdirSync(at("out/deep"))).toEqual(["x"]);
  expect(existsSync(at("moved/deep/x"))).toBe(true);
});
