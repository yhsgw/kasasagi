// モデル → DDL → DB → 取り込みで、元の定義に戻ることを確かめる。
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { modelFromCatalog } from "../../src/core/catalog.ts";
import { generateDdl } from "../../src/core/ddl.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import type { Model } from "../../src/core/model.ts";
import { readCatalog } from "../../src/server/import.ts";
import { generateModel } from "../generate.ts";
import { builtinNamesModel, cyclicModel, trickyModel } from "../samples.ts";
import { HOSTS, withDatabase } from "./server.ts";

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
      const { model: back, skipped } = await importFrom(host, database, model.schema, model.name);
      expect(comparableForm(back)).toBe(comparableForm(model));
      expect(skipped).toEqual([]);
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
      const lines = skipped.map((s) => `${s.kind} ${s.name}`).sort();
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
          "ビュー item_names",
          "マテリアライズドビュー item_cache",
          "ルール items.items_rule",
          "関数・プロシージャ touch()",
          "外部キー items.items_other_fkey",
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
      const state = async () =>
        (await db.query("select md5(string_agg(c::text, '' order by oid)) as hash from pg_class c")).rows[0]
          .hash;
      const before = await state();
      await importFrom(host, database, "public");
      expect(await state()).toBe(before);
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

const UNSUPPORTED = `
  create extension btree_gist;
  create schema other; create table other.t (id int primary key);
  create type mood as enum ('good', 'bad');
  create domain email as varchar(100) check (value like '%@%');
  create sequence loose_seq;
  create table parent (id int primary key);
  create table child (extra int) inherits (parent);
  create table customized (id int generated always as identity (start with 100 increment by 10));
  create table items (
    id serial primary key,
    parent_id int, other_id int references other.t,
    code text, label text collate "C", mail email, feeling mood,
    price int check (price > 0), doubled int generated always as (price * 2) stored,
    during tstzrange,
    constraint items_other_fkey foreign key (other_id) references other.t,
    constraint items_parent_fkey foreign key (parent_id) references parent match full deferrable,
    constraint items_code_key unique nulls not distinct (code),
    constraint items_no_overlap exclude using gist (code with =, during with &&)
  );
  alter table items drop constraint items_other_id_fkey;
  alter table items enable row level security;
  create policy items_policy on items using (true);
  create index items_expr on items (lower(code));
  create index items_part on items (code) where price > 1;
  create index items_hash on items using hash (code);
  create index items_pattern on items (code text_pattern_ops);
  create index items_include on items (code) include (label);
  create index items_nulls on items (code desc nulls last);
  create statistics items_stats on code, label from items;
  create function touch() returns trigger language plpgsql as 'begin return new; end';
  create trigger items_trigger before update on items for each row execute function touch();
  create rule items_rule as on delete to items do instead nothing;
  create view item_names as select code from items;
  create materialized view item_cache as select code from items;
  create table logs (at date not null) partition by range (at);
  alter table logs enable row level security;
  create table logs_2026 partition of logs for values from ('2026-01-01') to ('2027-01-01');
  create table "bad\nname" (id int);
`;
