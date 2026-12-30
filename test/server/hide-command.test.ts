// コマンドの標準出力と標準エラーに、接続先、利用者の名前、パスワード、証明書の場所が出ないことを、日英の両方で確かめる。
// 本物の DB との接続は test/db/command.test.ts で確かめる。
import { readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { run } from "../../src/cli/command.ts";
import { serializeModel } from "../../src/core/file.ts";
import { emptyModel } from "../../src/core/model.ts";
import { LANGUAGES, type Language } from "../../src/i18n/languages.ts";
import { JAPANESE } from "../japanese.ts";

const LOGIN = { PGUSER: "dareka", PGPASSWORD: "pa$$(w0rd)" };
const LEAKS = ["dareka", "w0rd", "himitsu", "127.0.0.1", "192.0.2.7", "2001:db8"];
const REASON =
  'no entry for host "192.0.2.7", user "dareka", at 127.0.0.1 [2001:db8::7] pa$$(w0rd) {name} \n::error::x\u001b[2J';

// 接続してきたら、相手の名前を含む失敗を返すサーバー
let server: Server;
let dir: string;
let file: string;
let port: string;
beforeAll(async () => {
  server = createServer((socket) => {
    socket.on("error", () => undefined);
    const [text, head] = [Buffer.from(`SFATAL\0CXX000\0M${REASON}\0\0`), Buffer.alloc(5)];
    head.write("E");
    head.writeUInt32BE(text.length + 4, 1);
    socket.once("data", () => socket.end(Buffer.concat([head, text])));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = String((server.address() as { port: number }).port);
  dir = await mkdtemp(join(tmpdir(), "hide-"));
  file = join(dir, "a.kasasagi.json");
  const tables = [{ name: "t", columns: [{ name: "a", type: "integer" }] }];
  await writeFile(file, serializeModel({ ...emptyModel("x"), tables }));
});
afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function command(language: Language, env: Record<string, string>, ...args: string[]) {
  vi.unstubAllEnvs();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let [out, err] = ["", ""];
  const output = {
    stdout: (text: string) => {
      out += text;
    },
    stderr: (text: string) => {
      err += text;
    },
  };
  const code = await run(args, output, language);
  const log = JSON.stringify(logged.mock.calls);
  logged.mockRestore();
  return { code, out, err, log };
}

describe.each(LANGUAGES)("%s", (language) => {
  test.each([
    ["compare", "text"],
    ["compare", "markdown"],
    ["compare", "json"],
    ["alter", "text"],
    ["alter", "json"],
    ["import", "text"],
    ["import", "json"],
  ])("%s --format %s: つながらない理由に出さない", async (name, format) => {
    const target = name === "import" ? [join(dir, "new.kasasagi.json"), "--database", "postgresql"] : [file];
    const verified = { PGSSLMODE: "verify-full", PGSSLROOTCERT: "/himitsu/ca.pem" };
    const cases: Record<string, string>[] = [
      { PGHOST: "127.0.0.1", PGPORT: port },
      { PGHOST: "db.himitsu.invalid" },
      { PGHOST: "127.0.0.1", PGPORT: port, ...verified },
      { PGHOST: "127.0.0.1", PGPORT: port, PGSSLROOTCERT: "/himitsu/ca.pem" },
      { PGHOST: "127.0.0.1", PGPORT: port, PGSSLMODE: "himitsu" },
    ];
    for (const env of cases) {
      const found = await command(
        language,
        { ...LOGIN, ...env },
        name,
        ...target,
        "--db",
        "--format",
        format,
      );
      expect(found).toMatchObject({ code: 2, out: "", log: "[]" });
      expect(LEAKS.filter((x) => found.err.includes(x))).toEqual([]);
      expect(JAPANESE.test(found.err)).toBe(language === "ja");
      // 理由は 1 行に収まり、端末や CI への命令にならない
      expect(found.err).toMatch(/^[^\p{Cc}\p{Zl}\p{Zp}]+\n$/u);
      expect(readdirSync(dir)).toEqual(["a.kasasagi.json"]);
    }
  });

  test("DB が返した文は、伏せたうえで、訳さずに添える", async () => {
    const env = { ...LOGIN, PGHOST: "127.0.0.1", PGPORT: port };
    const { err } = await command(language, env, "compare", file, "--db");
    expect(err).toContain(
      'no entry for host "***", user "***", at *** [***] *** {name} \\n::error::x\\u001b[2J',
    );
  });

  test("引数で渡された認証情報は、断るときにも出さない", async () => {
    for (const args of [
      ["compare", file, "--db", "--password=himitsu"],
      ["alter", file, "--db", "-phimitsu"],
      ["compare", "postgres://dareka:himitsu@db.example/app"],
      ["import", file, "--database", "postgresql", "--db", "--password", "himitsu"],
      ["import", file, "--database=himitsu", "--db"],
      ["import", file, "--database", "sqlite", "--from", "sqlite://dareka:himitsu@x"],
      ["himitsu"],
      ["check", file, "himitsu"],
    ]) {
      const found = await command(language, {}, ...args);
      expect(found).toMatchObject({ code: 2, out: "", log: "[]" });
      expect(LEAKS.filter((x) => found.err.includes(x))).toEqual([]);
    }
  });
});
