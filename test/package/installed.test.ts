// パッケージを入れて動かす。Linux では通信できないコンテナの中、macOS では CI の環境で、KASASAGI_TGZ に .tgz の場所を渡し、node --test で動かす。
// 入れる場所と呼び方を変えながら、画面の起動、保存、SQLite の読み取り、コマンドを確かめる。
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";

const tgz = process.env.KASASAGI_TGZ as string;
const example = readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8");
const recorder = new URL("./record.mjs", import.meta.url).href;
const lite = JSON.stringify({
  format: "kasasagi",
  formatVersion: 2,
  name: "lite",
  database: "sqlite",
  tables: [],
  relations: [],
});
const SQL = "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL);";

const root = realpathSync(mkdtempSync(join(tmpdir(), "installed-")));
const at = (...path: string[]) => join(root, ...path);
const env: Record<string, string | undefined> = {
  PATH: process.env.PATH,
  HOME: at("home"),
  // 期待値は日本語
  KASASAGI_LANG: "ja",
  npm_config_cache: at("npm の キャッシュ"),
};
after(() => rmSync(root, { recursive: true, force: true }));

const npm = (cwd: string, ...args: string[]) => {
  mkdirSync(cwd, { recursive: true });
  execFileSync("npm", [...args, "--offline", "--no-audit", "--no-fund"], { cwd, env, stdio: "pipe" });
};

/** 入れ方と、できたコマンドの場所 */
const places: Record<string, () => string> = {
  空白と日本語を含むフォルダ: () => {
    npm(at("空の フォルダ"), "install", tgz);
    return at("空の フォルダ/node_modules/.bin/kasasagi");
  },
  "-g で入れた場所": () => {
    npm(at("g"), "install", "-g", "--prefix", at("全体 の場所"), tgz);
    return at("全体 の場所/bin/kasasagi");
  },
  "npx のキャッシュ": () => {
    mkdirSync(at("npx"));
    const args = ["--yes", "--offline", `--package=${tgz}`, "--", "kasasagi", "--version"];
    assert.match(execFileSync("npx", args, { cwd: at("npx"), env, encoding: "utf8" }), /^\d+\.\d+\.\d+\n$/);
    // npx が動かしたものを、そのまま使う。毎回 npx を通すと、npm の起動を待つ時間が長い
    const cache = join(env.npm_config_cache as string, "_npx");
    const [folder, ...others] = readdirSync(cache);
    assert.deepEqual(others, []);
    return join(cache, folder as string, "node_modules/.bin/kasasagi");
  },
  "npm link で張ったリンク": () => {
    mkdirSync(at("展開した 場所"));
    execFileSync("tar", ["-xzf", tgz, "-C", at("展開した 場所")]);
    // 入れる先は、環境変数で渡す。--prefix では、リンクする元のフォルダも変わってしまう
    env.npm_config_prefix = at("リンク");
    npm(at("展開した 場所/package"), "link");
    return at("リンク/bin/kasasagi");
  },
};

for (const [title, install] of Object.entries(places)) {
  describe(title, () => {
    let bin: string;
    const work = at("work", title);
    const record = join(work, "record");
    const recorded = () =>
      (existsSync(record) ? readFileSync(record, "utf8").trim().split("\n") : [])
        .filter(Boolean)
        .map((line) => JSON.parse(line) as [string, unknown]);
    const watched = () => ({
      ...env,
      TMPDIR: join(work, "tmp"),
      NODE_OPTIONS: `--import=${recorder}`,
      KASASAGI_RECORD: record,
    });
    before(() => {
      for (const d of ["home", "real tmp"]) mkdirSync(join(work, d), { recursive: true });
      // macOS の一時フォルダのように、途中にリンクがある形にする
      symlinkSync(join(work, "real tmp"), join(work, "tmp"));
      writeFileSync(join(work, "shop.kasasagi.json"), example);
      writeFileSync(join(work, "lite.kasasagi.json"), lite);
      writeFileSync(join(work, "x.sql"), SQL);
      const db = new DatabaseSync(join(work, "x.db"));
      db.exec(SQL);
      db.close();
      bin = install();
    });
    const everything = () => readdirSync(work, { recursive: true, encoding: "utf8" }).sort();
    /** 前からあったものと、この検査の記録を除いた、増えたファイル */
    const added = (before: string[]) => everything().filter((f) => !before.includes(f) && f !== "record");
    const run = (...args: string[]) => {
      const { status, stdout, stderr } = spawnSync(bin, args, {
        cwd: work,
        env: watched(),
        encoding: "utf8",
      });
      return { status, stdout, stderr };
    };

    test("--version、--help、コマンドの入り口", () => {
      const { version } = JSON.parse(
        execFileSync("tar", ["-xzOf", tgz, "package/package.json"], { encoding: "utf8" }),
      );
      assert.deepEqual(run("--version"), { status: 0, stdout: `${version}\n`, stderr: "" });
      assert.match(run("--help").stdout, /使い方: kasasagi \[/);
      assert.match(run("compare", "--help").stdout, /^ {2}kasasagi compare/m);
      // 訳のファイルが、どちらの言語も入っている
      assert.match(run("--help", "--lang", "en").stdout, /^Usage: kasasagi \[/);
      assert.match(run("compare", "--help", "--lang", "en").stdout, /^ {2}kasasagi compare/m);
      assert.equal(run("check", "shop.kasasagi.json").status, 0);
      assert.match(run("ddl", "shop.kasasagi.json").stdout, /CREATE TABLE/i);
      assert.equal(run("compare", "shop.kasasagi.json", "--with", "shop.kasasagi.json").status, 0);
      assert.equal(run("format", "shop.kasasagi.json", "--check").status, 0);
      const part = run("show", "shop.kasasagi.json", "--table", "orders", "--around", "1");
      assert.equal(part.status, 0, part.stderr);
      const known = new Set(example.split("\n"));
      const shown = part.stdout.split("\n").filter((line) => line.startsWith(" "));
      assert.ok(shown.length > 20);
      assert.deepEqual(
        shown.filter((line) => !known.has(line)),
        [],
      );
      // 手引きは、文書と同じ。同じ名前のフォルダは、./ を付ければ画面で開くものになる
      for (const [language, file] of [
        ["ja", "docs/agent-guide.md"],
        ["en", "docs/en/agent-guide.md"],
      ] as const) {
        const [title, , , , ...body] = readFileSync(file, "utf8").split("\n");
        const stdout = [title, "", ...body].join("\n");
        assert.deepEqual(run("guide", "--lang", language), { status: 0, stdout, stderr: "" });
      }
      const folder = run("./guide");
      assert.equal(folder.status, 2);
      assert.match(folder.stderr, /フォルダがありません: \.\/guide/);
      // DB につながらないときも、2 で終わる
      const refused = run("alter", "shop.kasasagi.json", "--db");
      assert.equal(refused.status, 2, refused.stderr);
      assert.equal(run("check", "none.kasasagi.json").status, 2);
    });

    test("SQLite のファイルと .sql を読む。別のプロセスが読めるのは、自分のファイルと一時フォルダだけ", () => {
      rmSync(record, { force: true });
      for (const file of ["x.db", "x.sql"]) {
        const { status, stdout, stderr } = run("compare", "lite.kasasagi.json", "--with", file);
        assert.equal(status, 1, stderr);
        assert.match(stdout, /\bt\b/);
      }
      assert.deepEqual(readdirSync(join(work, "tmp")), []);
      const seen = recorded();
      assert.deepEqual(new Set(seen.map(([kind]) => kind)), new Set(["process"]));
      assert.equal(seen.length, 2);
      const reader = join(realpathSync(bin), "../../lib/sqlite-reader.mjs");
      const kasasagi = join(reader, "../..");
      for (const [, value] of seen) {
        const args = (value as [string, string[]])[1];
        const limits = args.slice(0, args.indexOf(reader));
        const dir = limits.find((a) => a.startsWith("--allow-fs-write="))?.match(/=(.+)\/\*$/)?.[1] as string;
        assert.ok(dir.startsWith(join(work, "tmp/kasasagi-sqlite-")), dir);
        assert.deepEqual(limits, [
          "--permission",
          `--allow-fs-read=${reader}`,
          `--allow-fs-read=${dir}/*`,
          `--allow-fs-write=${dir}/*`,
          "--max-old-space-size=512",
        ]);
        // 同じ制限のもとで、ほかのファイル、別のプログラム、書き込みが、本当に断られる
        const attempt = `
          const fs = require("node:fs"), tried = {};
          const attempt = (name, f) => { try { f(); tried[name] = "できた"; } catch (e) { tried[name] = e.code; } };
          for (const f of ${JSON.stringify([
            reader,
            join(kasasagi, "package.json"),
            join(kasasagi, "lib/shared.mjs"),
            join(work, "shop.kasasagi.json"),
            "/etc/passwd",
          ])}) attempt(f, () => fs.readFileSync(f));
          attempt("write", () => fs.writeFileSync(${JSON.stringify(join(work, "written"))}, ""));
          attempt("process", () => require("node:child_process").spawnSync("true"));
          attempt("worker", () => new (require("node:worker_threads").Worker)("", { eval: true }));
          console.log(JSON.stringify(Object.values(tried)));`;
        const result = spawnSync(process.execPath, [...limits, "-e", attempt], { env: {}, encoding: "utf8" });
        const denied = "ERR_ACCESS_DENIED";
        assert.deepEqual(JSON.parse(result.stdout), ["できた", ...Array(7).fill(denied)], result.stderr);
      }
    });

    test("format は、画面の保存と同じ形に整え、ほかのファイルを残さない", () => {
      const before = everything();
      const path = join(work, "shop.kasasagi.json");
      writeFileSync(path, JSON.stringify(JSON.parse(example)));
      assert.equal(run("format", "shop.kasasagi.json", "--check").status, 1);
      assert.equal(run("format", "shop.kasasagi.json").status, 0);
      assert.equal(readFileSync(path, "utf8"), example);
      assert.deepEqual(added(before), []);
    });

    test("import は、新しいモデルを作り、ほかのファイルを残さない。今あるものは上書きしない", () => {
      const before = everything();
      const args = ["import", "made.kasasagi.json", "--database", "sqlite", "--from", "x.db"];
      const made = run(...args);
      assert.equal(made.status, 0, made.stderr);
      assert.deepEqual(added(before), ["made.kasasagi.json"]);
      const text = readFileSync(join(work, "made.kasasagi.json"), "utf8");
      assert.equal(run("format", "made.kasasagi.json", "--check").status, 0);
      assert.equal(run("compare", "made.kasasagi.json", "--with", "x.db").status, 0);
      const again = run(...args);
      assert.deepEqual([again.status, again.stdout], [2, ""]);
      assert.equal(readFileSync(join(work, "made.kasasagi.json"), "utf8"), text);
      rmSync(join(work, "made.kasasagi.json"));
    });

    test("モデルを整える format と、作る import のほかに、コマンドが書くのは、--output のファイルと、確認済みの記録だけ", () => {
      const before = everything();
      assert.equal(run("ddl", "shop.kasasagi.json", "--output", "out.sql").status, 0);
      const { stdout } = run("compare", "lite.kasasagi.json", "--with", "x.sql", "--format", "json");
      const { id } = JSON.parse(stdout).differences[0] as { id: string };
      const { status, stderr } = run("compare", "lite.kasasagi.json", "--with", "x.sql", "--accept", id);
      assert.equal(status, 0, stderr);
      const written = ["lite.kasasagi-reviewed.json", "out.sql"];
      assert.deepEqual(added(before), written);
      for (const f of written) rmSync(join(work, f));
    });

    test("画面を起動し、開いて保存し、SQLite を取り込む。ほかに通信せず、決まったファイルのほかに何も書かない", async () => {
      rmSync(record, { force: true });
      const before = everything();
      const server = spawn(bin, ["shop.kasasagi.json", "--no-open"], {
        cwd: work,
        env: { ...watched(), HOME: join(work, "home") },
      });
      try {
        const url = new URL(await printed(server));
        const headers = { origin: url.origin, "x-kasasagi-token": url.hash.replace("#token=", "") };
        const page = await fetch(url);
        assert.equal(page.status, 200);
        const html = await page.text();
        for (const [, asset] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
          assert.equal((await fetch(new URL(asset as string, url))).status, 200, asset);
        }
        const start = (await (await fetch(`${url.origin}/api/start`, { headers })).json()) as {
          open: string;
        };
        const model = `${url.origin}/api/models/${start.open}/model`;
        const opened = (await (await fetch(model, { headers })).json()) as {
          revision: string;
          model: { layout: Record<string, { x: number }> };
        };
        (opened.model.layout.orders as { x: number }).x = 1;
        const body = JSON.stringify({ model: opened.model, baseRevision: opened.revision });
        assert.equal((await fetch(model, { method: "PUT", headers, body })).status, 200);
        assert.match(readFileSync(join(work, "shop.kasasagi.json"), "utf8"), /"orders": \{ "x": 1,/);

        const form = new FormData();
        form.set("database", "sqlite");
        form.set("name", "x");
        form.append("file", new File([readFileSync(join(work, "x.db"))], "x.db"));
        const imported = await fetch(`${url.origin}/api/import/files`, {
          method: "POST",
          headers,
          body: form,
        });
        assert.equal(imported.status, 200, await imported.text());
      } finally {
        server.kill("SIGTERM");
        if (server.exitCode === null && server.signalCode === null) await once(server, "exit");
      }
      const state =
        process.platform === "darwin"
          ? ["home/Library", "home/Library/Application Support"]
          : ["home/.local", "home/.local/state"];
      const recent = `${state[1]}/kasasagi`;
      assert.deepEqual(added(before), [...state, recent, `${recent}/recent.json`]);
      // 自分が待ち受ける場所のほかには、名前を引くことも、つなぐこともしない
      const [listen, reader, ...others] = recorded();
      assert.deepEqual([listen, reader?.[0], others], [["dns", "127.0.0.1"], "process", []]);
    });
  });
}

describe("引数と起動", () => {
  let bin: string;
  before(() => {
    npm(at("引数"), "install", tgz);
    bin = at("引数/node_modules/.bin/kasasagi");
    writeFileSync(at("引数/shop.kasasagi.json"), example);
  });
  const run = (args: string[], more: Record<string, string> = {}) =>
    spawnSync(bin, args, { cwd: at("引数"), env: { ...env, ...more }, encoding: "utf8", timeout: 20_000 });

  test("待ち受ける範囲を広げる指定と、内部用の指定は受け取らない。使い方にも出さない", () => {
    for (const given of [
      ["--host", "0.0.0.0"],
      ["--host=0.0.0.0"],
      ["--prefix", "/x"],
      ["--public-port", "1"],
      ["--home", "/x"],
      ["--range", "/x"],
      ["--only"],
      ["--api-only"],
    ]) {
      const { status, stderr, stdout } = run(["shop.kasasagi.json", ...given]);
      assert.equal(status, 2, given[0]);
      assert.match(stderr, new RegExp(`指定が正しくありません: ${given[0]?.split("=")[0]}\n`));
      assert.equal(stdout, "");
      assert.doesNotMatch(stderr, /0\.0\.0\.0/);
    }
    assert.doesNotMatch(run(["--help"]).stdout, /--host|--prefix|--api-only|\.\/kasasagi/);
  });

  test("通信しようとしたことを、記録の仕掛けで見つけられる(上の 0 件が、見落としでないこと)", () => {
    const record = at("record");
    const { status } = run(["compare", "shop.kasasagi.json", "--db"], {
      NODE_OPTIONS: `--import=${recorder}`,
      KASASAGI_RECORD: record,
      PGHOST: "db.invalid",
    });
    assert.equal(status, 2);
    assert.match(readFileSync(record, "utf8"), /\["connect",\["db\.invalid"|\["dns","db\.invalid"\]/);
  });

  test("--local-db は不要と知らせ、--password は断る", () => {
    const wrong = run(["shop.kasasagi.json", "--password=himitsu"]);
    assert.equal(wrong.status, 2);
    assert.match(wrong.stderr, /引数では受け取りません/);
    assert.doesNotMatch(wrong.stderr, /himitsu/);
    const { stderr, status } = run(["compare", "shop.kasasagi.json", "--db", "--local-db"]);
    assert.equal(status, 2);
    assert.match(stderr, /--local-db は不要です/);
    assert.doesNotMatch(stderr, /\.\/kasasagi/);
  });

  test("言語は、--lang、KASASAGI_LANG、LANG の順に見て、どれもなければ英語", () => {
    const missing = (more: string[], given: Record<string, string>) => {
      const { status, stderr } = run(["check", "none.kasasagi.json", ...more], {
        KASASAGI_LANG: "",
        ...given,
      });
      assert.equal(status, 2);
      return /[ぁ-ん]/.test(stderr) ? "ja" : "en";
    };
    assert.equal(missing([], {}), "en");
    assert.equal(missing([], { LANG: "ja_JP.UTF-8" }), "ja");
    assert.equal(missing([], { LANG: "ja_JP.UTF-8", KASASAGI_LANG: "en" }), "en");
    assert.equal(missing(["--lang", "ja"], { KASASAGI_LANG: "en" }), "ja");
    const wrong = run(["check", "shop.kasasagi.json", "--lang", "himitsu"]);
    assert.equal(wrong.status, 2);
    assert.doesNotMatch(wrong.stderr, /himitsu/);
  });

  test("ファイルが欠けていたら、理由を出して 2 で終わる", () => {
    const lib = at("引数/node_modules/kasasagi/lib/shared.mjs");
    const kept = readFileSync(lib);
    rmSync(lib);
    const { status, stderr } = run(["check", "shop.kasasagi.json"]);
    writeFileSync(lib, kept);
    assert.equal(status, 2);
    assert.match(stderr, /入れ直してください\n.*Reinstall it\n$/);
  });
});

function printed(server: ChildProcess): Promise<string> {
  let output = "";
  return new Promise((done, failed) => {
    for (const stream of [server.stdout, server.stderr]) {
      stream?.on("data", (d: Buffer) => {
        output += d;
        const url = output.match(/http:\S+/)?.[0];
        if (url && output.includes("Ctrl+C")) done(url);
      });
    }
    server.on("exit", () => failed(new Error(`起動しなかった: ${output}`)));
  });
}
