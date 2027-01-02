// 取り込めないことを、知らせるだけにする定義。PostgreSQL。
import { randomBytes } from "node:crypto";
import type pg from "pg";
import { describe, expect, test } from "vitest";
import { compareWith, judge, NO_RENAMES, type Other } from "../../src/core/compare/evaluate.ts";
import { formatReport } from "../../src/core/compare/report.ts";
import { TOLD_ONLY } from "../../src/core/dialects/notes.ts";
import { modelFromCatalog } from "../../src/core/dialects/postgresql/catalog.ts";
import { generateDdl } from "../../src/core/dialects/postgresql/ddl.ts";
import { reportImport, writeImport } from "../../src/core/import-report.ts";
import { itemsFrom, noticeLines, serializeNotImported, withNotice } from "../../src/core/not-imported.ts";
import { translator } from "../../src/i18n/message.ts";
import { readCatalog, readForAlter } from "../../src/server/import/postgresql.ts";
import { HOSTS, withDatabase } from "./server.ts";

type Login = { user: string; password?: string };
const look = async (host: string, database: string, schema = "public", login: Login = { user: "postgres" }) =>
  modelFromCatalog("x", await readCatalog({ host, database, ...login }, schema));
type Found = Awaited<ReturnType<typeof look>>;
const told = ({ skipped }: Found) =>
  skipped.filter((s) => TOLD_ONLY.includes(s.code)).map((s) => [s.code, s.name, s.detail, s.table]);
const otherOf = (found: Found): Other => ({ ...found, theirs: { kind: "database", database: "postgresql" } });
const compared = (found: Found) => {
  const other = otherOf(found);
  return judge({
    ...{ mine: found.model, file: "x.kasasagi.json", other, renames: NO_RENAMES },
    found: compareWith(found.model, other, NO_RENAMES),
    ...{ recorded: new Set<string>(), matched: new Set<string>(), reviewedFile: "x", ignore: [] },
  });
};

const BASE = `
  create table t (id int primary key, a text, b int, c int not null);
  create table p (id serial primary key, x int generated always as identity);
  create view v as select id, a from t;
  create materialized view m as select id, a from t;
  create function f() returns trigger language plpgsql as 'begin return new; end';
  create sequence loose;
`;
/** 足す定義と、増える知らせ。版によって作れないものは、作れるかを先に確かめる */
const CASES: [title: string, sql: string, expected: unknown[][], from?: number][] = [
  [
    "インデックスの照合順序",
    `create index i on t (b, a collate "C" desc); create unique index u on m (a collate "C")`,
    [
      ["indexCollation", "i", 'CREATE INDEX i ON public.t USING btree (b, a COLLATE "C" DESC)', "t"],
      ["indexCollation", "u", 'CREATE UNIQUE INDEX u ON public.m USING btree (a COLLATE "C")', "m"],
    ],
  ],
  [
    "図に入らないインデックスは、作る文の全体を知らせてあるので、重ねない",
    `create index i on t (lower(a) collate "C"); create index j on t using hash (a collate "C"); create index k on t (a collate "C") where b > 1`,
    [],
  ],
  [
    "必須の制約の NOT VALID",
    "alter table t add constraint nn not null b not valid",
    [["notNullOption", "t.b", "NOT VALID", "t"]],
    18,
  ],
  [
    "行レベルセキュリティの FORCE",
    "alter table t force row level security",
    [["rowSecurityOption", "t", "FORCE ROW LEVEL SECURITY", "t"]],
  ],
  [
    "トリガーの無効化",
    `create trigger on1 before insert on t for each row execute function f();
     create trigger off1 before insert on t for each row execute function f(); alter table t disable trigger off1;
     create trigger off2 before insert on t for each row execute function f(); alter table t enable replica trigger off2;
     create trigger off3 before insert on t for each row execute function f(); alter table t enable always trigger off3`,
    [
      ["triggerOption", "t.off1", "DISABLE", "t"],
      ["triggerOption", "t.off2", "ENABLE REPLICA", "t"],
      ["triggerOption", "t.off3", "ENABLE ALWAYS", "t"],
    ],
  ],
  [
    "REPLICA IDENTITY",
    `alter table t replica identity full; create table n (id int not null); alter table n replica identity nothing;
     create table "I x" (id int not null); create unique index "I y" on "I x" (id); alter table "I x" replica identity using index "I y"`,
    [
      ["replicaIdentity", "I x", 'USING INDEX "I y"', "I x"],
      ["replicaIdentity", "n", "NOTHING", "n"],
      ["replicaIdentity", "t", "FULL", "t"],
    ],
  ],
  [
    "権限。相手の名前は出さない。カラムのシーケンスは、そのテーブルにまとめる",
    `grant select on t, v to WHO; grant usage on sequence p_id_seq, p_x_seq, loose to WHO;
     grant update (id, a) on m to WHO; revoke execute on function f() from public`,
    [
      ["privileges", "f()", "", undefined],
      ["privileges", "loose", "", undefined],
      ["privileges", "m.a", "", "m"],
      ["privileges", "m.id", "", "m"],
      ["privileges", "p", "", "p"],
      ["privileges", "t", "", "t"],
      ["privileges", "v", "", "v"],
    ],
  ],
  [
    "付けてから取り消した権限は、付けていないのと同じ",
    "grant select on t to WHO; revoke select on t from WHO; grant select (a) on t to WHO; revoke select (a) on t from WHO",
    [],
  ],
  [
    "既定の権限",
    "alter default privileges grant select on tables to WHO; alter default privileges in schema public grant select on tables to WHO; alter default privileges in schema public grant usage on sequences to WHO; create schema s2; alter default privileges in schema s2 grant execute on functions to WHO",
    [
      ["defaultPrivileges", "SEQUENCES", "", undefined],
      ["defaultPrivileges", "TABLES", "", undefined],
    ],
  ],
  [
    "拡張。取り込むスキーマで使っていなくても、ほかのスキーマにあっても出す。初めからある plpgsql と、拡張が作ったものは出さない",
    "create extension btree_gist; create extension hstore; create schema ext; create extension unaccent schema ext",
    [
      ["extension", "btree_gist", "", undefined],
      ["extension", "hstore", "", undefined],
      ["extension", "unaccent", "", undefined],
    ],
  ],
  [
    "照合順序、全文検索、演算子",
    `create collation co (provider = icu, locale = 'ja');
     create text search configuration ts (copy = simple); create text search dictionary ts (template = simple);
     create operator === (leftarg = int, rightarg = int, function = int4eq, commutator = ====);
     create operator !! (rightarg = int, function = int4um)`,
    [
      ["collationDefinition", "co", "", undefined],
      ["textSearch", "ts", "CONFIGURATION", undefined],
      ["textSearch", "ts", "DICTIONARY", undefined],
      ["operator", "!!(integer)", "", undefined],
      ["operator", "===(integer, integer)", "", undefined],
    ],
  ],
  [
    "キャスト。ほかのスキーマだけのものは、知らせない",
    `create type pair as (x int); create function g(pair) returns int language sql as 'select 1';
     create cast (pair as int) with function g(pair);
     create schema o; create type o.pair as (x int); create function o.g(o.pair) returns int language sql as 'select 1';
     create cast (o.pair as int) with function o.g(o.pair);
     create function h(pair) returns o.pair language sql as 'select row(1)::o.pair'; create cast (pair as o.pair) with function h(pair);
     create cast (int as boolean) with inout`.replace(
      "create cast (int as boolean) with inout",
      "create cast (point as int) with inout",
    ),
    [
      ["cast", "point AS integer", "", undefined],
      ["cast", "public.pair AS integer", "", undefined],
      ["cast", "public.pair AS o.pair", "", undefined],
    ],
  ],
  [
    "イベントトリガーとパブリケーション。ほかのスキーマだけのものは、知らせない",
    `create function e() returns event_trigger language plpgsql as 'begin end'; create event trigger et on ddl_command_end execute function e();
     create schema o; create table o.z (id int primary key); create publication p_other for table o.z;
     create publication p_table for table t where (id > 1); create publication p_schema for tables in schema public;
     create publication p_all for all tables; create publication p_none`,
    [
      ["eventTrigger", "et", "", undefined],
      ["publication", "p_all", "", undefined],
      ["publication", "p_schema", "", undefined],
      ["publication", "p_table", "", undefined],
    ],
  ],
];

const withRole = async (db: pg.Client, run: (role: string, password: string) => Promise<void>) => {
  const role = `told_${process.pid}_${randomBytes(3).toString("hex")}`;
  const password = randomBytes(12).toString("hex");
  await db.query(`create role ${role} login password '${password}'`);
  try {
    await run(role, password);
  } finally {
    await db.query(`drop owned by ${role}; drop role ${role}`);
  }
};

describe.each(HOSTS)("%s", (host) => {
  test("特別な指定のない DB では、1 件も出ない", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(BASE);
      await db.query("create schema app; create table app.t (id int primary key)");
      for (const schema of ["public", "app"]) expect(told(await look(host, database, schema))).toEqual([]);
    });
  });

  test.each(CASES)("%s", async (_title, sql, expected, from = 0) => {
    await withDatabase(host, async (db, database) => {
      const [{ version }] = (
        await db.query("select current_setting('server_version_num')::int / 10000 as version")
      ).rows;
      if (version < from) return;
      await db.query(BASE);
      const before = await look(host, database);
      await withRole(db, async (role, password) => {
        await db.query(sql.replaceAll("WHO", role));
        const found = await look(host, database);
        expect(told(found)).toEqual(expected);
        // 権限のない利用者にも、同じに見える
        const seen = await look(host, database, "public", { user: role, password });
        expect(told(seen)).toEqual(expected);
        expect(seen.unsure).toBeUndefined();
        // 前からの知らせには、説明を足さない。足すと、確認済みのものがまた出る
        const reviewed = (f: Found) => compared(f).notCompared.filter((n) => TOLD_ONLY.includes(n.code));
        expect(reviewed(found)).toEqual([]);
        // 相手の名前は、どこにも出ない
        expect(JSON.stringify(found)).not.toContain(role);
        if (found.skipped.length - before.skipped.length !== expected.length) return;
        // 知らせるだけの定義しか増えていなければ、結果は変わらない
        expect(compared(found).result).toBe(compared(before).result);
        const t = translator("ja");
        expect(reportImport(otherOf(found), "x", t).result).toBe(
          reportImport(otherOf(before), "x", t).result,
        );
      });
    });
  });

  test("知らせるだけの定義しかなければ、結果は「違いなし」と「作った」のまま。記録と DDL には入る", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(
        `create table t (id int primary key, a text); create index i on t (a collate "C"); create extension hstore`,
      );
      const found = await look(host, database);
      const report = compared(found);
      expect([report.result, report.notCompared, report.information.map((n) => n.id)]).toEqual([
        "same",
        [],
        ["note:indexCollation:i", "note:extension:hstore"],
      ]);
      const t = translator("ja");
      expect(reportImport(otherOf(found), "x", t)).toMatchObject({ result: "created", notImported: [] });
      for (const text of [formatReport(report, "text", "ja"), writeImport(otherOf(found), "x", t)]) {
        expect(text).toContain("インデックスの照合順序 i: CREATE INDEX i ON public.t");
        expect(text).toContain("拡張 hstore");
        expect(text).not.toContain("見つかりませんでした");
      }
      const notImported = itemsFrom(found.model, found.skipped);
      const lines = noticeLines({ formatVersion: 1, database: "postgresql", notImported }, found.model);
      expect(lines.slice(1)).toEqual([
        '  Index collation t.i: CREATE INDEX i ON public.t USING btree (a COLLATE "C")',
        "  Extension hstore",
      ]);
    });
  });

  test("問い合わせを断られても、取り込みは続け、調べていないことを知らせる", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(BASE);
      await db.query("alter table t replica identity full; alter table t force row level security");
      await withRole(db, async (user, password) => {
        const before = await look(host, database, "public", { user, password });
        await db.query("revoke select on pg_publication, pg_event_trigger from public");
        const found = await look(host, database, "public", { user, password });
        expect(found.unsure).toEqual(["eventTrigger", "publication"]);
        expect(found.skipped.filter((s) => s.code === "notChecked")).toEqual([
          { code: "notChecked", name: "eventTrigger", detail: { code: "queryFailed" } },
          { code: "notChecked", name: "publication", detail: { code: "queryFailed" } },
        ]);
        expect(found.model).toEqual(before.model);
        expect(told(found)).toEqual(told(before));
        expect(told(found)).toHaveLength(2);
        expect(compared(found).result).toBe(compared(before).result);
      });
    });
  });

  test("変更用の SQL を作るときは、知らせるだけの定義を読まない", async () => {
    await withDatabase(host, async (db, database) => {
      await db.query(`${BASE}; create extension hstore`);
      const { catalog } = await readForAlter({ host, database, user: "postgres" }, "public");
      expect(modelFromCatalog("x", catalog).skipped.map((s) => s.code)).not.toContain("extension");
    });
  });

  test("つなぐための定義に書いた秘密は、どこにも出ない", async () => {
    await withDatabase(host, async (db, database) => {
      const dummies = ["zzhostzz", "zzuserzz", "zzpasszz", "zzdictzz"];
      await db.query(`
        ${BASE}
        create extension postgres_fdw;
        create server srv foreign data wrapper postgres_fdw options (host 'zzhostzz', dbname 'd');
        create user mapping for current_user server srv options (user 'zzuserzz', password 'zzpasszz');
        create foreign table ext (id int) server srv options (table_name 'zzpasszz');
        create publication pub for table t where (a <> 'zzpasszz');
        create text search dictionary td (template = simple, accept = false);
        alter text search dictionary td (accept = true);
        grant select on t to public;
        comment on publication pub is 'zzpasszz'; comment on extension postgres_fdw is 'zzpasszz'`);
      await db.query(
        "create subscription sub connection 'host=zzhostzz user=zzuserzz password=zzpasszz dbname=d' publication p with (connect = false, slot_name = none)",
      );
      try {
        const found = await look(host, database);
        expect(told(found).map(([code, name]) => `${code} ${name}`)).toEqual([
          "privileges t",
          "extension postgres_fdw",
          "textSearch td",
          "publication pub",
        ]);
        const notImported = itemsFrom(found.model, found.skipped);
        const record = { formatVersion: 1 as const, database: "postgresql" as const, notImported };
        const everywhere = [
          JSON.stringify(found),
          serializeNotImported(record),
          withNotice(generateDdl(found.model), noticeLines(record, found.model)),
          ...(["ja", "en"] as const).flatMap((language) => [
            ...(["text", "json", "markdown"] as const).map((f) => formatReport(compared(found), f, language)),
            writeImport(otherOf(found), "x", translator(language)),
            JSON.stringify(reportImport(otherOf(found), "x", translator(language))),
          ]),
        ].join("\n");
        expect(dummies.filter((d) => everywhere.includes(d))).toEqual([]);
      } finally {
        await db.query("drop subscription sub");
      }
    });
  });
});

test("先に決めてある短い上限を、延ばさない", { timeout: 40_000 }, async () => {
  const host = HOSTS[0] as string;
  await withDatabase(host, async (db, database) => {
    await db.query(`${BASE}; alter table t force row level security`);
    await db.query(`alter database ${database} set statement_timeout = '700ms'`);
    await db.query("begin; lock table pg_publication in access exclusive mode");
    const start = performance.now();
    const found = await look(host, database);
    const spent = performance.now() - start;
    await db.query("rollback");
    expect(found.unsure).toEqual(["publication"]);
    expect(told(found).map(([code]) => code)).toEqual(["rowSecurityOption"]);
    // 待つのは、まとめて 1 回と、1 種類で 1 回。延ばすと 12 秒かかる
    expect(spent).toBeLessThan(6000);
  });
});

test("知らせるだけの定義を読むのに時間がかかりすぎても、取り込みは続ける", { timeout: 40_000 }, async () => {
  const host = HOSTS[0] as string;
  await withDatabase(host, async (db, database) => {
    await db.query(`${BASE}; create extension hstore`);
    await db.query("begin; lock table pg_publication in access exclusive mode");
    const found = await look(host, database);
    await db.query("rollback");
    expect(found.unsure).toEqual(["publication"]);
    expect(told(found).map(([code]) => code)).toEqual(["extension"]);
    expect(found.model).toEqual((await look(host, database)).model);
  });
});
