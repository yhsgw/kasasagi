// 起動のしかた。合言葉、リンクになっているモデル、空いているポート、終わるときの片付け。
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createApp } from "../../src/server/app.ts";
import { browserCommand, openBrowser } from "../../src/server/browser.ts";
import { Places } from "../../src/server/places.ts";
import { Ticket } from "../../src/server/ticket.ts";
import { CLI, PACKAGED, recentIn, SERVER } from "../program.ts";
import { received } from "../texts.ts";

const example = readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8");
const [TOKEN, CODE, HOST] = ["test-token", "test-code", "127.0.0.1:5178"];

let dir: string;
const at = (name: string) => join(dir, name);
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "start-"));
  writeFileSync(at("shop.kasasagi.json"), example);
});
afterEach(() => rm(dir, { recursive: true }));

describe("一度だけ使える合言葉", () => {
  let now: number;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    now = 1000;
    const ticket = new Ticket(CODE, () => now);
    app = createApp({
      places: new Places(),
      token: TOKEN,
      ticket,
      publicPort: 5178,
      log: (text) => console.error(JSON.stringify(text)),
    });
  });
  const enter = (body: unknown = { code: CODE }, headers: Record<string, string> = {}) =>
    app.request(`http://${HOST}/api/enter`, {
      method: "POST",
      headers: { host: HOST, origin: `http://${HOST}`, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  test("token に替えられるのは 1 回だけ。同時に送っても、成功は 1 回", async () => {
    const results = await Promise.all([enter(), enter(), enter()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403, 403]);
    const won = results.find((r) => r.status === 200);
    expect(await won?.json()).toEqual({ token: TOKEN });
    expect(won?.headers.get("cache-control")).toBe("no-store");
    expect((await enter()).status).toBe(403);
  });
  test("60 秒たつと使えない", async () => {
    now += 59_999;
    expect((await enter({ code: "ちがう" })).status).toBe(403);
    now += 1;
    expect((await enter()).status).toBe(403);
  });
  test("まちがった合言葉を何度送られても、正しい合言葉は使える", async () => {
    for (let i = 0; i < 50; i++) expect((await enter({ code: `x${i}` })).status).toBe(403);
    expect((await enter()).status).toBe(200);
  });
  test.each<[string, unknown, Record<string, string>, number]>([
    ["Origin がない", { code: CODE }, { origin: "" }, 403],
    ["別サイトの Origin", { code: CODE }, { origin: "http://evil.example" }, 403],
    ["別ポートの Origin", { code: CODE }, { origin: "http://127.0.0.1:3000" }, 403],
    ["別の Host", { code: CODE }, { host: "evil.example:5178" }, 403],
    ["形が違う", { code: 1 }, {}, 400],
    ["知らない項目", { code: CODE, more: 1 }, {}, 400],
    ["JSON でない", CODE, {}, 400],
    ["大きすぎる", { code: "x".repeat(2000) }, {}, 413],
  ])("%s なら断り、合言葉は残る", async (_title, body, headers, status) => {
    const res = await enter(body, headers);
    expect(res.status).toBe(status);
    expect(await res.text()).not.toContain(TOKEN);
    expect((await enter()).status).toBe(200);
  });
  test("使用済みと、まちがいを、同じ文で断る。値は、応答にも記録にも出さない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const wrong = await (await enter({ code: "himitsu" })).text();
    await enter();
    const used = await (await enter()).text();
    expect(used).toBe(wrong);
    expect(received(JSON.parse(wrong)).error).toContain("#token= の付いた URL");
    expect(wrong).not.toMatch(/himitsu|test-/);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
  test("合言葉を作らなかった起動では、何を送っても断る", async () => {
    app = createApp({
      places: new Places(),
      token: TOKEN,
      publicPort: 5178,
      log: (text) => console.error(JSON.stringify(text)),
    });
    for (const code of ["", "undefined", CODE]) expect((await enter({ code })).status).toBe(403);
  });
});

test("ブラウザを開くのは、画面のある環境だけ", async () => {
  const env = { PATH: dir, DISPLAY: ":0" };
  expect(browserCommand("linux", env)).toBeUndefined();
  writeFileSync(at("xdg-open"), "", { mode: 0o755 });
  expect(browserCommand("linux", env)).toBe("xdg-open");
  expect(browserCommand("linux", { PATH: dir, WAYLAND_DISPLAY: "wayland-0" })).toBe("xdg-open");
  expect(browserCommand("linux", { PATH: dir })).toBeUndefined();
  expect(browserCommand("linux", { ...env, SSH_CONNECTION: "a" })).toBeUndefined();
  expect(browserCommand("darwin", { PATH: dir })).toBe("open");
  expect(browserCommand("darwin", { PATH: dir, SSH_CONNECTION: "a" })).toBeUndefined();
  expect(browserCommand("win32", env)).toBeUndefined();
});

test("ブラウザに、DB のパスワードを引き継がない。開けなくても失敗しない", async () => {
  vi.stubEnv("PGPASSWORD", "himitsu");
  vi.stubEnv("MYSQL_PWD", "himitsu");
  writeFileSync(
    at("open"),
    `#!/bin/sh\n{ echo "$1"; env; } >'${at("tmp")}'; mv '${at("tmp")}' '${at("opened")}'\n`,
    {
      mode: 0o755,
    },
  );
  openBrowser(at("none"), "http://x/");
  openBrowser(at("open"), "http://127.0.0.1:1/#code=a");
  await vi.waitUntil(() => existsSync(at("opened")));
  vi.unstubAllEnvs();
  const opened = readFileSync(at("opened"), "utf8");
  expect(opened).toMatch(/^http:\/\/127\.0\.0\.1:1\/#code=a\n/);
  expect(opened).toContain("PATH=");
  expect(opened).not.toContain("himitsu");
});

describe("サーバーの起動", () => {
  let children: ChildProcess[] = [];
  let holding: Server[] = [];
  afterEach(async () => {
    // 次のテストが同じポートを使えるよう、放すまで待つ
    const running = children.filter((c) => c.exitCode === null && c.signalCode === null);
    const freed = [...running.map((c) => once(c, "exit")), ...holding.map((s) => once(s, "close"))];
    for (const c of running) c.kill("SIGKILL");
    for (const s of holding) s.close();
    await Promise.all(freed);
    [children, holding] = [[], []];
  });
  function run(args: string[], env: Record<string, string> = {}) {
    const [command, ...first] = SERVER;
    // 画面のファイルがなくても動かせる指定。パッケージには画面が入っていて、この指定は受け取らない
    const child = spawn(command, [...first, ...(PACKAGED ? [] : ["--api-only"]), ...args], {
      env: { ...process.env, TMPDIR: dir, ...recentIn(at(".state")).env, ...env },
    });
    children.push(child);
    let output = "";
    let seen = () => {};
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (d: Buffer) => {
        output += d;
        seen();
      });
    }
    const ended = new Promise<number | null>((done) => child.on("close", done));
    const url = new Promise<URL>((done) => {
      seen = () => {
        const found = output.match(/http:\S+/)?.[0];
        if (found && output.includes("Ctrl+C")) done(new URL(found));
      };
    });
    return { child, ended, url, output: () => output };
  }
  const headers = (url: URL) => ({
    origin: url.origin,
    "x-kasasagi-token": url.hash.replace("#token=", ""),
  });
  const modelOf = async (url: URL) => {
    const start = await (await fetch(`${url.origin}/api/start`, { headers: headers(url) })).json();
    return `${url.origin}/api/models/${(start as { open: string }).open}`;
  };
  const load = async (url: URL) =>
    (await fetch(`${await modelOf(url)}/model`, { headers: headers(url) })).json() as Promise<{
      fileName: string;
      revision: string;
      model: { tables: unknown[]; layout: Record<string, { x: number }> };
    }>;

  test("リンクのモデルを開き、保存してもリンクのまま。記録は、本当のファイルの隣に置く", async () => {
    mkdirSync(at("a"));
    mkdirSync(at("b"));
    writeFileSync(at("b/real.kasasagi.json"), example);
    symlinkSync("../b/real.kasasagi.json", at("a/link.kasasagi.json"));
    symlinkSync(at("a/link.kasasagi.json"), at("twice.kasasagi.json"));
    const { url } = run([at("twice.kasasagi.json"), "--port", "6391"]);
    const opened = await url;
    const { fileName, revision, model } = await load(opened);
    expect(fileName).toBe("real.kasasagi.json");
    expect(model.tables.length).toBeGreaterThan(0);
    (model.layout.orders as { x: number }).x = 1;
    const body = JSON.stringify({ model, baseRevision: revision });
    const saved = await fetch(`${await modelOf(opened)}/model`, {
      method: "PUT",
      headers: headers(opened),
      body,
    });
    expect(saved.status).toBe(200);
    expect(readFileSync(at("b/real.kasasagi.json"), "utf8")).toContain('"orders": { "x": 1,');
    for (const link of ["a/link.kasasagi.json", "twice.kasasagi.json"]) {
      expect(lstatSync(at(link)).isSymbolicLink()).toBe(true);
    }
    const review = JSON.stringify({
      baseRevision: null,
      id: "table:x",
      fingerprint: `sha256:${"a".repeat(64)}`,
    });
    await fetch(`${await modelOf(opened)}/reviewed`, {
      method: "PUT",
      headers: headers(opened),
      body: review,
    });
    expect(readdirSync(at("b")).sort()).toEqual(["real.kasasagi-reviewed.json", "real.kasasagi.json"]);
    expect(readdirSync(at("a"))).toEqual(["link.kasasagi.json"]);
  });

  test.each([
    ["先のないリンク", "none.kasasagi.json", /リンクの先のファイルがありません/],
    ["循環するリンク", "x.kasasagi.json", /リンクが循環しています/],
    ["先の名前がモデルでないリンク", "other.txt", /リンクの先のファイルの名前も/],
  ])("%s は、空のモデルにせずに断る", async (_title, target, reason) => {
    writeFileSync(at("other.txt"), example);
    symlinkSync(target, at("x.kasasagi.json"));
    const { ended, output } = run([at("x.kasasagi.json"), "--port", "6392"]);
    expect(await ended).toBe(2);
    expect(output()).toMatch(reason);
    expect(output()).not.toContain("http:");
  });

  const startOf = async (url: URL) =>
    (await fetch(`${url.origin}/api/start`, { headers: headers(url) })).json() as Promise<{
      open?: string;
      given: { label: string; isNew?: boolean }[];
    }>;
  test("ファイルとフォルダを、いくつでも渡せる。まだないファイルには印が付く", async () => {
    mkdirSync(at("home/a/b"), { recursive: true });
    const { url } = run(
      [
        at("home/a"),
        at("home/new.kasasagi.json"),
        at("home/a/../a"),
        at("shop.kasasagi.json"),
        "--port",
        "6395",
      ],
      { HOME: at("home") },
    );
    const { open, given } = await startOf(await url);
    expect(open).toBeUndefined();
    expect(given.map((g) => [g.label, g.isNew])).toEqual([
      ["~/a", undefined],
      ["~/new.kasasagi.json", true],
      // 本当の場所で出す。macOS の一時フォルダは、途中がリンクになっている
      [realpathSync(at("shop.kasasagi.json")), false],
    ]);
  });
  test("最近使ったファイルは、場所だけを残す。残さない指定と、コンテナの中では、何も作らない", async () => {
    const list = async (url: URL) =>
      (await (await fetch(`${url.origin}/api/recent`, { headers: headers(url) })).json()) as { any: boolean };
    const file = at("shop.kasasagi.json");
    const cases: [string[], Record<string, string>, boolean][] = [
      [[file], { KASASAGI_NO_RECENT: "1" }, false],
      // コンテナ用の指定は、パッケージでは受け取らない
      ...(PACKAGED ? [] : [[[file, "--prefix", dir], {}, false] satisfies (typeof cases)[number]]),
      [[file], {}, true],
    ];
    for (const [i, [args, env, kept]] of cases.entries()) {
      const { url } = run([...args, "--port", `${6401 + i}`], env);
      await load(await url);
      expect((await list(await url)).any).toBe(kept);
      expect(existsSync(at(".state"))).toBe(kept);
    }
    expect(JSON.parse(readFileSync(recentIn(at(".state")).path, "utf8"))).toEqual({
      formatVersion: 1,
      recent: [realpathSync(file)],
    });
  });

  test("--local-db は、受け取って知らせるだけ。パスワードと知らない指定は断り、値を出さない", async () => {
    const file = at("shop.kasasagi.json");
    const { url, output } = run([file, "--local-db", "--port", "6404"]);
    await load(await url);
    expect(output()).toContain("--local-db は不要です");
    for (const [given, reason] of [
      ["--password=himitsu", "引数では受け取りません"],
      ["--unknown=himitsu", "指定が正しくありません: --unknown"],
    ] as const) {
      const refused = run([file, given]);
      expect(await refused.ended, given).toBe(2);
      expect(refused.output(), given).toContain(reason);
      expect(refused.output(), given).not.toContain("himitsu");
    }
  });

  test("名前の中の改行と、端末や CI への命令は、見える形で出す", async () => {
    const odd = "x\u001b[2J\n::error::\u009b\u202ey";
    const { ended, output } = run([
      at(odd),
      at(`${odd}/a.kasasagi.json`),
      at(`${odd}.txt`),
      "--port",
      "6405",
    ]);
    expect(await ended).toBe(2);
    const lines = output().split("\n").slice(0, -1);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line).toContain("x\\u001b[2J\\n::error::\\u009b\\u202ey");
  });

  test("端末がなければ、省いたままでは起動せず、使い方を出す", async () => {
    const { ended, output } = run([]);
    expect(await ended).toBe(2);
    expect(output()).toContain("使い方: kasasagi");
    expect(output()).not.toContain("http:");
  });
  test("正しくないものが 1 つでもあれば起動せず、理由をすべて出す", async () => {
    writeFileSync(at("other.txt"), "");
    mkdirSync(at("folder"));
    symlinkSync("../none.kasasagi.json", at("folder/x.kasasagi.json"));
    const wrong = ["none", "none/x.kasasagi.json", "other.txt", "folder/x.kasasagi.json"].map(at);
    const { ended, output } = run([at("shop.kasasagi.json"), ...wrong, "--port", "6396"]);
    expect(await ended).toBe(2);
    expect(output().trim().split("\n")).toEqual([
      expect.stringContaining(`フォルダがありません: ${at("none")}(`),
      `フォルダがありません: ${at("none")}`,
      `モデルのファイルの名前は .kasasagi.json で終わるようにしてください: ${at("other.txt")}`,
      "リンクの先のファイルがありません: x.kasasagi.json",
    ]);
    if (PACKAGED) return;
    // コンテナの中では、付け足した部分を出さない
    const inside = run([...wrong, "--prefix", dir, "--port", "6396"]);
    expect(await inside.ended).toBe(2);
    expect(inside.output()).toContain("フォルダがありません: /none");
    expect(inside.output()).not.toContain(dir);
  });

  const hold = async (from: number, to: number) => {
    for (let port = from; port <= to; port++) {
      const server = createServer().listen(port, "127.0.0.1");
      holding.push(server);
      await once(server, "listening");
    }
  };
  test("ポートを省くと、使われている番号を飛ばす", async () => {
    await hold(5178, 5179);
    expect((await run([at("shop.kasasagi.json")]).url).port).toBe("5180");
  });
  test("ポートを省いて、試す番号がすべて使われていれば断る", async () => {
    await hold(5178, 5197);
    const { ended, output } = run([at("shop.kasasagi.json")]);
    expect(await ended).toBe(2);
    expect(output()).toContain("5178 から 5197 まで、すべて使われています");
  });
  test("指定したポートが使われていれば、ほかの番号にせずに断る", async () => {
    await hold(5178, 5178);
    const { ended, output } = run([at("shop.kasasagi.json"), "--port", "5178"]);
    expect(await ended).toBe(2);
    expect(output()).toContain("ポート 5178 は使われています");
  });

  test("起動スクリプトが作った合言葉を受け取り、端末には出さない", async () => {
    const code = "c".repeat(48);
    const { url, output } = run([at("shop.kasasagi.json"), "--port", "6393"], { KASASAGI_CODE: code });
    const { origin, hash } = await url;
    const res = await fetch(`${origin}/api/enter`, {
      method: "POST",
      headers: { origin },
      body: JSON.stringify({ code }),
    });
    expect(await res.json()).toEqual({ token: hash.replace("#token=", "") });
    expect(output()).not.toContain(code);
  });

  test.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
    "%s を受けたら、取り込みの途中でも、自分の一時ファイルだけを消して終わる",
    async (signal) => {
      mkdirSync(at("kasasagi-sqlite-other"));
      const { url, child, ended } = run([at("shop.kasasagi.json"), "--port", "6394"]);
      const opened = await url;
      const form = new FormData();
      form.set("database", "sqlite");
      form.set("name", "x");
      form.append("file", new File([slowSql()], "x.sql"));
      fetch(`${opened.origin}/api/import/files`, {
        method: "POST",
        headers: headers(opened),
        body: form,
      }).catch(() => undefined);
      const mine = () =>
        readdirSync(dir).filter((n) => n.startsWith("kasasagi-sqlite-") && !n.endsWith("other"));
      await vi.waitUntil(() => mine().length === 1, { timeout: 8000, interval: 5 });
      child.kill(signal);
      expect(await ended).toBe(0);
      expect(mine()).toEqual([]);
      expect(existsSync(at("kasasagi-sqlite-other"))).toBe(true);
    },
  );

  test("コマンドも、途中で止められたら一時ファイルを消し、合図で終わったと分かる終わり方をする", async () => {
    const lite = at("lite.kasasagi.json");
    writeFileSync(
      lite,
      '{"format":"kasasagi","formatVersion":2,"name":"x","database":"sqlite","tables":[],"relations":[]}',
    );
    writeFileSync(at("x.sql"), slowSql());
    const [command, ...first] = CLI;
    const child = spawn(command, [...first, "compare", lite, "--with", at("x.sql")], {
      env: { ...process.env, TMPDIR: dir },
      stdio: "ignore",
    });
    children.push(child);
    const ended = new Promise((done) => child.on("close", (_code, signal) => done(signal)));
    const mine = () => readdirSync(dir).filter((n) => n.startsWith("kasasagi-sqlite-"));
    await vi.waitUntil(() => mine().length === 1, { timeout: 8000, interval: 5 });
    child.kill("SIGINT");
    expect(await ended).toBe("SIGINT");
    expect(mine()).toEqual([]);
  });
});

/** 読み終えるまでに何秒もかかる .sql */
function slowSql(): string {
  return Array.from(
    { length: 60_000 },
    (_, i) => `CREATE TABLE t${i} (id INTEGER PRIMARY KEY, a TEXT, b TEXT);`,
  ).join("\n");
}
