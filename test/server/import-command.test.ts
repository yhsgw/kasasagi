// 新しいモデルのファイルを作る import。今あるものを壊さず、失敗しても何も残さないことを、いちばんに確かめる。
// 本物の DB との接続は test/db/import-command.test.ts で確かめる。
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { hasCommands } from "../../src/core/compare/safe-text.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Database } from "../../src/core/model.ts";
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { JAPANESE } from "../japanese.ts";
import { CLI } from "../program.ts";
import { trickySqlite } from "../sqlite-samples.ts";
import { sqliteViews } from "../view-samples.ts";
import { openApp } from "./opened.ts";

/** 書き込みの途中で起こすこと */
const failing = vi.hoisted(() => ({
  code: undefined as string | undefined,
  at: "write" as "open" | "write" | "sync" | "link" | "rename",
  /** ハードリンクを使えないディスク */
  noLinks: false,
  /** --from を読み終えたとき、置く直前に起こすこと */
  meanwhile: undefined as (() => void) | undefined,
  beforePlacing: undefined as (() => void) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const problem = (code = failing.code) => Object.assign(new Error("himitsu"), { code });
  return {
    ...real,
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      const content = await real.readFile(...args);
      failing.meanwhile?.();
      return content;
    },
    open: async (...args: Parameters<typeof real.open>) => {
      const temporary = String(args[0]).endsWith(".tmp");
      if (temporary && failing.code && failing.at === "open") throw problem();
      const handle = await real.open(...args);
      if (temporary && failing.code && failing.at === "write") {
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async (text) => {
          // 半分だけ書けたところで、いっぱいになる
          await write(String(text).slice(0, 40));
          throw problem();
        };
      }
      if (temporary && failing.code && failing.at === "sync") handle.sync = () => Promise.reject(problem());
      return handle;
    },
    link: (from: string, to: string) => {
      failing.beforePlacing?.();
      if (failing.noLinks) return Promise.reject(problem("EPERM"));
      return failing.code && failing.at === "link" ? Promise.reject(problem()) : real.link(from, to);
    },
    rename: (from: string, to: string) =>
      failing.code && failing.at === "rename" ? Promise.reject(problem()) : real.rename(from, to),
  };
});
const { run } = await import("../../src/cli/command.ts");

const SQL = "CREATE TABLE a (id INTEGER PRIMARY KEY); CREATE TABLE b (a_id INTEGER REFERENCES a(id));";
const CHECKED = "CREATE TABLE a (id INTEGER PRIMARY KEY, n INTEGER CHECK (n > 0));";

let dir: string;
const at = (name: string) => join(dir, name);
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "import-"));
  mkdirSync(at("tmp"));
  mkdirSync(at("out"));
  vi.stubEnv("TMPDIR", at("tmp"));
  Object.assign(failing, {
    ...{ code: undefined, at: "write", noLinks: false, meanwhile: undefined, beforePlacing: undefined },
  });
  writeFileSync(at("app.sql"), SQL);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});
async function command(...args: string[]) {
  let [out, err] = ["", ""];
  const code = await run(args.includes("--lang") ? args : [...args, "--lang", "ja"], {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}
const NEW = "out/new.kasasagi.json";
const RECORD = "new.kasasagi-not-imported.json";
const create = (...more: string[]) =>
  command("import", at(NEW), "--database", "sqlite", "--from", at("app.sql"), ...more);
const JSON_FORMAT = ["--format", "json"];
const files = () => readdirSync(at("out"));

describe("作ったファイル", () => {
  const imported = async (database: Database, content: string | Buffer, name: string) => {
    const path = join(at("out"), "same.kasasagi.json");
    const form = new FormData();
    form.set("database", database);
    form.set("name", "same");
    form.append("file", new File([Buffer.from(content)], name));
    const { app, id } = await openApp(path, { token: "t", publicPort: 5178, database });
    const headers = { host: "127.0.0.1:5178", origin: "http://127.0.0.1:5178", "x-kasasagi-token": "t" };
    const url = "http://127.0.0.1:5178/api";
    const res = await app.request(`${url}/import/files`, { method: "POST", headers, body: form });
    const { model, skipped } = (await res.json()) as { model: unknown; skipped: unknown[] };
    // 画面での保存と同じところを通す
    const body = JSON.stringify({ model, baseRevision: null });
    const saved = await app.request(`${url}/models/${id}/model`, { method: "PUT", headers, body });
    expect(saved.status).toBe(200);
    const text = readFileSync(path, "utf8");
    await rm(path);
    return { text, skipped };
  };
  /** SQL を流した DB のファイル */
  const databaseFile = (sql: string): Buffer => {
    const db = new DatabaseSync(at("x.db"));
    db.exec(sql);
    db.close();
    return readFileSync(at("x.db"));
  };
  const bigQuery = JSON.stringify({
    tableReference: { projectId: "p", datasetId: "d", tableId: "t" },
    type: "TABLE",
    schema: { fields: [{ name: "id", type: "INTEGER", mode: "REQUIRED" }] },
  });
  test.each<[string, Database, string, () => string | Buffer]>([
    ["難しい SQLite", "sqlite", "app.sql", () => generateDdl(trickySqlite())],
    ["SQLite のビュー", "sqlite", "app.db", () => databaseFile(generateDdl(sqliteViews()))],
    ["BigQuery", "bigquery", "t.json", () => `${bigQuery}\n${bigQuery.replace('"t"', '"u"')}`],
  ])("画面で取り込んで保存したものと 1 バイトも違わない: %s", async (_, database, name, content) => {
    const given = content();
    writeFileSync(at(name), given);
    const screen = await imported(database, given, name);
    const path = at("out/same.kasasagi.json");
    const found = await command("import", path, "--database", database, "--from", at(name), ...JSON_FORMAT);
    expect(found.err).toBe("");
    const text = readFileSync(path, "utf8");
    expect(text).toBe(screen.text);
    expect(text).not.toContain('"layout"');
    const model = parseModel(text);
    expect(model.name).toBe("same");
    expect(JSON.parse(found.out).imported).toEqual({
      ...{ domains: model.domains.length, tables: model.tables.length },
      ...{ views: model.views.length, relations: model.relations.length },
    });
    expect((await command("format", path, "--check")).code).toBe(0);
    expect((await command("check", path)).code).not.toBe(2);
  });
  test("ファイルの権限は、新しく作ったときのもの。余計なファイルは残らない", async () => {
    expect(await create()).toEqual({
      code: 0,
      err: "",
      out: `app.sql(SQLite の定義)から new.kasasagi.json を作りました: テーブル 2 件、リレーション 1 件

図にできない定義は、見つかりませんでした
`,
    });
    expect(files()).toEqual(["new.kasasagi.json"]);
    expect(lstatSync(at(NEW)).mode & 0o777).toBe(0o644 & ~process.umask());
  });
  test("ハードリンクを使えないディスクでも作れる", async () => {
    failing.noLinks = true;
    expect((await create()).code).toBe(0);
    expect(files()).toEqual(["new.kasasagi.json"]);
    expect(parseModel(readFileSync(at(NEW), "utf8")).tables).toHaveLength(2);
  });
});

describe("図にできないもの", () => {
  beforeEach(() => writeFileSync(at("app.sql"), CHECKED));
  test("作ったうえで一覧にし、3 で終わる。id は compare と同じ", async () => {
    const found = await create();
    expect(found).toMatchObject({ code: 3, err: "" });
    expect(found.out).toContain("取り込めなかったもの(1 件)\n  - CHECK 制約 a.n: ");
    const [, id] = found.out.match(/ {2}id=(\S+)/) ?? [];
    const compared = await command("compare", at(NEW), "--with", at("app.sql"), ...JSON_FORMAT);
    const { result, notCompared } = JSON.parse(compared.out);
    expect(result).toBe("review");
    expect(notCompared.map((n: { id: string }) => n.id)).toEqual([id]);
    const other = await command(
      ...["import", at("out/b.kasasagi.json"), "--database", "sqlite", "--from", at("app.sql")],
      ...JSON_FORMAT,
    );
    expect(other.code).toBe(3);
    expect(JSON.parse(other.out)).toEqual({
      outputVersion: 1,
      result: "review",
      file: "b.kasasagi.json",
      source: { kind: "file", database: "sqlite", file: "app.sql" },
      imported: { domains: 0, tables: 1, views: 0, relations: 0 },
      notImported: notCompared,
      information: [],
      notImportedFile: "b.kasasagi-not-imported.json",
    });
  });
  test("SQLite のトリガーは、テーブルの名前の大文字と小文字が違っても、そのテーブルのものとする", async () => {
    writeFileSync(
      at("app.sql"),
      "CREATE TABLE orders (id INTEGER); CREATE TRIGGER touch AFTER INSERT ON Orders BEGIN SELECT 1; END;",
    );
    const found = await create();
    expect(found.out).toContain("id=note:trigger:Orders.touch");
    const [item] = JSON.parse(readFileSync(at(`out/${RECORD}`), "utf8")).notImported;
    expect(item).toMatchObject({ name: "Orders.touch", table: "orders" });
  });
  test("隣の記録に残し、そのことを末尾で知らせる", async () => {
    const found = await create();
    expect(found.out).toMatch(/\n\nこの一覧を new\.kasasagi-not-imported\.json に書きました\n$/);
    expect(files()).toEqual([RECORD, "new.kasasagi.json"]);
    expect(JSON.parse(readFileSync(at(`out/${RECORD}`), "utf8"))).toEqual({
      formatVersion: 1,
      database: "sqlite",
      notImported: [
        { id: "note:check:a.n", code: "check", name: "a.n", table: "a", details: ["CHECK (n > 0)"] },
      ],
    });
    expect(lstatSync(at(`out/${RECORD}`)).mode & 0o777).toBe(0o644 & ~process.umask());
  });
  test("記録が先にあれば、上書きせずに、読む前に止まる", async () => {
    for (const occupy of [
      () => writeFileSync(at(`out/${RECORD}`), "前の記録"),
      () => symlinkSync("none", at(`out/${RECORD}`)),
    ]) {
      occupy();
      const before = lstatSync(at(`out/${RECORD}`));
      let hasRead = false;
      failing.meanwhile = () => {
        hasRead = true;
      };
      const found = await create(...JSON_FORMAT);
      expect(found).toMatchObject({ code: 2, out: "" });
      expect(found.err).toContain("new.kasasagi.json は作っていません: 取り込めなかったものの記録");
      expect(found.err).toContain(RECORD);
      expect(hasRead).toBe(false);
      expect(files()).toEqual([RECORD]);
      expect(lstatSync(at(`out/${RECORD}`)).ino).toBe(before.ino);
      await rm(at(`out/${RECORD}`));
    }
    // 読む間に、ほかで作られたもの
    failing.beforePlacing = () => {
      failing.beforePlacing = undefined;
      writeFileSync(at(`out/${RECORD}`), "ほかの記録");
    };
    expect(await create()).toMatchObject({ code: 2, out: "" });
    expect(files()).toEqual([RECORD]);
    expect(readFileSync(at(`out/${RECORD}`), "utf8")).toBe("ほかの記録");
  });
  test("モデルを作れなければ、記録も残さない", async () => {
    let placed = 0;
    failing.beforePlacing = () => {
      // 1 つ目は記録、2 つ目がモデル
      if (++placed === 2) writeFileSync(at(NEW), "ほかのモデル");
    };
    expect(await create()).toMatchObject({ code: 2, out: "" });
    expect(files()).toEqual(["new.kasasagi.json"]);
    await rm(at(NEW));
    Object.assign(failing, { beforePlacing: undefined, code: "ENOSPC" });
    expect(await create()).toMatchObject({ code: 2, out: "" });
    expect(files()).toEqual([]);
  });
  test("反映前の変更があるかもしれない DB のファイル", async () => {
    const db = new DatabaseSync(at("wal.db"));
    db.exec(`PRAGMA journal_mode = WAL; ${SQL}; PRAGMA wal_checkpoint(TRUNCATE); CREATE TABLE late (id)`);
    const found = await command("import", at(NEW), "--database", "sqlite", "--from", at("wal.db"));
    db.close();
    expect(found.code).toBe(3);
    expect(found.out).toContain("WAL");
  });
  test.each(LANGUAGES)("端末への命令にならない: %s", async (language) => {
    const evil = "::error::x\u001b[2J\u202e##[group]";
    // 文の先頭に、読んだファイルの名前が来ることもある
    const from = at("::error::app.sql");
    writeFileSync(from, `CREATE TABLE ok (id); CREATE TABLE "${evil}" (n INTEGER CHECK (n > '${evil}'));`);
    for (const format of ["text", "json"]) {
      const args = ["--database", "sqlite", "--from", from, "--format", format, "--lang", language];
      const { code, out, err } = await command("import", at(`out/${format}.kasasagi.json`), ...args);
      expect({ code, err }).toEqual({ code: 3, err: "" });
      expect(out).toContain("app.sql");
      expect(hasCommands(out)).toBe(false);
      if (format === "text") expect(JAPANESE.test(out)).toBe(language === "ja");
    }
    // 断る文も同じ。制御文字は、モデルの名前に使えない
    const refused = [at("out/\u0007x.kasasagi.json"), at("out/text.kasasagi.json")];
    for (const path of refused) {
      const args = ["--database", "sqlite", "--from", from, "--lang", language];
      const { code, out, err } = await command("import", path, ...args);
      expect({ code, out }).toEqual({ code: 2, out: "" });
      expect(hasCommands(err)).toBe(false);
      expect(JAPANESE.test(err)).toBe(language === "ja");
    }
  });
});

describe("今あるものを上書きしない", () => {
  const snapshot = () =>
    files().map((name) => {
      const { ino, mode, mtimeMs, size } = lstatSync(join(at("out"), name));
      return { name, ino, mode, mtimeMs, size };
    });
  const OCCUPIED: [string, () => void][] = [
    ["モデル", () => writeFileSync(at(NEW), serializeModel(sqliteViews()))],
    ["空のファイル", () => writeFileSync(at(NEW), "")],
    ["フォルダ", () => mkdirSync(at(NEW))],
    ["ファイルへのリンク", () => symlinkSync("../app.sql", at(NEW))],
    ["先のないリンク", () => symlinkSync("none.kasasagi.json", at(NEW))],
    ["輪になったリンク", () => symlinkSync("new.kasasagi.json", at(NEW))],
  ];
  const TAKEN = "new.kasasagi.json は作っていません: 同じ名前のファイルかフォルダ、リンクがあります";
  test.each(OCCUPIED)("%s", async (_, occupy) => {
    occupy();
    if (!lstatSync(at(NEW)).isSymbolicLink()) utimesSync(at(NEW), 1, 1);
    const before = snapshot();
    for (const format of ["text", "json"]) {
      const found = await create("--format", format);
      expect(found).toMatchObject({ code: 2, out: "" });
      expect(found.err).toContain(TAKEN);
    }
    expect(snapshot()).toEqual(before);
    expect(readFileSync(at("app.sql"), "utf8")).toBe(SQL);
  });
  test("DB につなぐ前に確かめる", async () => {
    let connections = 0;
    const server = createServer((socket) => {
      connections++;
      socket.destroy();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as { port: number };
    vi.stubEnv("PGHOST", "127.0.0.1");
    vi.stubEnv("PGPORT", String(port));
    vi.stubEnv("PGSSLMODE", "disable");
    const connect = (path: string) => command("import", at(path), "--database", "postgresql", "--db");
    try {
      writeFileSync(at(NEW), "");
      expect((await connect(NEW)).err).toContain(TAKEN);
      expect((await connect("none/new.kasasagi.json")).err).toContain("置き場所のフォルダがありません");
      expect((await connect("app.sql/new.kasasagi.json")).err).toContain("置き場所のフォルダがありません");
      expect((await connect(`out/${"x".repeat(300)}.kasasagi.json`)).err).toContain("長すぎ");
      expect(connections).toBe(0);
      // つなげることも確かめておく
      expect((await connect("out/other.kasasagi.json")).code).toBe(2);
      expect(connections).toBe(1);
    } finally {
      server.close();
    }
  });
  describe.each(["meanwhile", "beforePlacing"] as const)("読み取りの間にできたもの(%s)", (when) => {
    test.each(OCCUPIED)("%s", async (_, occupy) => {
      for (const noLinks of [false, true]) {
        await rm(at(NEW), { recursive: true, force: true });
        let before: unknown;
        failing.noLinks = noLinks;
        failing[when] = () => {
          failing[when] = undefined;
          occupy();
          before = snapshot().filter((f) => f.name === "new.kasasagi.json");
        };
        const found = await create(...JSON_FORMAT);
        expect(found).toMatchObject({ code: 2, out: "" });
        expect(found.err).toContain(TAKEN);
        expect(snapshot()).toEqual(before);
      }
    });
  });
});

describe("途中で失敗しても、何も残さない", () => {
  test.each([
    ["ENOSPC", "write", "ディスクの空きが足りません(ENOSPC)"],
    ["ENOSPC", "sync", "ディスクの空きが足りません(ENOSPC)"],
    ["EDQUOT", "write", "使えるディスクの量を超えています(EDQUOT)"],
    ["EIO", "write", "思わぬ失敗で終わりました(EIO)"],
    ["EACCES", "open", "ファイルかフォルダを使う権限がありません(EACCES)"],
    ["EROFS", "open", "読み取り専用のディスクなので、書き込めません(EROFS)"],
    ["ENOSPC", "link", "ディスクの空きが足りません(ENOSPC)"],
    ["ENOSPC", "rename", "ディスクの空きが足りません(ENOSPC)"],
  ] as const)("%s %s", async (code, where, reason) => {
    Object.assign(failing, { code, at: where, noLinks: where === "rename" });
    const found = await create(...JSON_FORMAT);
    expect(found).toEqual({ code: 2, out: "", err: `new.kasasagi.json は作っていません: ${reason}\n` });
    expect(files()).toEqual([]);
  });
  test.skipIf(process.getuid?.() === 0)("書けないフォルダ", async () => {
    chmodSync(at("out"), 0o555);
    try {
      const found = await create();
      expect(found).toMatchObject({ code: 2, out: "" });
      expect(found.err).toContain("権限がありません(EACCES)");
      expect(files()).toEqual([]);
    } finally {
      chmodSync(at("out"), 0o755);
    }
  });
  test("読み取っている間に、フォルダがなくなった", async () => {
    failing.meanwhile = () => {
      failing.meanwhile = undefined;
      rmdirSync(at("out"));
    };
    expect(await create()).toMatchObject({ code: 2, out: "" });
    expect(existsSync(at("out"))).toBe(false);
    mkdirSync(at("out"));
  });

  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const c of children.splice(0)) c.kill("SIGKILL");
  });
  /** 途中で止まったままにする。body は、止める所 */
  const hang = (body: string) => `
    import { writeFileSync } from "node:fs";
    import fsp from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    const target = ${JSON.stringify(at(NEW))};
    const { open, rm } = fsp;
    const stop = () => new Promise(() => setInterval(() => undefined, 1000));
    const refuse = async () => { throw Object.assign(new Error(), { code: "EPERM" }); };
    ${body}
    syncBuiltinESMExports();`;
  /** ファイルができてから、開き終わったことが伝わるまでを、終わらないほど長くする */
  const slowOpen = (temporary: boolean) =>
    `fsp.open = async (path, ...more) => {
      const handle = await open(path, ...more);
      return String(path).endsWith(".tmp") === ${temporary} ? stop() : handle;
    };`;
  const AT = {
    placing: "fsp.link = stop;",
    second: "let n = 0; const { link } = fsp; fsp.link = (...a) => (++n === 1 ? link(...a) : stop());",
    recorded: 'fsp.rm = (path, ...more) => (String(path).endsWith(".tmp") ? stop() : rm(path, ...more));',
    // ハードリンクを使えないディスク
    replacing: "fsp.link = refuse; fsp.rename = stop;",
    created: `fsp.link = stop; ${slowOpen(true)}`,
    taken: `fsp.link = refuse; fsp.rename = stop; ${slowOpen(false)}`,
    // 名前を取る直前に、ほかで空のファイルができた
    others: `fsp.link = async () => { writeFileSync(target, ""); return refuse(); };
      fsp.rm = (path, ...more) => (String(path).endsWith(".tmp") ? stop() : rm(path, ...more));`,
  };
  test.each([
    ["SIGINT", "読み取りの途中", undefined, 0],
    ["SIGINT", "置く直前", "placing", 1],
    ["SIGTERM", "置く直前", "placing", 1],
    ["SIGHUP", "置く直前", "placing", 1],
    ["SIGINT", "名前を取ったあと", "replacing", 2],
    ["SIGINT", "一時ファイルができた直後", "created", 1],
    ["SIGINT", "名前を取った直後", "taken", 2],
    ["SIGINT", "ほかで作られた空のファイルは消さない", "others", 2],
    ["SIGINT", "記録を置いた直後", "recorded", 2],
    ["SIGINT", "記録を置いたあと、モデルを置く直前", "second", 2],
  ] as const)("%s で止められた: %s", async (signal, _, where, expected) => {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: at("tmp") };
    if (where === undefined) {
      const many = Array.from({ length: 60_000 }, (_, i) => `CREATE TABLE t${i} (id INTEGER, a TEXT);`);
      writeFileSync(at("app.sql"), many.join("\n"));
    } else {
      writeFileSync(at("hang.mjs"), hang(AT[where]));
      env.NODE_OPTIONS = `--import=${at("hang.mjs")}`;
    }
    if (where === "second" || where === "recorded") writeFileSync(at("app.sql"), CHECKED);
    const [program, ...first] = CLI;
    const args = [...first, "import", at(NEW), "--database", "sqlite", "--from", at("app.sql")];
    const child = spawn(program, args, { env, stdio: "ignore" });
    children.push(child);
    const ended = new Promise((done) => child.on("close", (_code, by) => done(by)));
    const reading = () => readdirSync(at("tmp")).some((n) => n.startsWith("kasasagi-sqlite-"));
    const ready = () => (expected === 0 ? reading() : files().length === expected && !reading());
    await vi.waitUntil(ready, { timeout: 20_000, interval: 5 });
    child.kill(signal);
    expect(await ended).toBe(signal);
    expect(files()).toEqual(where === "others" ? ["new.kasasagi.json"] : []);
    expect(readdirSync(at("tmp")).filter((n) => n.startsWith("kasasagi-"))).toEqual([]);
  });
});

describe("指定", () => {
  const FROM = ["--from", "app.sql"];
  test.each<[string, string[], string]>([
    ["--database がない", FROM, "--database で、DB の種類を指定してください(postgresql、mysql、"],
    ["知らない種類", ["--database", "oracle", ...FROM], "--database に使える値は"],
    ["相手がない", ["--database", "sqlite"], "--db か --from のどちらか 1 つ"],
    ["両方", ["--database", "mysql", "--db", ...FROM], "--db か --from のどちらか 1 つ"],
    ["2 つの --from", ["--database", "bigquery", ...FROM, ...FROM], "1 つだけ"],
    ["SQLite で --db", ["--database", "sqlite", "--db"], "SQLite には接続できません"],
    ["BigQuery で --db", ["--database", "bigquery", "--db"], "には接続できません"],
    ["PostgreSQL で --from", ["--database", "postgresql", ...FROM], "ファイルからは作れません"],
    ["--from に --schema", ["--database", "sqlite", "--schema", "x", ...FROM], "--schema は --db と一緒に"],
    ["MySQL に --schema", ["--database", "mysql", "--schema", "x", "--db"], "--schema は PostgreSQL だけ"],
    ["--local-db だけ", ["--database", "sqlite", "--local-db", ...FROM], "--local-db は --db と一緒に"],
    ["別の種類のファイル(MySQL)", ["--database", "mysql", ...FROM], "ファイルを読めません"],
    ["別の種類のファイル(BigQuery)", ["--database", "bigquery", ...FROM], "ファイルを読めません"],
    [
      "ないファイル",
      ["--database", "sqlite", "--from", "himitsu/none.sql"],
      "ファイルを開けません: none.sql",
    ],
    ["モデル", ["--database", "sqlite", "--from", "himitsu/x.kasasagi.json"], "モデルは指定できません"],
    ["上書きの指定はない", ["--database", "sqlite", "--force", ...FROM], "指定が正しくありません"],
  ])("%s は、何も作らずに 2 で終わる", async (_, args, reason) => {
    const given = args.map((a) => (/\.(sql|json)$/.test(a) ? at(a) : a));
    const found = await command("import", at(NEW), ...given);
    expect(found).toMatchObject({ code: 2, out: "" });
    expect(found.err).toContain(reason);
    expect(found.err).not.toContain(dir);
    expect(found.err).not.toContain("himitsu");
    expect(files()).toEqual([]);
  });
  test("モデルの名前で終わらないファイルと、モデルの名前に使えない名前", async () => {
    for (const name of ["out/x.json", "out/a\nb.kasasagi.json"]) {
      const found = await command("import", at(name), "--database", "sqlite", "--from", at("app.sql"));
      expect(found, name).toMatchObject({ code: 2, out: "" });
    }
    expect(files()).toEqual([]);
  });
  test("読み取れるものが 1 つもなければ、作らない。図にできなかったものは知らせる", async () => {
    const external = { tableReference: { projectId: "p", datasetId: "d", tableId: "t" }, type: "EXTERNAL" };
    writeFileSync(at("t.json"), JSON.stringify(external));
    const found = await command("import", at(NEW), "--database", "bigquery", "--from", at("t.json"));
    expect(found).toMatchObject({ code: 2, out: "" });
    expect(found.err).toContain(
      "new.kasasagi.json は作っていません: 見えるテーブルとビューが 1 つもありません",
    );
    expect(found.err).toContain("取り込めなかったもの(1 件)");
    writeFileSync(at("app.sql"), "");
    expect(await create(...JSON_FORMAT)).toMatchObject({ code: 2, out: "" });
    expect(files()).toEqual([]);
  });
});

test("リンクのフォルダにも作れる。リンクはそのまま残る", async () => {
  symlinkSync("out", at("link"));
  const path = at("link/new.kasasagi.json");
  expect((await command("import", path, "--database", "sqlite", "--from", at("app.sql"))).code).toBe(0);
  expect(readlinkSync(at("link"))).toBe("out");
  expect(files()).toEqual(["new.kasasagi.json"]);
});
