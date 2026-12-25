// 比較のテストで使う、型とデフォルトの書き方。人が普通に書く形で、DB が返す形とは違うものを集めている。
import { expect } from "vitest";
import { compareModels } from "../src/core/compare/diff.ts";
import { compareDefaults } from "../src/core/compare/expression.ts";
import { comparedType } from "../src/core/compare/types.ts";
import type { Skipped } from "../src/core/dialects/dialect.ts";
import { type Column, type Database, emptyModel, type Model } from "../src/core/model.ts";

type Connected = Exclude<Database, "bigquery">;

/** DB に流して取り込むと、同じと分かるもの */
export const TYPES: Record<Connected, readonly string[]> = {
  postgresql: [
    ..."int int4 int8 int2 INTEGER BIGINT float float(10) float(30) float4 float8 bool boolean text".split(
      " ",
    ),
    ..."character varying(20)|character varying|VARCHAR(20)|varchar (20)|char|character(3)|bpchar(3)".split(
      "|",
    ),
    ..."decimal|decimal(10)|decimal(10,2)|decimal(10, 2)|dec(5,1)|numeric|numeric(5,0)|money".split("|"),
    ..."timestamp with time zone|timestamp without time zone|timestamp(3) with time zone|timestamptz (3)".split(
      "|",
    ),
    ..."time with time zone|time(0)|interval|interval day to second|date|uuid|json|jsonb|bytea|xml|inet".split(
      "|",
    ),
    ..."bit|bit varying(5)|bit varying|national character varying(5)|tsvector|int4range|point|oid".split("|"),
    ..."text []|integer[][]|integer[3]|int ARRAY|int array[4]|varchar(5)[]|timestamp with time zone[]".split(
      "|",
    ),
    ..."serial|serial8|smallserial|pg_catalog.int4".split("|"),
  ],
  mysql: [
    ..."INT|integer|int(11)|int(11) unsigned|INT UNSIGNED|integer unsigned zerofill|tinyint(1)|tinyint(4)".split(
      "|",
    ),
    ..."bool|bigint(20)|bigint signed|dec(10)|decimal|numeric(10,2)|decimal(10, 2)|fixed(5)|decimal(5,1) unsigned".split(
      "|",
    ),
    ..."double precision|real|float|float(10)|float(30)|float(7,3)|character varying(20)|VARCHAR(20)|varchar (20)".split(
      "|",
    ),
    ..."char|char(3)|binary|varbinary(5)|bit|bit(8)|long|long varchar|long varbinary".split("|"),
    ..."text|text(60)|text(100)|text(70000)|blob(10)|blob(300)|blob(70000)|tinytext|mediumtext|longblob".split(
      "|",
    ),
    ..."datetime(0)|DATETIME(6)|timestamp|time(3)|date|year(4)|json|serial|geometrycollection|point".split(
      "|",
    ),
    ..."ENUM('A', 'b')|enum('a ')|set('x','y')|enum('it''s')".split("|"),
  ],
  mariadb: [
    ..."INT|integer|int(11)|INT UNSIGNED|tinyint(1)|bool|bigint(20)|bigint signed|dec(10)|decimal|numeric(10,2)".split(
      "|",
    ),
    ..."double precision|real|float(10)|float(30)|character varying(20)|varchar (20)|char|binary|bit".split(
      "|",
    ),
    ..."long|long varbinary|text(60)|text(100)|text(70000)|blob(10)|blob(300)|datetime(0)|DATETIME(6)|year(4)".split(
      "|",
    ),
    ..."json|uuid|inet6|inet4|serial|geometrycollection|ENUM('A', 'b')|enum('a ')|set('x','y')".split("|"),
  ],
  sqlite:
    "INTEGER|INT|VARCHAR(20)|varchar (20)|decimal(10, 2)|Text|DOUBLE PRECISION|blob|datetime|boolean".split(
      "|",
    ),
};

type Default = readonly [type: string, expression: string];

const pg = (type: string, ...expressions: string[]): Default[] => expressions.map((e) => [type, e]);
const MYSQL: Default[] = [
  ...pg("int", "1", "-1", "+1", "'0'", "(1 + 2)", "true", "(if(true, 1, 0))", "(floor(rand() * 100))"),
  ...pg("int", "(year(now()))", "(10 * (2 - 1))"),
  ...pg("decimal(12,2)", "0", "0.00", "1.50", "1.234", "1.235", "'1.5'", "-1.005"),
  ...pg("double", "1e3", "0.50"),
  ...pg(
    "varchar(20)",
    "''",
    "'active'",
    '"active"',
    "'it''s'",
    "'it\\'s'",
    "1",
    "1.50",
    "('x')",
    "_utf8mb4'x'",
  ),
  ...pg("varchar(20)", "NULL", "null", "'日本語'", "'a\\\\b'"),
  ...pg("text", "('x')"),
  ...pg("boolean", "TRUE", "false", "0", "1"),
  ...pg("datetime", "current_timestamp", "now()", "NOW()", "current_timestamp()", "localtimestamp", "now(0)"),
  ...pg("datetime", "now() on update now()", "'2026-01-01'", "'2026-1-1 9:00'", "(now() + interval 1 day)"),
  ...pg("datetime(6)", "now(6)", "now(6) on update now(6)"),
  ...pg("datetime(3)", "'2026-01-01 00:00:00'"),
  ...pg("date", "(CURRENT_DATE)", "(curdate())", "(current_date)", "'2026-01-01'"),
  ...pg("time", "'9:00'"),
  ...pg("char(36)", "(uuid())"),
  ...pg("json", "('{}')", "(json_object())", "(JSON_ARRAY())", "(json_object('a', 1))"),
  ...pg("set('x','y')", "'y,x'"),
  ...pg("bit(1)", "0", "b'1'"),
  ...pg("varchar(64)", "(concat('a', 'b'))", "(CONCAT('a','b'))", "(upper(left('abc', 2)))"),
  ...pg("varchar(64)", "(case when true then 'a' else 'b' end)"),
];

/** 人が書いたデフォルト。DB に流して取り込むと、同じと分かるもの */
export const DEFAULTS: Record<Connected, readonly Default[]> = {
  postgresql: [
    ...pg("integer", "0", "-1", "+1", "1 + 2", "(1)", "2 * (3 + 4)", "'1'", "abs(-1)"),
    ...pg("integer", "extract(year from now())", "coalesce(null, 1)", "floor(random() * 100)"),
    ...pg("bigint", "-1", "9999999999"),
    ...pg("numeric(5,2)", "'1.5'", "1.50", "0.00", ".5", "-0.5"),
    ...pg("double precision", "1e3", "0.1"),
    ...pg("real", "-0.5"),
    ...pg("text", "''", "'active'", "'it''s'", "E'a\\nb'", "'a\\b'", "'日本語'", "$$a'b$$", "NULL", "null"),
    ...pg("text", "lower('A')", "'a' || 'b'", "md5(random()::text)", "current_setting('app.x', true)"),
    ...pg("text", "to_char(now(), 'YYYY')", "CASE WHEN true THEN 'a' ELSE 'b' END", "cast('a' as text)"),
    ...pg("text", "left('abc', 2)", "substring('abc' from 1 for 2)", "current_user", "'x'::text"),
    ...pg("varchar(20)", "'active'", "'x'::varchar", "'x'::text"),
    ...pg("char(3)", "'abc'"),
    ...pg("boolean", "TRUE", "false", "'t'", "'false'"),
    ...pg("timestamptz", "NOW()", "now()", "current_timestamp", "now() + interval '1 day'", "'infinity'"),
    ...pg("timestamp", "(now() at time zone 'utc')", "timezone('utc', now())", "localtimestamp"),
    ...pg("date", "current_date", "'2026-01-01'", "date '2026-01-01'", "'2026-1-1'", "now()::date"),
    ...pg("date", "(current_date + 30)"),
    ...pg("time", "'9:00'"),
    ...pg("interval", "'1 day'"),
    ...pg("uuid", "gen_random_uuid()", "'00000000-0000-0000-0000-000000000000'"),
    ...pg("jsonb", "'{}'", '\'{"b":1,"a":2}\''),
    ...pg("json", "'[]'"),
    ...pg("text[]", "'{}'", "array['a','b']", "array[]::text[]"),
    ...pg("integer[]", "'{1,2}'"),
    ...pg("bytea", "'\\x00'"),
    ...pg("inet", "'127.0.0.1'"),
    ...pg("bit(3)", "B'101'"),
  ],
  mysql: [...MYSQL, ["int", "(1 << 3)"], ["binary(16)", "(uuid_to_bin(uuid()))"], ["binary(2)", "x'0102'"]],
  mariadb: [...MYSQL, ["varchar(20)", "concat('a', 'b')"]],
  sqlite: [
    ...pg("text", "'a'", "NULL", "(datetime('now'))", "(lower(hex(randomblob(16))))", "CURRENT_TIMESTAMP"),
    ...pg("integer", "0", "-1", "( 1+2 )", "TRUE"),
    ...pg("real", "1.50"),
  ],
};

/**
 * DB が書き直すので、同じとは言い切れないもの。「違う」とも「同じ」とも言わず、要確認になればよい。
 */
export const UNSURE: Record<Exclude<Connected, "sqlite">, readonly Default[]> = {
  postgresql: [
    ...pg("interval", "interval '1 hour'", "'24 hours'", "'P1D'"),
    ...pg("timestamptz", "'2026-01-01 00:00:00+09'"),
    ...pg(
      "text",
      "trim('  a ')",
      "position('a' in 'ba')",
      "encode(sha256('x'), 'hex')",
      "('a' COLLATE \"C\")",
    ),
    ...pg("integer", "1 << 3"),
  ],
  mysql: [
    ...pg("datetime", "(date_add(now(), interval 7 day))"),
    ...pg("date", "(date(now()))"),
    ...pg("int", "(10 div 3)"),
    ...pg("enum('a','b')", "'B'"),
  ],
  mariadb: [
    ...pg("datetime", "(date_add(now(), interval 7 day))"),
    ...pg("int", "(length('abc') + 1)", "(10 div 3)"),
    ...pg("double", "(pi())"),
    ...pg("boolean", "(not false)"),
    ...pg("enum('a','b')", "'B'"),
  ],
};

/** DB から取り込んだものと比べて、違いとして出るもの。ビューの文の要確認は、DB が書き直すので除く */
export function differencesFrom(mine: Model, theirs: Model, skipped: readonly Skipped[] = []): unknown[] {
  return compareModels(mine, theirs, { from: "database", skipped }).differences.filter(
    (d) => !(d.id === `view:${d.name}:sql` && d.certainty === "review"),
  );
}

/** 見本を並べたモデルと、それを人が書いたままの形で作る SQL */
export function sampleTables(database: Connected): { model: Model; sql: string } {
  const unsure = database === "sqlite" ? [] : UNSURE[database];
  // MySQL の serial は、1 つのテーブルに 1 つだけ
  const [serial, others] = [true, false].map((s) => TYPES[database].filter((t) => /serial/.test(t) === s));
  const groups: [string, Column[]][] = [
    ...(serial ?? []).map((t, i): [string, Column[]] => [`serial${i}`, [{ name: "id", type: t }]]),
    ["types", (others ?? []).map((type, i) => ({ name: `c${i}`, type }))],
    ["defaults", DEFAULTS[database].map(([type, value], i) => ({ name: `c${i}`, type, default: value }))],
    ["unsure", unsure.map(([type, value], i) => ({ name: `c${i}`, type, default: value }))],
  ];
  const tables = groups.filter(([, c]) => c.length > 0).map(([name, columns]) => ({ name, columns }));
  const line = (c: Column) => `${c.name} ${c.type}${c.default === undefined ? "" : ` DEFAULT ${c.default}`}`;
  return {
    model: { ...emptyModel("x", database), tables },
    sql: tables.map((t) => `CREATE TABLE ${t.name} (${t.columns.map(line).join(", ")});`).join("\n"),
  };
}

/** 見本を DB に流して取り込んだものと、比べる */
export function expectSampleComparison(model: Model, back: Model, skipped: readonly Skipped[] = []): void {
  const { differences } = compareModels(model, back, { from: "database", skipped });
  const label = (table: string | undefined, name: string) => {
    const of = (m: Model) => m.tables.find((t) => t.name === table)?.columns.find((c) => c.name === name);
    return { mine: of(model), theirs: of(back) };
  };
  const unsure = differences.filter((d) => d.table === "unsure" && d.certainty === "review");
  expect(
    differences.filter((d) => !unsure.includes(d)).map((d) => ({ id: d.id, ...label(d.table, d.name) })),
  ).toEqual([]);
  // 同じと分かるようになったら、DEFAULTS に移す
  const count = model.tables.find((t) => t.name === "unsure")?.columns.length ?? 0;
  expect(unsure).toHaveLength(count);
  expectNoFalseSame(model, back);
}

/**
 * 別々の書き方どうしを総当たりで比べ、「同じ」と言ったなら DB の返す形も同じであること、
 * 「違う」と言ったなら DB の返す形も違うことを確かめる。
 */
function expectNoFalseSame(model: Model, back: Model): void {
  const { database } = model;
  const wrong: unknown[] = [];
  for (const name of ["defaults", "unsure"]) {
    const [mine, theirs] = [model, back].map((m) => m.tables.find((t) => t.name === name)?.columns ?? []);
    for (const [i, a] of (mine ?? []).entries()) {
      for (const [j, b] of (mine ?? []).entries()) {
        if (a.type !== b.type || i === j) continue;
        const [x, y] = [theirs?.[i]?.default, theirs?.[j]?.default];
        const verdict = compareDefaults(database, comparedType(database, a.type ?? ""), a.default, y);
        const same = plain(x) === plain(y);
        if ((verdict === "same" && !same) || (verdict === "different" && same)) {
          wrong.push({ type: a.type, mine: a.default, theirs: y, own: x, verdict });
        }
      }
    }
  }
  expect(wrong).toEqual([]);
}
/** 形は違うが、同じ値だと分かっているものをそろえる */
const plain = (text: string | undefined) =>
  text
    ?.replace(/^'(-?[\d.]+)'::(integer|bigint|numeric)$/, "$1")
    .replace(/^\(\+ (\d+)\)$/, "$1")
    .replace(/^'?(-?\d+\.\d*?)0+'?$/, "$1")
    .replace(/^('[^']*')::(text|character varying)$/, "$1")
    .replace(/^(current|local)_?timestamp(\(\))?$/i, "now()")
    .replace(/^\((now\(\)) AT TIME ZONE ('utc'::text)\)$/, "timezone($2, $1)");
