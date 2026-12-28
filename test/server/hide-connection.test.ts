// 取り込みの失敗の文に、接続先と認証情報が入らないことを、日英の両方で確かめる。
import { createServer, type Server } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { DATABASES } from "../../src/core/model.ts";
import { LANGUAGES } from "../../src/i18n/languages.ts";
import { message, type Text, translator } from "../../src/i18n/message.ts";
import { receivedText } from "../../src/i18n/received.ts";
import { createApp } from "../../src/server/app.ts";
import {
  type ConnectionInput,
  explainConnection,
  hideConnection,
  LOCAL_FROM_CONTAINER,
} from "../../src/server/import/connection.ts";
import { Places } from "../../src/server/places.ts";

const SECRET = {
  host: "db.himitsu.example",
  port: "",
  database: "shop",
  user: "dareka",
  password: "pa$$(w0rd)",
  tls: "" as const,
};
const LEAKS = ["himitsu", "dareka", "w0rd", "192.0.2.7", "2001:db8"];
const raw = `no entry for host "192.0.2.7", user "dareka", at db.himitsu.example [2001:db8::7] pa$$(w0rd)`;

const leaked = (text: Text, input: ConnectionInput = SECRET) => {
  const hidden = hideConnection(text, input);
  // 送る組と、どの言語の文にも残らない
  const seen = [JSON.stringify(hidden), ...LANGUAGES.map((l) => translator(l).say(hidden))].join("\n");
  return LEAKS.filter((x) => seen.includes(x));
};

describe("値の中から除く", () => {
  test.each<[string, Text]>([
    ["DB が返した文", raw],
    ["値", message("source.failed", { reason: raw })],
    ["並び", message("source.noSchema", { name: raw, names: ["a", raw, { code: raw }] })],
    ["入れ子", message("source.failed", { reason: message("source.badPort") })],
    [
      "深い入れ子",
      message("common.sentences", { before: message("source.failed", { reason: raw }), after: raw }),
    ],
    [
      "地の文と分けた値",
      message("common.goTo", { name: { code: message("source.failed", { reason: raw }) } }),
    ],
    ["できあがった文", message("source.failed", { reason: { each: { ja: raw, en: raw } } })],
  ])("%s", (_title, text) => {
    expect(leaked(text)).toEqual([]);
  });

  test("数の値と同じ番号でも残さない", () => {
    const text = message("file.newVersion", { version: 987654, known: 1 });
    expect(JSON.stringify(hideConnection(text, { password: "987654" }))).not.toContain("987654");
  });

  test("決まった文と鍵は変えない。値の形は、受け取る側で使える", () => {
    const texts = [LOCAL_FROM_CONTAINER, message("source.noSchema", { name: "x", names: ["public", "a.b"] })];
    for (const text of texts) {
      const hidden = hideConnection(text, { ...SECRET, host: "localhost", user: "DB", password: "source" });
      expect(hidden).toEqual(text);
      expect(receivedText(JSON.parse(JSON.stringify(hidden)))).toEqual(text);
    }
  });

  test("環境変数で渡した接続先も除く", () => {
    vi.stubEnv("PGPASSWORD", "kankyou-himitsu");
    vi.stubEnv("MYSQL_USER", "dareka");
    expect(leaked(message("source.failed", { reason: "kankyou-himitsu dareka" }), {})).toEqual([]);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
});

test("つながらない理由は、どれも接続先の値を持たない", () => {
  for (const code of ["ENOTFOUND", "ETIMEDOUT", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT"])
    expect(JSON.stringify(explainConnection(code, "PGSSLROOTCERT"))).toMatch(
      /^\{"key":"source\.\w+"(,"params":\{"variable":"PGSSLROOTCERT"\})?\}$/,
    );
});

describe("API の応答", () => {
  // 接続してきたら、相手の名前を含む失敗を返すサーバー
  let server: Server;
  let port = 0;
  beforeAll(async () => {
    server = createServer((socket) => {
      socket.on("error", () => undefined);
      const text = `SFATAL\0CXX000\0Mno pg_hba.conf entry for ${raw.replace(SECRET.host, "127.0.0.1")}\0\0`;
      const [pg, size] = [Buffer.from(text), Buffer.alloc(5)];
      size.write("E");
      size.writeUInt32BE(pg.length + 4, 1);
      socket.once("data", () => socket.end(Buffer.concat([size, pg])));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => {
    server.close();
  });

  const send = async (database: string, connection: object) => {
    const logs: unknown[] = [];
    const body = { database, name: "x", schema: "public", connection: { ...SECRET, ...connection } };
    const headers = { host: "127.0.0.1:5178", "x-kasasagi-token": "t", origin: "http://127.0.0.1:5178" };
    const app = createApp({
      places: new Places(),
      token: "t",
      publicPort: 5178,
      log: (text) => logs.push(text),
    });
    const res = await app.request("http://127.0.0.1:5178/api/import", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const logged = JSON.stringify(logs);
    return { status: res.status, body: (await res.json()) as { error: unknown }, logged };
  };

  test("DB が返した文に入っていても、日英とも出さない", async () => {
    const found = await send("postgresql", { host: "127.0.0.1", port: String(port) });
    expect(found.status).toBe(502);
    const text = receivedText(found.body.error);
    expect(translator("ja").say(text)).toMatch(/^取り込めませんでした: no pg_hba\.conf entry for .*\*\*\*/);
    expect(translator("en").say(text)).toMatch(/^Import failed: no pg_hba\.conf entry for .*\*\*\*/);
    const seen = JSON.stringify(found);
    expect([...LEAKS, "127.0.0.1"].filter((x) => seen.includes(x))).toEqual([]);
  });

  test.each(DATABASES)("失敗の理由は、鍵と値の組で返る: %s", async (database) => {
    const found = await send(database, { host: "127.0.0.1", port: "x" });
    expect(found.status).toBe(502);
    expect(found.body.error).toEqual({ key: expect.stringMatching(/^source\./) });
    expect(found.logged).toBe("[]");
  });

  test.each([
    ["postgresql", "PGPORT"],
    ["mysql", "MYSQL_TCP_PORT"],
    ["mariadb", "MYSQL_TCP_PORT"],
  ])("%s: 番号でない環境変数の %s でも、待ち続けずに理由を返す", async (database, variable) => {
    vi.stubEnv(variable, "himitsu");
    const found = await send(database, { host: "127.0.0.1", port: "" });
    vi.unstubAllEnvs();
    expect(found).toMatchObject({ status: 502, body: { error: { key: "source.badPort" } }, logged: "[]" });
  });

  test("思わぬ失敗の記録には、種類だけを残す", async () => {
    const logs: Text[] = [];
    const places = new Places();
    const error = Object.assign(new Error(raw), { code: "EWHAT", path: SECRET.host });
    vi.spyOn(places, "listRecent").mockRejectedValue(error);
    const app = createApp({ places, token: "t", publicPort: 5178, log: (text) => logs.push(text) });
    const headers = { host: "127.0.0.1:5178", "x-kasasagi-token": "t", origin: "http://127.0.0.1:5178" };
    const res = await app.request("http://127.0.0.1:5178/api/recent", { headers });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { key: "server.failedCode", params: { code: "EWHAT" } } });
    expect(logs.map((text) => (["ja", "en"] as const).map((l) => translator(l).say(text)))).toEqual([
      ["エラー: Error (EWHAT)", "Error: Error (EWHAT)"],
    ]);
  });
});
