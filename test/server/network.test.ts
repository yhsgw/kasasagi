// 通信するコードが、DB につなぐ所と、画面を出すサーバーのほかにないこと。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const src = join(import.meta.dirname, "../../src");
const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
const using = (pattern: RegExp) =>
  files.filter((f) => pattern.test(readFileSync(join(src, f), "utf8"))).sort();

test("通信の部品とライブラリを使うのは、決まったファイルだけ", () => {
  expect(using(/from "(?:node:)?(?:net|http|https|http2|tls|dns|dgram|inspector)(?:\/\w+)?"/)).toEqual([]);
  expect(using(/(?:from|import\() ?"(?:pg|mysql2)[/"]/)).toEqual([
    "server/import/mysql.ts",
    "server/import/postgresql.ts",
  ]);
  expect(using(/from "@hono\/node-server"/)).toEqual(["server/cli.ts"]);
  // 画面からの要求は、相対の場所だけ。CSP でも、ほかの宛先を断っている
  expect(using(/\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/)).toEqual(["web/api.ts"]);
});

test("DB につなぐ部品は、DB から読むときにだけ読み込む", () => {
  for (const f of files) {
    const text = readFileSync(join(src, f), "utf8");
    expect(text, f).not.toMatch(/^import (?!type).*"\.{1,2}\/(?:.*\/)?import\/(?:mysql|postgresql)\.ts"/m);
    expect(text, f).not.toMatch(/^import (?!type).*"\.\/(?:mysql|postgresql)\.ts"/m);
  }
});
