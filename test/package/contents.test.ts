// できた .tgz の中身。KASASAGI_TGZ に .tgz の場所を渡し、node --test で動かす。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const tgz = process.env.KASASAGI_TGZ as string;
const dir = mkdtempSync(join(tmpdir(), "contents-"));
execFileSync("tar", ["-xzf", tgz, "-C", dir]);
const root = join(dir, "package");
const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((f) => statSync(join(root, f)).isFile())
  .sort();
const text = (file: string) => readFileSync(join(root, file), "utf8");
const manifest = JSON.parse(text("package.json"));

test("入っているファイルは、決まったものだけ", () => {
  // 画面のファイルの名前には、中身から決まる文字が付く。中身を変えるたびに一覧を直さずに済むよう、読み替える
  const names = files.map((f) => f.replace(/^(web\/assets\/\w+)-[\w-]{8}\./, "$1-<hash>.")).sort();
  assert.deepEqual(names, [
    "LICENSE",
    "README.md",
    "THIRD-PARTY-LICENSES.md",
    "bin/kasasagi.js",
    "docs/agent-guide.md",
    "docs/en/agent-guide.md",
    "lib/catalog.mjs",
    "lib/catalog2.mjs",
    "lib/catalog3.mjs",
    "lib/catalog4.mjs",
    "lib/catalog5.mjs",
    "lib/cleanup.mjs",
    "lib/command.mjs",
    "lib/mysql.mjs",
    "lib/postgresql.mjs",
    "lib/rolldown-runtime.mjs",
    "lib/run-command.mjs",
    "lib/server.mjs",
    "lib/shared.mjs",
    "lib/sqlite-reader.mjs",
    "lib/sqlite.mjs",
    "lib/start.cjs",
    "package.json",
    "web/assets/index-<hash>.css",
    "web/assets/index-<hash>.js",
    "web/index.html",
  ]);
  const size = files.reduce((sum, f) => sum + statSync(join(root, f)).size, 0);
  assert.ok(size < 4_000_000, `大きすぎる: ${size}`);
});

test("package.json に、インストールのときに動くものと、依存がない", () => {
  assert.deepEqual(Object.keys(manifest).sort(), [
    "bin",
    "bugs",
    "description",
    "engines",
    "homepage",
    "keywords",
    "license",
    "name",
    "repository",
    "version",
  ]);
  assert.match(manifest.description, /^[\x20-\x7e]+$/);
  assert.deepEqual(manifest.bin, { kasasagi: "bin/kasasagi.js" });
});

test("作ったときの場所、利用者、日時、ソースの対応表が残っていない", () => {
  const bad =
    /\/work\/|\/tmp\/(?:home|kasasagi|npm)|\/home\/\w|\/Users\/\w|sourceMappingURL|^\s*\/\/(?:#region)? ?(?:\.\.?\/)*(?:node_modules|src)\/|\0(?:vite|rolldown)/m;
  const today = new Date().toISOString().slice(0, 10);
  for (const f of files) {
    const found = text(f).match(bad);
    assert.equal(found, null, `${f}: ${found?.[0]}`);
    assert.ok(!text(f).includes(today), `${f}: ${today}`);
    assert.ok(!f.endsWith(".map"));
  }
  // 持ち主は 0、日時は npm が決めた値
  const list = execFileSync("tar", ["--numeric-owner", "--utc", "-tvzf", tgz], { encoding: "utf8" });
  for (const line of list.trim().split("\n")) {
    assert.match(line, /^-rw[x-]r-[x-]r-[x-] 0\/0 +\d+ 1985-10-26 08:15 package\//);
  }
});

test("通信の部品を使うのは、サーバーと、DB につなぐファイルだけ", () => {
  const using = (pattern: RegExp) => files.filter((f) => f.startsWith("lib/") && pattern.test(text(f)));
  assert.deepEqual(using(/["'](?:node:)?(?:net|tls|dns|dgram|inspector)(?:\/promises)?["']/), [
    "lib/mysql.mjs",
    "lib/postgresql.mjs",
  ]);
  assert.deepEqual(using(/["']node:https?["']|["'](?:node:)?http2["']/), ["lib/server.mjs"]);
  assert.deepEqual(using(/(?<![.\w])fetch\(|new WebSocket\(/), []);
  // DB につなぐファイルは、使うときに読み込む
  assert.deepEqual(using(/^import .*"\.\/(?:mysql|postgresql)\.mjs"/m), []);
  // SQLite を読むプロセスは、ほかのファイルに頼らない
  const reader = [...text("lib/sqlite-reader.mjs").matchAll(/(?:from|import\(|require\()\s*"([^"]+)"/g)];
  assert.deepEqual(reader.map((m) => m[1]).sort(), ["node:fs", "node:sqlite"]);
});

test("bin が確かめる版と、engines が同じ", () => {
  assert.deepEqual(manifest.engines, { node: "^24.15.0 || ^26.0.0" });
  // bin の中身を、版だけを差し替えて動かす
  const accepts = (version: string) => {
    let started = false;
    const fake = { versions: { node: version }, argv: ["node", "kasasagi"], exitCode: 0 };
    const load = () => () => {
      started = true;
    };
    new Function("process", "console", "require", text("bin/kasasagi.js").replace(/^#!.*/, ""))(
      fake,
      { error: () => {}, log: () => {} },
      load,
    );
    assert.equal(fake.exitCode, started ? 0 : 2);
    return started;
  };
  const good = ["24.15.0", "24.24.0", "26.0.0", "26.15.1"];
  const wrong = ["0.10.48", "18.20.0", "22.24.0", "24.0.0", "24.14.9", "25.9.0", "27.0.0"];
  assert.deepEqual([...good, ...wrong].filter(accepts), good);
});

test("古い Node.js が読む bin には、新しい書き方がない", () => {
  const NEW_SYNTAX = /`|=>|\b(?:const|let|import|async|class)\b|\?\?|\?\./;
  // コマンドの名前の "import" を構文と取り違えないよう、文字列の中は見ない
  const codeOf = (source: string) => source.replace(/\/\/.*/g, "").replace(/"[^"\n]*"/g, '""');
  const bin = text("bin/kasasagi.js");
  assert.doesNotMatch(codeOf(bin), NEW_SYNTAX);
  // 文字列を除いても、構文は見つける
  for (const line of [
    'import("x");',
    'import x from "y";',
    "const a = 1;",
    "var f = () => 1;",
    "var a = b?.c;",
  ])
    assert.match(codeOf(`${bin}\n${line}`), NEW_SYNTAX, line);
});

test("ライセンスの一覧に、画面とサーバーの両方のライブラリがある", () => {
  const listed = [...text("THIRD-PARTY-LICENSES.md").matchAll(/^## (\S+) \S+\(([\w.-]+)\)$/gm)];
  const names = listed.map((m) => m[1]);
  for (const name of ["react", "@xyflow/react", "hono", "pg", "mysql2", "zod"])
    assert.ok(names.includes(name), name);
  const kinds = new Set(listed.map((m) => m[2]));
  assert.deepEqual([...kinds].sort(), ["Apache-2.0", "BSD-3-Clause", "ISC", "MIT"]);
});

test("README のリンクと画像は、npm のページでも切れない、この版のタグの URL になっている", () => {
  const links = [...text("README.md").matchAll(/\]\(([^)\s]+)\)/g)].map(([, to]) => to as string);
  const own = links.filter((to) => !to.startsWith("#") && to.includes(`/v${manifest.version}/`));
  assert.ok(own.some((to) => to.endsWith("/docs/en/images/diagram.png") && to.includes("/raw/")));
  assert.ok(own.some((to) => to.endsWith("/docs/en/usage.md") && to.includes("/blob/")));
  // 英語の README の先頭から、同じ版の日本語へ進める
  assert.equal(own[0], `https://github.com/yhsgw/kasasagi/blob/v${manifest.version}/README.ja.md`);
  assert.deepEqual(
    links.filter((to) => !/^(https:\/\/|#)/.test(to)),
    [],
  );
});
