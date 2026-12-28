// 指定して含めた変更と改名を、データのある本物の PostgreSQL に流す。
// 確かめる SELECT 文は、0 件なら成功して値も変わらず、0 件でなければ失敗するか、値が変わる。失敗すれば、すべて元に戻る。
import type pg from "pg";
import { describe, expect, test } from "vitest";
import { sequenceName } from "../../src/core/alter/sequences.ts";
import type { Renames } from "../../src/core/compare/diff.ts";
import { emptyModel, type Model, type Relation, type Table } from "../../src/core/model.ts";
import { alterationJson, omittedOf, problemsOf } from "../texts.ts";
import { applyChosen, idsOf, planFor } from "./alter-run.ts";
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
const reference = (child: string, columns: string[], parent: string, to: string[]): Relation => ({
  name: "fk",
  parent: { table: parent, columns: to },
  child: { table: child, columns },
  childCardinality: "0..n",
});
const none = { renames: { tables: new Map(), columns: new Map() } };
const renames = (tables: [string, string][], columns: [string, [string, string][]][] = []): Renames => ({
  tables: new Map(tables),
  columns: new Map(columns.map(([t, list]) => [t, new Map(list)])),
});

const keyed = (t: Table, more: Partial<Table>): Table => ({ ...t, ...more });

interface Kind {
  name: string;
  before: string;
  mine: Model;
  include: string[];
  /** 行。0 件で、成功するもの */
  good: string[];
  /** 0 件でなく、失敗するもの */
  fails?: string[];
  /** 0 件でなく、エラーにならずに値が変わるか消えるもの */
  loses?: string[];
  /** 残る違い */
  left?: string[];
}

const T = "create table t (id integer primary key, a integer, b varchar(10), c numeric(6,2));";
const [A, B, C] = [column("a", "integer"), column("b", "varchar(10)"), column("c", "numeric(6,2)")];
const typed = (from: string, to: string, more: Partial<Kind>): Kind => ({
  name: `${from} → ${to}`,
  before: `create table t (id integer primary key, a ${from});`,
  mine: model([table("t", column("a", to))]),
  include: ["column:t.a:type"],
  good: [],
  ...more,
});
const values = (...list: string[]) => list.map((v) => `insert into t (id, a) values (1, ${v});`);

const KINDS: Kind[] = [
  {
    name: "必須にする",
    before: T,
    mine: model([table("t", { ...A, notNull: true }, B, C)]),
    include: ["column:t.a:notNull"],
    good: ["", "insert into t values (1, 0)"],
    fails: ["insert into t values (1, null)"],
  },
  {
    name: "ユニーク制約",
    before: T,
    mine: model([{ ...table("t", A, B, C), uniques: [{ name: "k", columns: ["a", "b"] }] }]),
    include: ["unique:t.k"],
    good: [
      "insert into t values (1, 1, 'x'), (2, 1, 'y')",
      // 空の値があれば、重なりとみなさない
      "insert into t values (1, 1, null), (2, 1, null), (3, null, null), (4, null, null)",
      "insert into t values (1, 1, 'x'), (2, 1, 'X'), (3, 1, 'x ')",
    ],
    fails: ["insert into t values (1, 1, 'x'), (2, 1, 'x')"],
  },
  {
    name: "大文字と小文字を区別しない照合順序の、ユニークインデックス",
    before: `create collation ci (provider = icu, locale = 'und-u-ks-level2', deterministic = false);
      create table t (id integer primary key, a text collate ci);`,
    mine: model([
      {
        ...table("t", column("a", "text")),
        indexes: [{ name: "i", unique: true, columns: [{ name: "a" }] }],
      },
    ]),
    include: ["index:t.i"],
    good: values("'x'"),
    fails: ["insert into t values (1, 'x'), (2, 'X')"],
  },
  {
    name: "長い値のあるインデックス",
    before: "create table t (id integer primary key, a text);",
    mine: model([{ ...table("t", column("a", "text")), indexes: [{ name: "i", columns: [{ name: "a" }] }] }]),
    include: ["index:t.i"],
    good: values("repeat('x', 2000)", "null"),
    fails: [
      "insert into t select 1, string_agg(md5(i::text || random()::text), '') from generate_series(1, 200) i",
    ],
  },
  {
    name: "主キーを付ける",
    before: "create table t (id integer, a integer);",
    mine: model([table("t", A)]),
    include: ["primaryKey:t", "column:t.id:notNull"],
    good: ["insert into t values (1), (2)"],
    fails: ["insert into t values (1), (1)", "insert into t values (null)"],
  },
  {
    name: "主キーのカラムを増やす",
    before: `${T} alter table t alter a set not null;`,
    mine: model([{ ...table("t", { ...A, notNull: true }, B, C), primaryKey: { columns: ["a"] } }]),
    include: ["primaryKey:t"],
    good: ["insert into t values (1, 1), (2, 2)"],
    fails: ["insert into t values (1, 1), (2, 1)"],
  },
  {
    name: "外部キー",
    before: `${T} create table p (id integer primary key); insert into p values (1), (2);`,
    mine: model([table("t", A, B, C), table("p")], [reference("t", ["a"], "p", ["id"])]),
    include: ["relation:t.fk"],
    good: ["insert into t values (1, 1), (2, 2), (3, null)"],
    fails: ["insert into t values (1, 3)"],
  },
  {
    name: "複合の外部キー",
    before: `${T} create table p (id integer primary key, q varchar(10), unique (id, q)); insert into p values (1, 'x'), (2, null);`,
    mine: model(
      [
        table("t", A, B, C),
        {
          ...table("p", column("q", "varchar(10)")),
          uniques: [{ name: "p_id_q_key", columns: ["id", "q"] }],
        },
      ],
      [reference("t", ["a", "b"], "p", ["id", "q"])],
    ),
    include: ["relation:t.fk"],
    // 1 つでも空なら、親がなくてよい
    good: ["insert into t values (1, 1, 'x'), (2, 9, null), (3, null, 'z')"],
    fails: ["insert into t values (1, 1, 'y')", "insert into t values (1, 2, 'x')"],
  },
  {
    name: "自分を参照する外部キー",
    before: T,
    mine: model([table("t", A, B, C)], [reference("t", ["a"], "t", ["id"])]),
    include: ["relation:t.fk"],
    good: ["insert into t values (1, 1), (2, 1), (3, null)"],
    fails: ["insert into t values (1, 2)"],
  },
  {
    name: "照合順序の違う外部キー",
    before: `create table t (id integer primary key, a text collate "C");
      create table p (id integer primary key, q text collate "POSIX" unique); insert into p values (1, 'x');`,
    mine: model(
      [
        table("t", column("a", "text")),
        { ...table("p", column("q", "text")), uniques: [{ name: "p_q_key", columns: ["q"] }] },
      ],
      [reference("t", ["a"], "p", ["q"])],
    ),
    include: ["relation:t.fk"],
    good: values("'x'"),
    fails: values("'X'"),
  },
  {
    name: "必須の列を足す",
    before: "create table t (id integer primary key);",
    mine: model([table("t", { ...A, notNull: true })]),
    include: ["column:t.a"],
    good: [""],
    fails: ["insert into t values (1)"],
  },
  {
    name: "型と一緒に必須とユニークにする",
    before: "create table t (id integer primary key, a text);",
    mine: model([{ ...table("t", { ...A, notNull: true }), uniques: [{ name: "k", columns: ["a"] }] }]),
    include: ["column:t.a:type", "column:t.a:notNull", "unique:t.k"],
    good: ["insert into t values (1, '1'), (2, '2')"],
    fails: [
      "insert into t values (1, '1'), (2, '01')",
      "insert into t values (1, '1'), (2, null)",
      values("'x'")[0] as string,
    ],
  },
  {
    name: "自動採番を付ける",
    before: "create table t (id integer primary key, a integer not null);",
    mine: model([table("t", { ...A, notNull: true, identity: "byDefault" as const })]),
    include: ["column:t.a:identity"],
    good: ["", ...values("5", "-5", "2147483646")],
    fails: values("2147483647"),
  },
  {
    name: "採番のある列を狭くする",
    before: "create table t (id integer primary key, a bigint generated by default as identity);",
    mine: model([table("t", { ...A, notNull: true, identity: "byDefault" as const })]),
    include: ["column:t.a:type"],
    good: ["insert into t (id) values (1)"],
    fails: ["select setval(pg_get_serial_sequence('t', 'a'), 3000000000)"],
  },
  {
    name: "列を消す",
    before: T,
    mine: model([table("t", A, B)]),
    include: ["column:t.c"],
    good: ["", "insert into t values (1, 1, 'x')"],
    loses: ["insert into t values (1, 1, 'x', 1)"],
  },
  {
    name: "表を消す",
    before: `${T} create table u (id integer primary key);`,
    mine: model([table("t", A, B, C)]),
    include: ["table:u"],
    good: [""],
    loses: ["insert into u values (1)"],
  },
  typed("varchar(10)", "varchar(3)", {
    good: values("'abc'", "'a  '", "null"),
    fails: values("'abcd'"),
    loses: values("'abc '"),
  }),
  typed("numeric(6,2)", "numeric(5,1)", {
    good: values("1.5", "'NaN'"),
    fails: values("9999.99"),
    loses: values("1.25"),
  }),
  typed("numeric", "integer", { good: values("7"), fails: values("3000000000"), loses: values("7.5") }),
  typed("bigint", "integer", { good: values("-2147483648"), fails: values("2147483648") }),
  typed("double precision", "real", {
    good: values("0.5"),
    fails: values("1e300"),
    loses: values("0.123456789"),
  }),
  typed("text", "integer", {
    good: values("'12'", "'-3'"),
    fails: values("'x'", "''"),
    loses: values("'007'"),
  }),
  {
    name: "文字を数にすると重なる値のある、ユニーク制約",
    before: "create table t (id integer primary key, a text, b integer, constraint k unique (a, b));",
    mine: model([
      keyed(table("t", column("a", "numeric(10,2)"), column("b", "integer")), {
        uniques: [{ name: "k", columns: ["a", "b"] }],
      }),
    ]),
    include: ["column:t.a:type"],
    good: ["insert into t values (1, '1', 1), (2, '1.0', 2), (3, '1', null), (4, '1.0', null)"],
    fails: ["insert into t values (1, '1', 1), (2, '1.0', 1)"],
  },
  {
    name: "文字を数にすると重なる値のある、モデルにないユニークインデックス",
    before: "create table t (id integer primary key, a text); create unique index i on t (a);",
    mine: model([table("t", column("a", "numeric"))]),
    include: ["column:t.a:type"],
    good: ["insert into t values (1, '1'), (2, '1.5')"],
    fails: ["insert into t values (1, '1'), (2, '1.0')"],
    left: ["index:t.i"],
  },
  typed("text", "boolean", { good: values("'true'"), fails: values("'x'"), loses: values("'yes'") }),
  typed("text", "date", { good: values("null"), fails: values("'x'"), loses: values("'2020-01-02 03:04'") }),
  typed("timestamptz", "timestamp", { good: values("null") }),
  typed("timestamp", "date", { good: values("'2020-01-02'"), loses: values("'2020-01-02 03:04'") }),
  typed("json", "jsonb", { good: values("null"), loses: values(`'{"a": 1, "a": 2}'`) }),
  typed("char(5)", "uuid", { good: values("null"), fails: values("'x'") }),
];

const textOf = async (db: pg.Client): Promise<string> => {
  const { rows } = await db.query("select t::text from t order by id");
  const more = await db.query("select to_regclass('u')::text as u");
  return JSON.stringify([rows, more.rows]);
};

describe.each(HOSTS)("確かめる SELECT 文の両側: %s", (host) => {
  test.each(KINDS.map((k) => [k.name, k] as const))("%s", async (_, k) => {
    const cases = [
      ...k.good.map((rows) => [rows, true, false] as const),
      ...(k.fails ?? []).map((rows) => [rows, false, true] as const),
      ...(k.loses ?? []).map((rows) => [rows, false, false] as const),
    ];
    await withDatabase(host, async (db, name) => {
      for (const [rows, zero, isFailure] of cases) {
        await db.query("drop schema public cascade; create schema public");
        await db.query(`${k.before}${rows}`);
        const before = await textOf(db);
        const ran = await applyChosen(k.mine, db, host, name, { ...none, include: new Set(k.include) });
        const found = [...ran.counts.values()].flat();
        expect(found.length, ran.sql).toBeGreaterThan(0);
        expect(
          found.every((n) => n === 0),
          `${rows}\n${ran.sql}`,
        ).toBe(zero);
        // 失敗したときに元に戻ることは、applyChosen が確かめる
        expect(ran.error !== undefined, `${rows}: ${ran.error}\n${ran.sql}`).toBe(isFailure);
        if (!zero && !isFailure) {
          expect(await textOf(db)).not.toBe(before);
          expect(ran.sql).toMatch(/エラーにならずに|消えます/);
        }
        if (!isFailure) expect(idsOf(ran.plan).omitted).toEqual(k.left ?? []);
      }
    });
  });
});

/** どの件数も 0 なのに、定義のために失敗するもの。件数では分からないことが書いてある */
interface Blind {
  name: string;
  before: string;
  mine: Model;
  include: string[];
  note: RegExp;
  /** 失敗する、いちばん古い版 */
  since?: number;
}
const retyped = (
  name: string,
  before: string,
  to: string,
  note: RegExp,
  more: Partial<Table> = {},
): Blind => ({
  name,
  before,
  mine: model([keyed(table("t", column("a", to)), more)]),
  include: ["column:t.a:type"],
  note,
});
const TEXT = "create table t (id integer primary key, a text); insert into t values (1, '5'), (2, null);";
const JSON_TABLE = "create table t (id integer primary key, a json);";
const generated = (kind: string) =>
  `create table p (id integer primary key); insert into p values (2);
   create table t (id integer primary key, a integer generated always as (id * 2) ${kind}); insert into t values (1);`;
const BLIND: Blind[] = [
  retyped(
    "CHECK 制約",
    `${TEXT} alter table t add constraint dep check (a <> '')`,
    "integer",
    /CHECK 制約 dep が、新しい型/,
  ),
  retyped(
    "部分インデックス",
    `${TEXT} create index dep on t (id) where a <> ''`,
    "integer",
    /インデックス dep が、新しい型/,
  ),
  retyped(
    "演算子クラス",
    `${TEXT} create index dep on t (a text_pattern_ops)`,
    "integer",
    /インデックス dep が、新しい型/,
  ),
  retyped(
    "照合順序を指定したインデックス",
    `${TEXT} create index dep on t (a collate "C")`,
    "integer",
    /インデックス dep が、新しい型/,
    {
      indexes: [{ name: "dep", columns: [{ name: "a" }] }],
    },
  ),
  retyped(
    "排他制約",
    "create table t (id integer primary key, a int4range, constraint dep exclude using gist (a with &&));",
    "text",
    /排他制約 dep が、新しい型/,
  ),
  retyped(
    "式の拡張統計",
    `${TEXT} create statistics dep on (lower(a)) from t`,
    "integer",
    /拡張統計情報 dep が、新しい型/,
  ),
  retyped(
    "モデルにないインデックス",
    "create table t (id integer primary key, a text); create index dep on t (a)",
    "json",
    /インデックス dep が、新しい型/,
  ),
  retyped(
    "モデルにないユニーク制約",
    "create table t (id integer primary key, a text constraint dep unique)",
    "json",
    /ユニーク制約 dep が、新しい型/,
  ),
  {
    name: "型の変更を含めずに、インデックスだけを足す",
    before: JSON_TABLE,
    mine: model([
      keyed(table("t", column("a", "text")), { indexes: [{ name: "i", columns: [{ name: "a" }] }] }),
    ]),
    include: ["index:t.i"],
    note: /型 json/,
  },
  {
    name: "子だけが、違う文字を同じとみなす照合順序",
    before: `create collation ci (provider = icu, locale = 'und-u-ks-level2', deterministic = false);
      create table p (id text primary key); create table t (id integer primary key, a text collate ci);`,
    mine: model(
      [
        table("t", column("a", "text")),
        { ...table("p"), columns: [column("id", "text", { notNull: true })] },
      ],
      [reference("t", ["a"], "p", ["id"])],
    ),
    include: ["relation:t.fk"],
    note: /違う文字を同じとみなす照合順序/,
    since: 18,
  },
  {
    name: "仮想の生成列のユニーク制約",
    before: generated("virtual"),
    mine: model([keyed(table("t", A), { uniques: [{ name: "k", columns: ["a"] }] }), table("p")]),
    include: ["unique:t.k"],
    note: /生成列 a/,
    since: 18,
  },
  {
    name: "仮想の生成列からの外部キー",
    before: generated("virtual"),
    mine: model([table("t", A), table("p")], [reference("t", ["a"], "p", ["id"])]),
    include: ["relation:t.fk"],
    note: /生成列 a/,
    since: 18,
  },
  {
    name: "空にする外部キーを、生成列に付ける",
    before: generated("stored"),
    mine: model(
      [table("t", A), table("p")],
      [{ ...reference("t", ["a"], "p", ["id"]), onDelete: "setNull" }],
    ),
    include: ["relation:t.fk"],
    note: /生成列 a/,
  },
];

describe.each(HOSTS)("件数が 0 でも、定義のために失敗するもの: %s", (host) => {
  test.each(BLIND.map((b) => [b.name, b] as const))("%s", async (_, b) => {
    await withDatabase(host, async (db, name) => {
      const { rows } = await db.query("select current_setting('server_version_num')::integer / 10000 as v");
      const isOld = rows[0].v < (b.since ?? 0);
      if (isOld && b.before.includes("virtual")) return;
      await db.query(b.before);
      const ran = await applyChosen(b.mine, db, host, name, { ...none, include: new Set(b.include) });
      expect(
        [...ran.counts.values()].flat().filter((n) => n !== 0),
        ran.sql,
      ).toEqual([]);
      expect(ran.error !== undefined, ran.sql).toBe(!isOld);
      // 注意は、SQL と JSON の両方で、同じ変更のところに書いてある
      const notes = ran.sql.split("\n").filter((l) => l.startsWith("-- 注意: ") && b.note.test(l));
      expect(notes, ran.sql).toHaveLength(1);
      expect(ran.sql).not.toContain("(0 件ならよい)");
      const json = alterationJson(ran.plan, ran.sql, "x") as { included: { id: string; notes?: string[] }[] };
      const own = json.included.find((x) => x.id === b.include[0])?.notes ?? [];
      expect(own.filter((n) => b.note.test(n))).toHaveLength(1);
    });
  });
});

/** 列か表を消すか、型を変えるときに、一緒に消えるものと、失敗させるもの */
const DEPENDENTS: [name: string, sql: string][] = [
  ["何もない", ""],
  ["CHECK", "alter table t add constraint dep check (a > 0 or b is null)"],
  ["部分インデックス", "create index dep on t (id) where a > 0"],
  ["式のインデックス", "create index dep on t ((a + 1))"],
  ["複合のインデックス", "create index dep on t (id, a)"],
  ["複合のユニーク制約", "alter table t add constraint dep unique (id, a)"],
  ["拡張統計", "create statistics dep on a, id from t"],
  ["トリガー", "create trigger dep before update on t for each row execute function f()"],
  ["列を指すトリガー", "create trigger dep before update of a on t for each row execute function f()"],
  [
    "条件のあるトリガー",
    "create trigger dep before update on t for each row when (new.a > 0) execute function f()",
  ],
  ["ポリシー", "create policy dep on t using (a > 0)"],
  ["ビュー", "create view dep as select a from t"],
  ["行全体を読むビュー", "create view dep as select t as whole from t"],
  ["マテリアライズドビュー", "create materialized view dep as select a from t"],
  ["ビューを読むビュー", "create view dep as select a from t; create view dep2 as select * from dep"],
  ["ルール", "create rule dep as on update to t where new.a > 0 do instead nothing"],
  ["生成列", "alter table t add dep integer generated always as (a * 2) stored"],
  ["関数", "create function dep() returns bigint begin atomic select a from t limit 1; end"],
  ["外部キーで参照される", "alter table t add unique (a); create table dep (x integer references t (a))"],
  ["外部キーで参照する", "alter table t add constraint dep foreign key (a) references t"],
  ["行の型の関数", "create function dep(t) returns integer language sql as 'select 1'"],
  ["行の型の列", "create table dep (x t)"],
  ["継承", "create table dep () inherits (t)"],
  ["パブリケーション", "create publication dep for table t"],
  ["列を選ぶパブリケーション", "create publication dep for table t (id, a)"],
  [
    "ほかの表のデフォルト",
    "create sequence s owned by t.a; create table dep (x integer default nextval('s'))",
  ],
  ["権限", "grant select (a) on t to public"],
];
const CHANGES: [name: string, id: string, mine: Table[], sql: string][] = [
  ["列を消す", "column:t.a", [table("t", column("b", "text")), table("k")], "alter table t drop column a"],
  ["表を消す", "table:t", [table("k")], "drop table t"],
  [
    "型を変える",
    "column:t.a:type",
    [table("t", column("a", "smallint"), column("b", "text")), table("k")],
    "alter table t alter a type smallint",
  ],
];

describe.each(HOSTS)("使っているものがあるときの、消すものと型: %s", (host) => {
  test.each(CHANGES.flatMap((c) => DEPENDENTS.map((d) => [c[0], d[0], c, d] as const)))(
    "%s: %s",
    async (_, _name, [, change, mine, sql], [, dependent]) => {
      await withDatabase(host, async (db, name) => {
        await db.query(`create function f() returns trigger language plpgsql as 'begin return new; end';
          create table k (id integer primary key); create table t (id integer primary key, a integer, b text);
          insert into t values (1, 1, 'x'); ${dependent}`);
        const first = await planFor(model(mine), host, name);
        const omitted = omittedOf(first).find((o) => o.difference.id === change);
        if (omitted?.include === undefined) {
          // 作れないと言ったものは、本当に失敗する。使っているものの名前が書いてある
          // ほかのテーブルにも及ぶ変更と、採番に使われている列は、成功するときも作らない
          if (/ほかのテーブルにも及びます|採番のカラムです/.test(omitted?.reason ?? "")) return;
          const failure = await db.query(sql).then(
            () => undefined,
            (e: Error) => e.message,
          );
          expect(failure, `${omitted?.reason}`).toBeDefined();
          expect(omitted?.reason).toMatch(/\bdep\b/);
          return;
        }
        const ran = await applyChosen(model(mine), db, host, name, {
          ...none,
          include: new Set(omitted.include),
        });
        expect(ran.error, ran.sql).toBeUndefined();
        const left = await db.query(`select count(*)::integer as n from (
          select conname from pg_constraint where conname = 'dep' union all select relname from pg_class where relname = 'dep'
          union all select stxname from pg_statistic_ext where stxname = 'dep' union all select polname from pg_policy
          union all select tgname from pg_trigger where tgname = 'dep') x`);
        // 使っているものが新しい型で使えるかは、件数では分からない
        if (change === "column:t.a:type" && /使っているかもしれないもの: .*\bdep\b/.test(ran.sql))
          expect(ran.sql).toMatch(/^-- 注意: .*\bdep\b.*件数では確かめられません/m);
        const isGone = dependent.includes("dep") && left.rows[0].n === 0;
        // テーブルと一緒に消える、テーブル自身のキーとカラムは、名前を並べない
        const isOwn = change === "table:t" && /unique|generated/.test(dependent);
        if (isGone && !isOwn && !/publication|function dep/.test(dependent))
          expect(ran.sql).toMatch(/^--.*\bdep\b/m);
        if (change !== "column:t.a:type" && dependent.startsWith("grant"))
          expect(ran.sql).toContain("付けた権限");
      });
    },
  );
});

describe.each(HOSTS)("改名: %s", (host) => {
  const run = (
    before: string,
    mine: Model,
    given: Renames,
    include: string[],
    check: (db: pg.Client, sql: string) => Promise<void>,
    left: string[] = [],
  ) =>
    withDatabase(host, async (db, name) => {
      await db.query(before);
      const ran = await applyChosen(mine, db, host, name, { renames: given, include: new Set(include) });
      expect(ran.error, ran.sql).toBeUndefined();
      expect(idsOf(ran.plan).omitted).toEqual(left);
      await check(db, ran.sql);
    });
  const one = async (db: pg.Client, sql: string) => (await db.query({ text: sql, rowMode: "array" })).rows;

  test("カラムを入れ替えて、型も変える", () =>
    run(
      "create table t (id integer primary key, a integer, b text); insert into t values (1, 10, 'x')",
      model([table("t", column("b", "bigint"), column("a", "text"))]),
      renames(
        [],
        [
          [
            "t",
            [
              ["a", "b"],
              ["b", "a"],
            ],
          ],
        ],
      ),
      [],
      async (db, sql) => {
        expect(await one(db, "select a, b::text from t")).toEqual([["x", "10"]]);
        expect(sql).toMatch(/RENAME COLUMN \w+ TO kasasagi_tmp_1;[\s\S]*TYPE bigint;/);
      },
    ));

  test("3 つのテーブルの名前を回す。主キーの名前も付いてくる", () =>
    run(
      ["a", "b", "c"]
        .map(
          (t) =>
            `create table ${t} (id integer primary key, v text default '${t}'); insert into ${t} values (1);`,
        )
        .join(""),
      model(
        [
          ["b", "a"],
          ["c", "b"],
          ["a", "c"],
        ].map(([name, v]) => table(name as string, column("v", "text", { default: `'${v}'` }))),
      ),
      renames([
        ["b", "a"],
        ["c", "b"],
        ["a", "c"],
      ]),
      [],
      async (db) => {
        expect(await one(db, "select a.v, b.v, c.v from a, b, c")).toEqual([["c", "a", "b"]]);
        expect(
          await one(
            db,
            "select conrelid::regclass::text, conname::text from pg_constraint where contype = 'p' and connamespace = 'public'::regnamespace order by 1",
          ),
        ).toEqual([
          ["a", "a_pkey"],
          ["b", "b_pkey"],
          ["c", "c_pkey"],
        ]);
      },
    ));

  test("テーブルとカラムを改名し、改名した名前で型を変え、列を消す", () =>
    run(
      `create table old (id integer primary key, x varchar(10), gone text, constraint c check (x <> 'z'));
       create view v as select x from old; drop view v;
       insert into old values (1, '12', null)`,
      model([table("new", column("y", "integer"))]),
      renames([["new", "old"]], [["new", [["y", "x"]]]]),
      ["column:new.gone", "column:new.y:type"],
      async (db, sql) => {
        expect(sql).toContain("SELECT count(*) FROM public.old WHERE gone IS NOT NULL;");
        expect(sql).toMatch(/SELECT count\(\*\) FROM public\.old WHERE CASE WHEN x ~ /);
        expect(await one(db, "select * from new")).toEqual([[1, 12]]);
      },
    ));

  test("インデックス、ユニーク制約、外部キー、主キーの名前を変え、入れ替える", () =>
    run(
      `create table p (id integer constraint p_id_pk primary key);
       create table t (id integer primary key, a integer constraint old_fk references p, b integer, constraint k1 unique (a), constraint k2 unique (b));
       create index i1 on t (a); create index i2 on t (b)`,
      model(
        [
          table("p"),
          {
            ...table("t", column("a", "integer"), column("b", "integer")),
            uniques: [
              { name: "k2", columns: ["a"] },
              { name: "k1", columns: ["b"] },
            ],
            indexes: [
              { name: "i2", columns: [{ name: "a" }] },
              { name: "i1", columns: [{ name: "b" }] },
            ],
          },
        ],
        [reference("t", ["a"], "p", ["id"])],
      ),
      none.renames,
      ["primaryKey:p:name", "relation:t.fk:name", "unique:t.k1", "unique:t.k2", "index:t.i1", "index:t.i2"],
      async () => undefined,
    ));

  test("ビューとトリガーは動き続け、注意が書いてある", () =>
    run(
      `create table old (id integer primary key, x integer);
       create function f() returns trigger language plpgsql as 'begin return new; end';
       create view v as select x from old; create trigger g before update on old for each row execute function f();
       insert into old values (1, 5)`,
      { ...model([table("new", column("y", "integer"))]) },
      renames([["new", "old"]], [["new", [["y", "x"]]]]),
      [],
      async (db, sql) => {
        expect(await one(db, "select x from v")).toEqual([[5]]);
        expect(sql).toMatch(/ビュー v は動き続けますが、ビューのカラムの名前は前のままです/);
        expect(sql).toMatch(/トリガー g の関数の本文は変わりません/);
        expect(sql).toMatch(/プログラムの SQL と関数/);
      },
      // DB だけにあるビューは、違いとして残る
      ["view:v"],
    ));

  test("改名して空いた名前で、別のテーブルを足す", () =>
    run(
      `create table a (id integer generated always as identity primary key, v integer);
       create index a_v_idx on a (v); insert into a (v) values (7)`,
      model([
        { ...table("b", A), columns: [{ ...id, identity: "always" as const }, column("v", "integer")] },
        {
          ...table("a"),
          columns: [{ ...id, identity: "always" as const }, column("v", "integer")],
          indexes: [{ name: "a_v_idx2", columns: [{ name: "v" }] }],
        },
      ]),
      renames([["b", "a"]]),
      ["index:b.a_v_idx"],
      async (db) => {
        await db.query("insert into a (v) values (1)");
        expect(await one(db, "select b.v, b.id, a.v, a.id from a, b")).toEqual([[7, 1, 1, 1]]);
        expect(
          await one(db, "select 'a'::regclass::text, 'a_pkey'::regclass::text, 'b_pkey'::regclass::text"),
        ).toEqual([["a", "a_pkey", "b_pkey"]]);
      },
    ));

  test("主キーの名前がほかで使われていれば、前の名前のまま残し、違いとして出す", () =>
    run(
      "create table a (id integer primary key); create table z (id integer primary key); create index b_pkey on z (id)",
      model([table("b"), { ...table("z"), indexes: [{ name: "b_pkey", columns: [{ name: "id" }] }] }]),
      renames([["b", "a"]]),
      [],
      async () => undefined,
      ["primaryKey:b:name"],
    ));

  test.each<[string, string, Model, Renames, RegExp]>([
    ["型", "create type b as enum ('x')", model([table("b")]), renames([["b", "a"]]), /使われています/],
    ["シーケンス", "create sequence b", model([table("b")]), renames([["b", "a"]]), /使われています/],
    [
      "インデックス",
      "create index b on k (id)",
      model([table("b"), table("k")]),
      renames([["b", "a"]]),
      /使われています/,
    ],
    ["長すぎる名前", "", model([table("b".repeat(64))]), renames([["b".repeat(64), "a"]]), /長く/],
    [
      "システムの列の名前",
      "alter table a add x integer",
      model([table("a", column("ctid", "integer"))]),
      renames([], [["a", [["ctid", "x"]]]]),
      /PostgreSQL が使う名前/,
    ],
    [
      "継承のある表の列",
      "alter table a add x integer; create table c () inherits (a)",
      model([table("a", column("y", "integer"))]),
      renames([], [["a", [["y", "x"]]]]),
      /ほかのテーブルにも及びます/,
    ],
  ])("使えない改名は、流す前に断る: %s", (_, before, mine, given, reason) =>
    withDatabase(host, async (db, name) => {
      await db.query(
        `create table a (id integer primary key); create table k (id integer primary key); ${before}`,
      );
      const plan = await planFor(mine, host, name, "public", { renames: given, include: new Set() });
      expect(
        problemsOf(plan)
          .map((p) => p.reason)
          .join("\n"),
      ).toMatch(reason);
    }),
  );
});

describe.each(HOSTS)("順番と名前: %s", (host) => {
  const run = async (
    before: string,
    mine: Model,
    include: string[],
    check: (db: pg.Client, sql: string) => Promise<void> = async () => undefined,
  ) =>
    withDatabase(host, async (db, name) => {
      await db.query(before);
      const ran = await applyChosen(mine, db, host, name, { ...none, include: new Set(include) });
      expect(ran.error, ran.sql).toBeUndefined();
      expect(idsOf(ran.plan).omitted, ran.sql).toEqual([]);
      await check(db, ran.sql);
    });
  const next = async (db: pg.Client, sql: string) => (await db.query(sql)).rows[0]?.a;

  test("互いに参照するテーブルを消し、別の 2 つを足す", () =>
    run(
      `create table a (id integer primary key, b_id integer); create table b (id integer primary key, a_id integer constraint fb references a);
       alter table a add constraint fa foreign key (b_id) references b; insert into a values (1); insert into b values (1, 1)`,
      model(
        [table("k"), table("x", column("y_id", "integer")), table("y", column("x_id", "integer"))],
        [
          { ...reference("x", ["y_id"], "y", ["id"]), name: "fx" },
          { ...reference("y", ["x_id"], "x", ["id"]), name: "fy" },
        ],
      ),
      ["table:a", "table:b", "relation:a.fa", "relation:b.fb"],
    ));

  test("参照されているキーを作り直すと、外部キーを外して付け直す", () =>
    run(
      `create table p (id integer primary key, a integer not null, constraint k unique (id, a));
       create table t (id integer primary key, a integer, b integer, constraint fk foreign key (a, b) references p (id, a) on delete cascade);
       insert into p values (1, 2); insert into t values (1, 1, 2)`,
      model(
        [
          { ...table("p", { ...A, notNull: true }), uniques: [{ name: "k", columns: ["a", "id"] }] },
          table("t", A, column("b", "integer")),
        ],
        [{ ...reference("t", ["a", "b"], "p", ["id", "a"]), onDelete: "cascade" }],
      ),
      ["unique:p.k"],
      async (_, sql) =>
        expect(sql).toMatch(
          /DROP CONSTRAINT fk;[\s\S]*DROP CONSTRAINT k;[\s\S]*ADD CONSTRAINT k [\s\S]*ADD CONSTRAINT fk[\s\S]*ON DELETE CASCADE/,
        ),
    ));

  test("外部キーの両側の型を、integer から text に変える", () =>
    run(
      `create table p (id integer primary key); create table t (id integer primary key, a integer constraint fk references p);
       insert into p values (1); insert into t values (1, 1)`,
      model(
        [{ ...table("p"), columns: [{ ...id, type: "text" }] }, table("t", column("a", "text"))],
        [reference("t", ["a"], "p", ["id"])],
      ),
      ["column:p.id:type", "column:t.a:type"],
    ));

  test("文字のデフォルトがあるカラムを、数に変える", () =>
    run(
      "create table t (id integer primary key, a text default '0'); insert into t values (1, '5')",
      model([table("t", column("a", "integer", { default: "0" }))]),
      ["column:t.a:type", "column:t.a:default"],
      async (db) => {
        await db.query("insert into t (id) values (2)");
        expect(await next(db, "select sum(a)::integer as a from t")).toBe(5);
      },
    ));

  test("デフォルトを、自動採番に変える。負の値と空の表では 1 から始める", async () => {
    const mine = model([table("t", { ...A, notNull: true, identity: "always" as const })]);
    for (const [rows, first] of [
      ["", 1],
      ["(1, -7)", 1],
      ["(1, 0)", 1],
      ["(1, 41), (2, 3)", 42],
    ] as const)
      await run(
        `create table t (id integer primary key, a integer not null default 7); ${rows === "" ? "" : `insert into t values ${rows}`}`,
        mine,
        ["column:t.a:identity", "column:t.a:default"],
        async (db) => expect(await next(db, "insert into t (id) values (9) returning a")).toBe(first),
      );
  });

  test("別の増分で番号を付けていた採番を外し、新しい採番を付ける", () =>
    run(
      `create table t (id integer primary key, a integer generated by default as identity (increment by -10 start with -10));
       insert into t (id) values (1), (2); alter table t alter a drop identity`,
      model([table("t", { ...A, notNull: true, identity: "byDefault" as const })]),
      ["column:t.a:identity"],
      async (db) => expect(await next(db, "insert into t (id) values (9) returning a")).toBe(1),
    ));

  test("自動採番の名前と同じ名前のテーブルを、一緒に足す", () =>
    run(
      "create table k (id integer primary key)",
      model([
        table("k"),
        { ...table("a"), columns: [{ ...id, identity: "always" as const }] },
        table("a_id_seq"),
        {
          ...table("b", column("n", "integer", { notNull: true, identity: "byDefault" })),
          indexes: [{ name: "b_n_seq", columns: [{ name: "id" }] }],
        },
      ]),
      [],
      async (db, sql) => {
        expect(sql).toMatch(/IDENTITY \(SEQUENCE NAME public\.a_id_seq1\)/);
        await db.query("insert into a default values; insert into b (id) values (1)");
      },
    ));

  test("長い名前でも、自動採番の名前を PostgreSQL と同じに読む", () =>
    withDatabase(host, async (db) => {
      const names = ["a", "t".repeat(63), "あ".repeat(21), "注文明細".repeat(5), `x${"表".repeat(20)}`];
      const used = new Set<string>();
      for (const t of names)
        for (const c of ["id", "番号".repeat(10), "c".repeat(40)]) {
          await db.query(`create table "${t}" ("${c}" integer generated always as identity)`);
          const { rows } = await db.query(
            "select relname::text as name from pg_class where relkind = 'S' and not relname = any($1)",
            [[...used]],
          );
          expect(rows).toEqual([{ name: sequenceName(t, c, (n) => used.has(n)) }]);
          used.add(rows[0].name);
          await db.query(`alter table "${t}" rename to "old_${used.size}"`);
        }
    }));

  test("serial の採番の名前とぶつかるテーブルは、理由を書いて残す", () =>
    withDatabase(host, async (db, name) => {
      await db.query("create table k (id integer primary key)");
      const mine = model([
        table("k"),
        { ...table("a"), columns: [{ ...id, type: "serial" }] },
        table("a_id_seq"),
      ]);
      const ran = await applyChosen(mine, db, host, name, none);
      expect(ran.error).toBeUndefined();
      expect(idsOf(ran.plan)).toEqual({ included: ["table:a_id_seq"], omitted: ["table:a"] });
      const again = await applyChosen(mine, db, host, name, none);
      expect(idsOf(again.plan)).toEqual({ included: ["table:a"], omitted: [] });
    }));

  test("消すテーブルの名前とインデックスの名前を、新しいものが使う", () =>
    run(
      `create table old (id integer primary key, v integer); create index i on old (v); create table t (id integer primary key, a integer, b varchar(10), c numeric(6,2))`,
      model([
        {
          ...table("t", A, B, C),
          indexes: [
            { name: "i", columns: [{ name: "a" }] },
            { name: "old", columns: [{ name: "c" }] },
          ],
        },
      ]),
      ["table:old", "index:t.i", "index:t.old"],
    ));
});
