// モデル → DDL → DB → 取り込みで、元の定義に戻ることを確かめる。
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";
import { describe, expect, test } from "vitest";
import { modelFromCatalog } from "../../src/core/dialects/postgresql/catalog.ts";
import { generateDdl } from "../../src/core/dialects/postgresql/ddl.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { itemsFrom, placeOf } from "../../src/core/not-imported.ts";
import { readCatalog, readForAlter } from "../../src/server/import/postgresql.ts";
import { differencesFrom, expectSampleComparison, sampleTables } from "../compare-samples.ts";
import { generateModel } from "../generate.ts";
import { written } from "../notes.ts";
import { builtinNamesModel, cyclicModel, trickyModel } from "../samples.ts";
import { makeCertificates } from "./certificates.ts";
import { enableTls, HOSTS, withDatabase } from "./server.ts";
import { UNSUPPORTED } from "./unsupported.ts";

const example = parseModel(
  readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8"),
);

/** DDL に残らない情報(型ドメイン、多重度の細かい区別、配置)を除いた形 */
function comparableForm(model: Model): string {
  return serializeModel({
    ...model,
    domains: [],
    layout: {},
    tables: model.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c) => ({
        ...c,
        domain: undefined,
        type: c.domain === undefined ? c.type : model.domains.find((d) => d.name === c.domain)?.type,
      })),
    })),
    relations: model.relations.map((r) => ({ ...r, childCardinality: "0..n" })),
  });
}

const importFrom = async (host: string, database: string, schema: string, name = "x") =>
  modelFromCatalog(name, await readCatalog({ host, database, user: "postgres" }, schema));

describe.each(HOSTS)("%s", (host) => {
  test.each<[string, Model]>([
    ["例", example],
    ["難しい組み合わせ", trickyModel()],
    ["public 以外のスキーマ", trickyModel("Sales 部")],
    ["循環する参照", cyclicModel()],
    ["組み込みと同じ名前", builtinNamesModel()],
    ["100 テーブル", generateModel(100)],
  ])("往復すると元の定義に一致する: %s", async (_title, model) => {
    await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(model));
      const { model: back, skipped } = await importFrom(host, database, model.schema as string, model.name);
      expect(comparableForm(back)).toBe(comparableForm(model));
      expect(skipped).toEqual([]);
      expect(differencesFrom(model, back)).toEqual([]);
    });
  });

  test("人が書いたままの型とデフォルトを、DB の書き直したものと比べられる", async () => {
    await withDatabase(host, async (db, database) => {
      const { model, sql } = sampleTables("postgresql");
      await db.query(sql);
      const { model: back, skipped } = await importFrom(host, database, "public");
      expectSampleComparison(model, back, skipped);
    });
  });

  test("多重度は、子の側のユニーク制約から決める", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(trickyModel()));
      const { model } = await importFrom(host, database, "public");
      const byName = Object.fromEntries(model.relations.map((r) => [r.name, r.childCardinality]));
      expect(byName).toEqual({ self: "0..1", meisai_fk: "0..n", composite: "0..n", previous: "0..n" });
    });
  });

  test("取り込めないものを、黙って落とさずに知らせる", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(UNSUPPORTED);
      const { model, skipped } = await importFrom(host, database, "public");
      expect(model.tables.map((t) => t.name)).toEqual(["child", "customized", "items", "logs", "parent"]);
      expect(model.views.map((v) => v.name)).toEqual(["item_cache", "item_names"]);
      const lines = written(skipped)
        .map((s) => `${s.kind} ${s.name}`)
        .sort();
      expect(lines).toEqual(
        [
          "CHECK 制約 items.items_price_check",
          "DOMAIN email",
          "インデックス items_expr",
          "インデックス items_hash",
          "インデックス items_part",
          "インデックス items_pattern",
          "インデックスの指定 items_include",
          "インデックスの指定 items_nulls",
          "シーケンス loose_seq",
          "テーブル bad\nname",
          "テーブルの指定 items",
          "テーブルの指定 logs",
          "トリガー items.items_trigger",
          "パーティション logs_2026",
          "パーティションの定義 logs",
          "ルール items.items_rule",
          "関数・プロシージャ touch()",
          "外部キー items.items_other_fkey",
          "拡張 btree_gist",
          "拡張統計情報 items_stats",
          "継承 child",
          "行レベルセキュリティのポリシー items.items_policy",
          "採番の指定 customized.id",
          "照合順序 items.label",
          "制約の指定 items.items_code_key",
          "制約の指定 items.items_parent_fkey",
          "制約の指定 items.items_parent_fkey",
          "生成列の式 items.doubled",
          "独自の型 mood",
          "排他制約 items.items_no_overlap",
        ].sort(),
      );
      // 改名していないのに、改名したようには出さない
      const placed = itemsFrom(model, skipped).map((i) => placeOf(i, "postgresql"));
      expect(placed.filter((p) => p.imported !== undefined)).toEqual([]);
      expect(placed).toContainEqual({ name: "items.items_stats" });
      const items = model.tables.find((t) => t.name === "items");
      expect(items?.columns.find((c) => c.name === "mail")).toEqual({ name: "mail", domain: "email" });
      expect(model.domains).toEqual([{ name: "email", type: "varchar(100)" }]);
      expect(items?.columns.find((c) => c.name === "feeling")?.type).toBe("public.mood");
    });
  });

  test("既存のコメントは、1 行目を論理名、残りをコメントとして読む", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(`create table t (a int, b int, c int, d int);
        comment on table t is '名前'; comment on column t.a is E' 前後の空白 \\r\\n説明\\n続き';
        comment on column t.b is E'タブ\\tを含む'; comment on column t.c is E'\\n説明だけ'; `);
      const { model } = await importFrom(host, database, "public");
      expect(model.tables[0]).toMatchObject({
        logicalName: "名前",
        columns: [
          { logicalName: "前後の空白", comment: "説明\n続き" },
          { comment: "タブ\tを含む" },
          { comment: "説明だけ" },
          { name: "d" },
        ],
      });
    });
  });

  test("スキーマがなければ、あるものを示す。空のスキーマは空のモデルになる", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query('create schema "app"');
      await expect(importFrom(host, database, "nothing")).rejects.toThrow(
        /「nothing」がありません.*app、public/,
      );
      expect((await importFrom(host, database, "app")).model.tables).toEqual([]);
    });
  });

  test("DB には何も書き込まない", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(generateDdl(example));
      // PostgreSQL が裏で動かす掃除(autovacuum)は、ほかのテストが DB を作って消すだけでも、共有の表の統計を
      // 書き換える。その列だけを除いて比べる
      const statistics = "{relpages,reltuples,relallvisible,relallfrozen,relfrozenxid,relminmxid}";
      const state = async () =>
        (
          await db.query(
            "select md5(string_agg((to_jsonb(c) - $1::text[])::text, '' order by oid)) as hash from pg_class c",
            [statistics],
          )
        ).rows[0].hash;
      const before = await state();
      await importFrom(host, database, "public");
      expect(await state()).toBe(before);
    });
  });
});

describe("専用の認証局を使う DB(CA 証明書の指定)", () => {
  const host = HOSTS[1] as string;

  test("指定した認証局の証明書なら接続し、別の認証局なら断る", async () => {
    await withDatabase(host, async (db, database) => {
      const certificates = await enableTls(db, host);
      const dir = await mkdtemp(join(tmpdir(), "ca-"));
      const env = { ...process.env };
      const write = async (name: string, text: string) => {
        await writeFile(join(dir, name), text);
        return join(dir, name);
      };
      const read = (tls: "" | "encrypt" | "verify") =>
        readCatalog({ host, database, user: "postgres", tls }, "public");
      try {
        await read("encrypt");
        await expect(read("verify")).rejects.toThrow(/証明書を確かめられません.*PGSSLROOTCERT/);

        process.env.PGSSLROOTCERT = await write("ca.pem", certificates.ca);
        await read("verify");
        process.env.PGSSLMODE = "verify-full";
        await read("");
        delete process.env.PGSSLMODE;

        process.env.PGSSLROOTCERT = await write("other.pem", certificates.other);
        await expect(read("verify")).rejects.toThrow("証明書を確かめられません");
        // 証明書を確かめない接続では、ファイルを使わない
        await read("encrypt");

        process.env.PGSSLROOTCERT = await write("bad.pem", "証明書ではない");
        await expect(read("verify")).rejects.toThrow(/CA 証明書.*PGSSLROOTCERT/);
        process.env.PGSSLROOTCERT = join(dir, "none.pem");
        await expect(read("verify")).rejects.toThrow(/CA 証明書.*PGSSLROOTCERT/);
        // system は、Node.js が信頼する認証局を指す。テスト用の認証局は入っていない
        process.env.PGSSLROOTCERT = "system";
        await expect(read("verify")).rejects.toThrow("証明書を確かめられません");
      } finally {
        process.env = env;
        await rm(dir, { recursive: true });
        await db.query("alter system reset all");
        await db.query("select pg_reload_conf()");
      }
    });
  });
});

describe("環境変数で決まる、通信の暗号化", () => {
  const model = async (dir: string, host: string, database: string) => {
    const path = join(dir, "x.kasasagi.json");
    await writeFile(path, serializeModel((await importFrom(host, database, "public")).model));
    return path;
  };
  /** NODE_EXTRA_CA_CERTS は起動のときにだけ読まれるので、別のプロセスで動かす */
  const command = (name: string, path: string, env: Record<string, string>) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["src/cli/main.ts", name, path, "--db", "--lang", "ja"],
      { env: { PATH: process.env.PATH, PGUSER: "postgres", ...env }, encoding: "utf8" },
    );
    return { status, stdout, stderr };
  };
  const refused = (reason: string) => ({
    status: 2,
    stdout: "",
    stderr: expect.stringContaining(reason),
  });
  // 0 は、つながって比べ、違いがなかった結果。alter は、このときも要約を標準エラーに出す
  const connected = { status: 0 };
  /** 接続のたびに、暗号化されているかを DB の側で記録する。返す関数は、前に読んだあとの記録を返す */
  const recordConnections = async (db: pg.Client) => {
    await db.query(`
      create schema log;
      create table log.connections (encrypted boolean);
      create function log.record() returns event_trigger language plpgsql as $$ begin
        insert into log.connections select ssl from pg_stat_ssl where pid = pg_backend_pid();
      end $$;
      create event trigger record on login execute function log.record()`);
    return async () =>
      (await db.query("with old as (delete from log.connections returning encrypted) select * from old"))
        .rows;
  };
  const encrypted = [{ encrypted: true }];
  const plain = [{ encrypted: false }];

  test("PGSSLROOTCERT=system だけなら、Node.js が信頼する認証局で、証明書とホスト名を確かめる", async () => {
    const host = HOSTS[1] as string;
    await withDatabase(host, async (db, database) => {
      await db.query("create table a (id integer primary key)");
      const connections = await recordConnections(db);
      const certificates = await enableTls(db, host);
      const dir = await mkdtemp(join(tmpdir(), "ca-"));
      try {
        const path = await model(dir, host, database);
        const ca = join(dir, "ca.pem");
        await writeFile(ca, certificates.ca);
        await connections();
        const base = { PGHOST: host, PGDATABASE: database };
        const system = { ...base, PGSSLROOTCERT: "system" };
        for (const name of ["compare", "alter"]) {
          for (const env of [system, { ...system, PGSSLMODE: "" }]) {
            expect(command(name, path, env)).toEqual(refused("サーバーの証明書を確かめられませんでした"));
            expect(await connections()).toEqual([]);
            expect(command(name, path, { ...env, NODE_EXTRA_CA_CERTS: ca })).toMatchObject(connected);
            expect(await connections()).toEqual(encrypted);
          }
        }
        // 証明書に書いていない名前では、つながらない
        const { address } = await lookup(host);
        expect(command("compare", path, { ...system, PGHOST: address, NODE_EXTRA_CA_CERTS: ca })).toEqual(
          refused("証明書の名前が、接続先のホスト名と一致しません"),
        );
        expect(await connections()).toEqual([]);

        // どちらも指定がないときは暗号化せず、PGSSLMODE を指定したときは、その指定のまま
        for (const [env, expected] of [
          [base, plain],
          [{ ...base, PGSSLMODE: "" }, plain],
          [{ ...base, PGSSLROOTCERT: ca, PGSSLMODE: "disable" }, plain],
          [{ ...base, PGSSLROOTCERT: ca, PGSSLMODE: "no-verify" }, encrypted],
          [{ ...system, PGSSLMODE: "disable" }, plain],
          [{ ...system, PGSSLMODE: "no-verify" }, encrypted],
        ] as const) {
          expect(command("compare", path, env)).toMatchObject(connected);
          expect(await connections()).toEqual(expected);
        }
      } finally {
        await rm(dir, { recursive: true });
        await db.query("alter system reset all");
        await db.query("select pg_reload_conf()");
      }
    });
  });

  test("PGSSLROOTCERT に CA 証明書のファイルだけなら、その認証局で、証明書とホスト名を確かめる", async () => {
    const host = HOSTS[1] as string;
    await withDatabase(host, async (db, database) => {
      await db.query("create table a (id integer primary key)");
      const connections = await recordConnections(db);
      const certificates = await enableTls(db, host);
      const dir = await mkdtemp(join(tmpdir(), "ca-"));
      const write = async (name: string, text: string) => {
        await writeFile(join(dir, name), text);
        return join(dir, name);
      };
      try {
        const path = await model(dir, host, database);
        const ca = await write("ca.pem", certificates.ca);
        const { address } = await lookup(host);
        await connections();
        const base = { PGHOST: host, PGDATABASE: database };
        const cases: [Record<string, string>, string][] = [
          [{ PGSSLROOTCERT: await write("other.pem", certificates.other) }, "証明書を確かめられませんでした"],
          [{ PGSSLROOTCERT: ca, PGHOST: address }, "証明書の名前が、接続先のホスト名と一致しません"],
          [{ PGSSLROOTCERT: await write("bad.pem", "証明書ではない") }, "CA 証明書のファイルを読めません"],
          [{ PGSSLROOTCERT: join(dir, "none.pem") }, "CA 証明書のファイルを読めません"],
          // 始まりの行だけがあり、中身が壊れている
          [
            { PGSSLROOTCERT: await write("broken.pem", certificates.ca.replace(/\n[^-]+\n/, "\nAAAA\n")) },
            "証明書を確かめられませんでした",
          ],
        ];
        for (const name of ["compare", "alter"]) {
          for (const env of [{}, { PGSSLMODE: "" }] as Record<string, string>[]) {
            expect(command(name, path, { ...base, PGSSLROOTCERT: ca, ...env })).toMatchObject(connected);
            expect(await connections()).toEqual(encrypted);
          }
          for (const [env, reason] of cases) {
            expect(command(name, path, { ...base, ...env })).toEqual(refused(reason));
            expect(await connections()).toEqual([]);
          }
        }
      } finally {
        await rm(dir, { recursive: true });
        await db.query("alter system reset all");
        await db.query("select pg_reload_conf()");
      }
    });
  });

  test("PGSSLMODE が知らない値なら、接続せずに止まる。画面でほかの設定を選んだときは見ない", async () => {
    const host = HOSTS[1] as string;
    await withDatabase(host, async (db, database) => {
      await db.query("create table a (id integer primary key)");
      const connections = await recordConnections(db);
      const certificates = await enableTls(db, host);
      const dir = await mkdtemp(join(tmpdir(), "ca-"));
      const env = { ...process.env };
      try {
        const path = await model(dir, host, database);
        const ca = join(dir, "ca.pem");
        await writeFile(ca, certificates.ca);
        await connections();
        const base = { PGHOST: host, PGDATABASE: database };
        const reason = "環境変数 PGSSLMODE の値が正しくありません";
        for (const name of ["compare", "alter"]) {
          for (const PGSSLMODE of [
            "VERIFY-FULL",
            "Disable",
            "verify_full",
            " verify-full",
            "require ",
            " ",
          ]) {
            expect(command(name, path, { ...base, PGSSLMODE })).toEqual(refused(reason));
          }
          // 値は出さない。証明書の指定があっても同じ
          const wrong = command(name, path, { ...base, PGSSLMODE: "himitsu", PGSSLROOTCERT: ca });
          expect(wrong).toEqual(refused(reason));
          expect(JSON.stringify(wrong)).not.toContain("himitsu");
        }
        expect(await connections()).toEqual([]);

        Object.assign(process.env, { PGSSLMODE: "himitsu", PGSSLROOTCERT: ca });
        const read = (tls: "" | "off" | "encrypt" | "verify") =>
          readCatalog({ host, database, user: "postgres", tls }, "public");
        for (const [tls, expected] of [
          ["off", plain],
          ["encrypt", encrypted],
          ["verify", encrypted],
        ] as const) {
          await read(tls);
          expect(await connections()).toEqual(expected);
        }
        await expect(read("")).rejects.toThrow(reason);
        expect(await connections()).toEqual([]);
      } finally {
        process.env = env;
        await rm(dir, { recursive: true });
        await db.query("alter system reset all");
        await db.query("select pg_reload_conf()");
      }
    });
  });

  test("Unix ソケットの DB には、PGSSLMODE を省いていれば、暗号化を求めずにつなぐ", async () => {
    const host = HOSTS[1] as string;
    await withDatabase(host, async (db, database) => {
      const connections = await recordConnections(db);
      const dir = await mkdtemp(join(tmpdir(), "socket-"));
      const env = { ...process.env };
      // DB は別のコンテナにあるので、ここで開いた本物のソケットから中継する
      const relay = createServer((from) => {
        const to = connect(5432, host);
        for (const socket of [from, to]) {
          socket.on("error", () => undefined);
          socket.on("close", () => {
            from.destroy();
            to.destroy();
          });
        }
        from.pipe(to).pipe(from);
      });
      try {
        await new Promise<void>((done) => relay.listen(join(dir, ".s.PGSQL.5432"), done));
        const login = { database, user: "postgres" };
        await writeFile(join(dir, "bad.pem"), "証明書ではない");
        for (const PGSSLROOTCERT of ["system", join(dir, "bad.pem"), join(dir, "none.pem")]) {
          for (const PGSSLMODE of [undefined, ""]) {
            process.env = { ...env, PGSSLROOTCERT, ...(PGSSLMODE === undefined ? {} : { PGSSLMODE }) };
            // 入力でも、環境変数でも
            await readCatalog({ ...login, host: dir }, "public");
            expect(await connections()).toEqual(plain);
            process.env.PGHOST = dir;
            await readForAlter({ ...login, tls: "" }, "public");
            expect(await connections()).toEqual(plain);
            // 入力したホストが先
            await expect(readCatalog({ ...login, host }, "public")).rejects.toThrow();
            expect(await connections()).toEqual([]);
          }
        }
        // はっきり指定したときは、その指定のまま
        process.env = { ...env, PGSSLROOTCERT: "system", PGSSLMODE: "verify-full" };
        await expect(readCatalog({ ...login, host: dir }, "public")).rejects.toThrow(
          "暗号化(TLS)に対応していません",
        );
        await expect(readCatalog({ ...login, host: dir, tls: "verify" }, "public")).rejects.toThrow(
          "暗号化(TLS)に対応していません",
        );
        expect(await connections()).toEqual([]);
      } finally {
        process.env = env;
        await new Promise((done) => relay.close(done));
        await rm(dir, { recursive: true });
      }
    });
  });

  test("画面で選んだ設定は、そのまま使う", async () => {
    const host = HOSTS[1] as string;
    await withDatabase(host, async (db, database) => {
      await enableTls(db, host);
      const env = { ...process.env };
      const read = (tls: "" | "off" | "encrypt" | "verify") =>
        readCatalog({ host, database, user: "postgres", tls }, "public");
      try {
        process.env.PGSSLROOTCERT = "system";
        await read("off");
        await read("encrypt");
        await expect(read("verify")).rejects.toThrow("証明書を確かめられません");
        // 「環境変数に従う」
        await expect(read("")).rejects.toThrow(/証明書を確かめられません.*PGSSLROOTCERT/);
      } finally {
        process.env = env;
        await db.query("alter system reset all");
        await db.query("select pg_reload_conf()");
      }
    });
  });

  test("暗号化に対応していないサーバーには、平文でつながずに失敗する", async () => {
    const host = HOSTS[0] as string;
    await withDatabase(host, async (db, database) => {
      await db.query("create table a (id integer primary key)");
      const dir = await mkdtemp(join(tmpdir(), "ca-"));
      try {
        const path = await model(dir, host, database);
        const base = { PGHOST: host, PGDATABASE: database };
        const ca = join(dir, "ca.pem");
        await writeFile(ca, (await makeCertificates(host)).ca);
        for (const name of ["compare", "alter"]) {
          expect(command(name, path, base)).toMatchObject(connected);
          for (const PGSSLROOTCERT of ["system", ca]) {
            expect(command(name, path, { ...base, PGSSLROOTCERT })).toEqual(
              refused("サーバーが暗号化(TLS)に対応していません"),
            );
            expect(command(name, path, { ...base, PGSSLROOTCERT, PGSSLMODE: "disable" })).toMatchObject(
              connected,
            );
          }
        }
      } finally {
        await rm(dir, { recursive: true });
      }
    });
  });
});

describe("接続情報の受け取り方(パスワードが必要な利用者)", () => {
  const host = HOSTS[0] as string;
  const user = "with_password";
  const password = randomBytes(12).toString("hex");

  test("画面からの入力、環境変数、~/.pgpass のどれでも接続でき、間違いは分かる言葉で返す", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(`drop role if exists ${user}; create role ${user} login password '${password}'`);
      // この利用者だけ、パスワードを確かめる設定にする(テスト用の DB なので、書き換えてよい)
      const { rows } = await db.query(
        "select setting, pg_read_file(setting) as text from pg_settings where name = 'hba_file'",
      );
      const original: string = rows[0].text;
      const write = async (text: string) => {
        const lines = text
          .trimEnd()
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => `(${db.escapeLiteral(l)})`);
        await db.query(
          `copy (select l from (values ${lines.join(",")}) v(l)) to '${rows[0].setting}' (format csv, delimiter E'\\x01', quote E'\\x02')`,
        );
        // 設定が読み直されるまで待つ
        const loaded = async () => (await db.query("select pg_conf_load_time()::text as at")).rows[0].at;
        const before = await loaded();
        await db.query("select pg_reload_conf()");
        await expect.poll(loaded, { timeout: 10_000, interval: 50 }).not.toBe(before);
      };
      await write(`host all ${user} all scram-sha-256\n${original}`);
      const dir = await mkdtemp(join(tmpdir(), "pgpass-"));
      const env = { ...process.env };
      try {
        const base = { host, database, user };
        await readCatalog({ ...base, password }, "public");
        await expect(readCatalog({ ...base, password: "wrong" }, "public")).rejects.toThrow(
          "ユーザー名かパスワードが違います",
        );
        await expect(readCatalog(base, "public")).rejects.toThrow("パスワードが必要です");
        // 途中で失敗しても、接続を残さない
        const open = () =>
          db.query("select from pg_stat_activity where application_name = 'kasasagi' or usename = $1", [
            user,
          ]);
        await expect.poll(async () => (await open()).rowCount, { timeout: 5_000 }).toBe(0);

        process.env.PGPASSWORD = password;
        await readCatalog(base, "public");
        delete process.env.PGPASSWORD;

        process.env.PGPASSFILE = join(dir, "pgpass");
        await writeFile(process.env.PGPASSFILE, `${host}:5432:${database}:${user}:${password}\n`, {
          mode: 0o600,
        });
        await readCatalog(base, "public");

        Object.assign(process.env, { PGHOST: host, PGDATABASE: database, PGUSER: user });
        await readCatalog({}, "public");
      } finally {
        process.env = env;
        await write(original);
        await rm(dir, { recursive: true });
      }
      await db.query(`drop role ${user}`);
    });
  });

  test("つながらないときの説明", async () => {
    const at = (more: object) =>
      readCatalog({ host, user: "postgres", database: "postgres", ...more }, "public");
    await expect(at({ port: "5999" })).rejects.toThrow("接続を断られました");
    await expect(at({ host: "no-such-host.invalid" })).rejects.toThrow("ホストが見つかりません");
    await expect(at({ database: "no_such_db" })).rejects.toThrow("データベースがありません");
    await expect(at({ port: "abc" })).rejects.toThrow("ポート番号が正しくありません");
    await expect(at({ tls: "verify" })).rejects.toThrow("暗号化(TLS)に対応していません");
  });
});

test.each(HOSTS)("%s: 権限のない利用者でも、取り込めなかったものの一覧は変わらない", async (host) => {
  await withDatabase(host, async (db, database) => {
    const user = `nothing_${process.pid}`;
    const password = randomBytes(12).toString("hex");
    await db.query(UNSUPPORTED);
    await db.query("revoke all on schema public from public");
    await db.query(`drop role if exists ${user}; create role ${user} login password '${password}'`);
    try {
      const see = async (as: string) =>
        modelFromCatalog("x", await readCatalog({ host, database, user: as, password }, "public")).skipped;
      const all = await see("postgres");
      expect(all.length).toBeGreaterThan(20);
      expect(await see(user)).toEqual(all);
    } finally {
      await db.query(`drop role if exists ${user}`);
    }
  });
});
