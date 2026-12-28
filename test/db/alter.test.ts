// DB を変える SQL を、データのある本物の PostgreSQL に流す。
// 流した違いは 0 になり、流さなかった違い、データ、図にできない定義は、そのまま残る。
import { describe, expect, test } from "vitest";
import { emptyModel, type Model, type Relation, type Table } from "../../src/core/model.ts";
import { omittedOf, writeAlteration } from "../texts.ts";
import { applyAlter as apply, idsOf } from "./alter-run.ts";
import { HOSTS, withDatabase } from "./server.ts";

const column = (name: string, type: string, more: object = {}) => ({ name, type, ...more });
const id = column("id", "integer", { notNull: true });
const table = (name: string, ...columns: Table["columns"]): Table => ({
  name,
  columns: [id, ...columns],
  primaryKey: { columns: ["id"] },
});
const model = (tables: Table[], relations: Relation[] = []): Model => ({
  ...emptyModel("x"),
  tables,
  relations,
});
const reference = (child: string, columnName: string, parent: string): Relation => ({
  name: `${child}_${columnName}_fkey`,
  parent: { table: parent, columns: ["id"] },
  child: { table: child, columns: [columnName] },
  childCardinality: "0..n",
});

/** SQL の前の定義に、行を 3 つ入れておく */
const T =
  "create table t (id integer primary key, a integer, b varchar(10), c numeric(6,2) not null default 0);";
const ROWS = "insert into t values (1, 1, 'x', 1.5), (2, null, null, 2), (3, 3, '0123456789', 9999.99);";
const same = [column("a", "integer"), column("b", "varchar(10)")];
const last = column("c", "numeric(6,2)", { notNull: true, default: "0" });
const t = (...more: Table["columns"]) => table("t", ...same, last, ...more);
const replaced = (changed: Table["columns"][number]) =>
  table("t", ...[...same, last].map((c) => (c.name === changed.name ? changed : c)));

/** 「安全」としたものは、データのある表で必ず成功する */
const SAFE: [string, setup: string, mine: Model, sql: string | RegExp, check?: [string, unknown][]][] = [
  ["空にできる列を足す", "", model([t(column("d", "text"))]), "ADD COLUMN d text;"],
  [
    "定数のデフォルトがある、必須の列を足す",
    "",
    model([t(column("d", "varchar(5)", { notNull: true, default: "'new'" }))]),
    "ADD COLUMN d varchar(5) DEFAULT 'new' NOT NULL;",
    [["select distinct d from t", [{ d: "new" }]]],
  ],
  [
    "図にできない定義の多い表に、列を足す",
    `create function f() returns trigger language plpgsql as 'begin return new; end';
     create trigger g before insert or update on t for each row execute function f();
     create policy p on t using (a > 0); alter table t enable row level security; alter table t force row level security;
     create view v as select * from t; create rule r as on delete to t do instead nothing;
     alter table t add check (a > 0); create index i on t (a) where b = 'x'; create index j on t ((a + 1));`,
    model([t(column("d", "boolean", { notNull: true, default: "false" }))]),
    "ADD COLUMN d boolean DEFAULT false NOT NULL;",
  ],
  [
    "必須を外す",
    "alter table t alter b set default ''; update t set b = ''; alter table t alter b set not null; alter table t alter b drop default;",
    model([t()]),
    "ALTER COLUMN b DROP NOT NULL;",
  ],
  [
    "デフォルトを付ける",
    "",
    model([replaced(column("a", "integer", { default: "5" }))]),
    "ALTER COLUMN a SET DEFAULT 5;",
  ],
  ["デフォルトを外す", "alter table t alter a set default 3;", model([t()]), "ALTER COLUMN a DROP DEFAULT;"],
  [
    "varchar を広げる",
    "create index i on t (b); drop index i;",
    model([replaced(column("b", "varchar(20)"))]),
    "ALTER COLUMN b TYPE varchar(20);",
  ],
  [
    "varchar を text にする",
    "alter table t alter b set default 'q';",
    model([replaced(column("b", "text", { default: "'q'" }))]),
    "ALTER COLUMN b TYPE text;",
  ],
  [
    "numeric の整数の桁を広げる",
    "",
    model([replaced({ ...last, type: "numeric(10,2)" })]),
    "ALTER COLUMN c TYPE numeric(10,2);",
  ],
  [
    "integer を bigint にする",
    "",
    model([replaced(column("a", "bigint"))]),
    /書き直します.*\nALTER TABLE public\.t ALTER COLUMN a TYPE bigint;/,
  ],
  [
    "外部キーでつながるカラムを、両側とも広げる",
    "create table u (id integer primary key, t_id integer constraint u_t_id_fkey references t); insert into u values (1, 1), (2, null);",
    model(
      [{ ...t(), columns: [{ ...id, type: "bigint" }, ...same, last] }, table("u", column("t_id", "bigint"))],
      [reference("u", "t_id", "t")],
    ),
    /外部キーでつながる t も止まります[\s\S]*ALTER TABLE public\.u ALTER COLUMN t_id TYPE bigint;/,
  ],
  [
    "インデックスを足す",
    "",
    model([{ ...t(), indexes: [{ name: "i", columns: [{ name: "b", order: "desc" }, { name: "a" }] }] }]),
    /この表に書き込めません.*\nCREATE INDEX i ON public\.t \(b DESC, a\);/,
  ],
  [
    "テーブルを足し、今あるテーブルを参照する",
    "",
    model(
      [
        t(),
        {
          ...table("u", column("t_id", "integer"), column("at", "timestamptz", { default: "now()" })),
          indexes: [{ name: "u_i", columns: [{ name: "at" }] }],
          uniques: [{ name: "u_k", columns: ["t_id"] }],
        },
      ],
      [{ ...reference("u", "t_id", "t"), childCardinality: "0..1" }],
    ),
    /CREATE TABLE public\.u \([\s\S]*書き込んでいる処理[\s\S]*REFERENCES public\.t \(id\)/,
  ],
];

test.each(
  HOSTS.flatMap((host) =>
    SAFE.map(([name, setup, mine, sql, checks]) => [host, name, { setup, mine, sql, checks }] as const),
  ),
)("%s で安全: %s", async (host, _name, { setup, mine, sql, checks }) => {
  await withDatabase(host, async (db, name) => {
    await db.query(`${T}${ROWS}${setup}`);
    const a = await apply(mine, db, host, name);
    // 図にできない定義として足したビューは、DB だけのものとして残る
    expect(idsOf(a).omitted.filter((x) => x !== "view:v")).toEqual([]);
    const written = writeAlteration(a, { transaction: true }).sql;
    if (typeof sql === "string") expect(written).toContain(sql);
    else expect(written).toMatch(sql);
    for (const [query, rows] of checks ?? []) expect((await db.query(query)).rows).toEqual(rows);
  });
});

describe.each(HOSTS)("採番のある列を広げる: %s", (host) => {
  test.each([
    ["identity", "integer generated always as identity", { type: "bigint", identity: "always" as const }],
    ["serial", "serial", { type: "bigserial" }],
  ])("%s の番号も、広がった範囲まで進む", async (_, type, mine) => {
    await withDatabase(host, async (db, name) => {
      await db.query(`create table s (id ${type} primary key, v text);
        insert into s (v) values ('a'), ('b'); select setval(pg_get_serial_sequence('s', 'id'), 2147483647)`);
      await expect(db.query("insert into s (v) values ('c')")).rejects.toThrow();
      const wanted = model([
        {
          name: "s",
          columns: [{ name: "id", notNull: true, ...mine }, column("v", "text")],
          primaryKey: { columns: ["id"] },
        },
      ]);
      const a = await apply(wanted, db, host, name);
      expect(idsOf(a)).toEqual({ included: ["column:s.id:type"], omitted: [] });
      if (type === "serial")
        expect(writeAlteration(a, { transaction: true }).sql).toContain(
          "ALTER SEQUENCE public.s_id_seq AS bigint;",
        );
      await db.query("insert into s (v) values ('c')");
      expect((await db.query("select max(id)::text as id from s")).rows).toEqual([{ id: "2147483648" }]);
    });
  });
});

/** 安全と言えないもの。SQL にせず、理由を書く */
const HELD: [string, setup: string, mine: Model, reason: RegExp][] = [
  ["必須の列", "", model([t(column("d", "text", { notNull: true }))]), /必須でデフォルトがない/],
  [
    "行ごとに違うデフォルトの列",
    "",
    model([t(column("d", "uuid", { default: "gen_random_uuid()" }))]),
    /定数だと確かめられない/,
  ],
  [
    "長すぎるデフォルトの列",
    "",
    model([t(column("d", "varchar(2)", { default: "'abc'" }))]),
    /定数だと確かめられない/,
  ],
  ["DB にない型の列", "", model([t(column("d", "mood"))]), /型 mood が DB で使えるか/],
  ["必須にする", "", model([replaced(column("a", "integer", { notNull: true }))]), /空の値があると失敗/],
  ["狭くする", "", model([replaced(column("b", "varchar(5)"))]), /値が変わるか/],
  ["小数の桁を変える", "", model([replaced({ ...last, type: "numeric(8,3)" })]), /値が変わるか/],
  [
    "text のインデックス",
    "alter table t alter b type text;",
    model([{ ...replaced(column("b", "text")), indexes: [{ name: "i", columns: [{ name: "b" }] }] }]),
    /長い値/,
  ],
  [
    "ユニークインデックス",
    "",
    model([{ ...t(), indexes: [{ name: "i", unique: true, columns: [{ name: "a" }] }] }]),
    /重なる値/,
  ],
  ["ユニーク制約", "", model([{ ...t(), uniques: [{ name: "k", columns: ["a"] }] }]), /重なる値/],
  ["DB だけの列", "alter table t add z text;", model([t()]), /データが消えます/],
  [
    "DB だけのテーブル",
    "create table z (id integer primary key, q integer references t);",
    model([t()]),
    /データが消えます/,
  ],
  ["改名の候補", "alter table t rename a to a1;", model([t()]), /名前だけが違うのかもしれません/],
  [
    "名前がほかで使われているインデックス",
    "create view i as select 1 as x;",
    model([{ ...t(), indexes: [{ name: "i", columns: [{ name: "a" }] }] }]),
    /ほかのもので使われています/,
  ],
  [
    "名前が型で使われているテーブル",
    "create type u as enum ('x');",
    model([t(), table("u")]),
    /ほかのもので使われています/,
  ],
  [
    "主キーと同じカラムのユニーク制約があるテーブル",
    "",
    model([t(), { ...table("u"), uniques: [{ name: "u_k", columns: ["id"] }] }]),
    /1 つにまとめる/,
  ],
  [
    "ビューが使う列の型",
    "create view v as select b from t;",
    model([replaced(column("b", "text"))]),
    /ビュー v/,
  ],
  [
    "別のスキーマのビューが使う列の型",
    "create schema o; create view o.w as select b from t;",
    model([replaced(column("b", "text"))]),
    /ビュー w/,
  ],
  [
    "トリガーのある表の列の型",
    "create function f() returns trigger language plpgsql as 'begin return new; end'; create trigger g before update on t for each row execute function f();",
    model([replaced(column("b", "text"))]),
    /トリガー g/,
  ],
  [
    "ポリシーが使う列の型",
    "create policy p on t using (b = 'x');",
    model([replaced(column("b", "text"))]),
    /ポリシー p/,
  ],
  [
    "生成列が使う列の型",
    "alter table t add g text generated always as (b || 'x') stored;",
    model([replaced(column("b", "text"))]),
    /生成列 g/,
  ],
  [
    "CHECK が使う列の型",
    "alter table t add constraint k check (b <> 'z');",
    model([replaced(column("b", "text"))]),
    /CHECK 制約 k/,
  ],
  [
    "部分インデックスが使う列の型",
    "create index i on t (a) where b <> 'z';",
    model([replaced(column("b", "text"))]),
    /インデックス i/,
  ],
  [
    "関数が使う列の型",
    "create function s() returns bigint begin atomic select a from t limit 1; end;",
    model([replaced(column("a", "bigint"))]),
    /関数 s/,
  ],
  [
    "照合順序のある列の型",
    'alter table t alter b type varchar(10) collate "C";',
    model([replaced(column("b", "text"))]),
    /照合順序/,
  ],
  [
    "行の型を使われている表",
    "create table w (x t);",
    model([t(column("d", "integer", { default: "1" }))]),
    /行の型/,
  ],
  ["継承のある表", "create table w () inherits (t);", model([t(column("d", "integer"))]), /継承/],
  [
    "外部キーでつながる片側が広げられないときの、もう片側の型",
    `create table u (id integer primary key, t_id integer constraint u_t_id_fkey references t);
     create function f() returns trigger language plpgsql as 'begin return new; end';
     create trigger g before update on u for each row execute function f();`,
    model(
      [{ ...t(), columns: [{ ...id, type: "bigint" }, ...same, last] }, table("u", column("t_id", "bigint"))],
      [reference("u", "t_id", "t")],
    ),
    /外部キーでつながる u.t_id の型を、一緒に変えられません/,
  ],
  [
    "延期できるキーへの外部キー",
    "alter table t add constraint k unique (a) deferrable;",
    model(
      [t(), table("u", column("a", "integer"))],
      [{ ...reference("u", "a", "t"), parent: { table: "t", columns: ["a"] } }],
    ),
    /図にできない指定/,
  ],
  [
    "レプリケーションで使う列の必須を外す",
    "update t set b = id::text; alter table t alter b set not null; create unique index i on t (b); alter table t replica identity using index i;",
    model([{ ...t(), indexes: [{ name: "i", unique: true, columns: [{ name: "b" }] }] }]),
    /レプリケーション/,
  ],
  ["説明", "comment on table t is 'x';", model([t()]), /論理名とコメント/],
];

test.each(HOSTS.flatMap((host) => HELD.map(([name, ...rest]) => [host, name, ...rest] as const)))(
  "%s で SQL にしない: %s",
  async (host, _name, setup, mine, reason) => {
    await withDatabase(host, async (db, name) => {
      await db.query(`${T}${ROWS}${setup}`);
      const a = await apply(mine, db, host, name);
      expect(a.omitted.length).toBeGreaterThan(0);
      expect(
        omittedOf(a)
          .map((o) => o.reason)
          .join("\n"),
      ).toMatch(reason);
    });
  },
);

/** 新しいテーブルから参照すると、テーブルやカラムの性質の違いで、DB が断る参照先 */
const UNREFERABLE: [string, setup: string, type: string, reason: RegExp][] = [
  ["UNLOGGED のテーブル", "create unlogged table p (id integer primary key)", "integer", /UNLOGGED/],
  [
    "非決定的な照合順序のカラム",
    `create collation nd (provider = icu, locale = 'und', deterministic = false);
     create table p (id text collate nd primary key)`,
    "text",
    /照合順序/,
  ],
  [
    "非決定的な照合順序の DOMAIN のカラム",
    `create collation nd (provider = icu, locale = 'und', deterministic = false);
     create domain d as text collate nd; create table p (id d primary key)`,
    "text",
    /照合順序/,
  ],
];
test.each(HOSTS.flatMap((host) => UNREFERABLE.map((c) => [host, ...c] as const)))(
  "%s で、参照できないものへの外部キーだけを外し、テーブルは足す: %s",
  async (host, _name, setup, type, reason) => {
    await withDatabase(host, async (db, name) => {
      await db.query(setup);
      const key = { columns: ["id"] };
      const mine = model(
        [
          { name: "p", columns: [column("id", type, { notNull: true })], primaryKey: key },
          { name: "c", columns: [column("id", type, { notNull: true })], primaryKey: key },
        ],
        [reference("c", "id", "p")],
      );
      const a = await apply(mine, db, host, name);
      expect(idsOf(a).included).toEqual(["table:c"]);
      const held = omittedOf(a).find((o) => o.difference.object === "relation");
      expect(held?.reason).toMatch(reason);
    });
  },
);

/** 参照先のテーブルの性質が違っても、参照できるもの */
const REFERABLE: [string, setup: string][] = [
  ["パーティションの親", "create table p (id integer primary key) partition by range (id)"],
  [
    "一部が UNLOGGED の、パーティションの親",
    "create table p (id integer primary key) partition by range (id); create unlogged table p1 partition of p for values from (0) to (9)",
  ],
  ["継承の親", "create table p (id integer primary key); create table p1 () inherits (p)"],
  ["型から作ったテーブル", "create type y as (id integer); create table p of y (primary key (id))"],
  [
    "行レベルセキュリティのあるテーブル",
    "create table p (id integer primary key); alter table p enable row level security, force row level security",
  ],
];
test.each(HOSTS.flatMap((host) => REFERABLE.map((c) => [host, ...c] as const)))(
  "%s で、参照できる: %s",
  async (host, _name, setup) => {
    await withDatabase(host, async (db, name) => {
      await db.query(setup);
      const c = { ...table("c", column("p_id", "integer")) };
      const a = await apply(model([table("p"), c], [reference("c", "p_id", "p")]), db, host, name);
      expect(idsOf(a).included).toEqual(["relation:c.c_p_id_fkey", "table:c"]);
    });
  },
);

test.each(HOSTS)("広げた後の型にだけ入るデフォルトは、もう一度作ると SQL になる: %s", async (host) => {
  await withDatabase(host, async (db, name) => {
    await db.query("create table t (id integer primary key, s varchar(5))");
    const mine = model([table("t", column("s", "varchar(9)", { default: "'opened'" }))]);
    const first = await apply(mine, db, host, name);
    expect(idsOf(first)).toEqual({ included: ["column:t.s:type"], omitted: ["column:t.s:default"] });
    expect(omittedOf(first)[0]?.reason).toBe(
      "今の型 varchar(5) に入るかを確かめられません。型を varchar(9) に変えた後に、もう一度作ると SQL になります",
    );
    expect(idsOf(await apply(mine, db, host, name))).toEqual({
      included: ["column:t.s:default"],
      omitted: [],
    });
  });
});
