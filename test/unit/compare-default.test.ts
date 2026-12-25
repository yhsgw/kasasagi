// デフォルトの式の比べ方。DB を使わずに、「同じ」と言ってよいものと、言ってはいけないものを確かめる。
import { describe, expect, test } from "vitest";
import { compareDefaults } from "../../src/core/compare/expression.ts";
import { comparedType } from "../../src/core/compare/types.ts";
import type { Database } from "../../src/core/model.ts";

type Case = [Database, type: string, mine: string | undefined, theirs: string | undefined];

const judge = ([database, type, mine, theirs]: Case) =>
  compareDefaults(database, comparedType(database, type), mine, theirs);
const both = ([database, type, mine, theirs]: Case) => [
  judge([database, type, mine, theirs]),
  judge([database, type, theirs, mine]),
];

describe("同じ意味の書き方", () => {
  test.each<Case>([
    ["postgresql", "varchar(20)", "'new'", "'new'::character varying"],
    ["postgresql", "integer", "-1", "'-1'::integer"],
    ["postgresql", "text", "NULL", undefined],
    ["postgresql", "text", "NULL::text", undefined],
    ["postgresql", "timestamptz", "current_timestamp", "now()"],
    ["postgresql", "text", "lower('A')", "lower('A'::text)"],
    ["postgresql", "integer", "floor(random() * 100)", "floor((random() * (100)::double precision))"],
    ["postgresql", "public.mood", "'good'", "'good'::public.mood"],
    ["mysql", "decimal(12,2)", "1.50", "1.5"],
    ["mysql", "decimal(30,10)", "12345678901234567890.12345678905", "12345678901234567890.1234567891"],
    ["mysql", "datetime", "now() on update now()", "CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"],
    ["mariadb", "datetime", "now()", "current_timestamp()"],
    ["sqlite", "integer", "( 1+2 )", "1+2"],
    ["bigquery", "TIMESTAMP", "current_timestamp()", "CURRENT_TIMESTAMP()"],
    ["bigquery", "STRING", '"a"', "'a'"],
  ])("%s %s: %s と %s", (...c) => expect(both(c)).toEqual(["same", "same"]));
});

describe("違うと出るべき組", () => {
  test.each<Case>([
    ["postgresql", "text", "'a'", undefined],
    ["postgresql", "text", "''", undefined],
    ["postgresql", "text", "''", "' '::text"],
    ["postgresql", "text", "'new'", "'New'::text"],
    ["postgresql", "varchar(20)", "'new'", "'pending'::character varying"],
    ["postgresql", "text", "'1.0'", "'1'::text"],
    ["postgresql", "text", "'null'", undefined],
    ["postgresql", "text", "E'a\\nb'", "'a\\nb'::text"],
    ["postgresql", "integer", "1", "'-1'::integer"],
    ["postgresql", "integer", "10", "1"],
    ["postgresql", "numeric", "9007199254740993", "'9007199254740992'::bigint"],
    ["postgresql", "numeric(5,2)", "0.10", "0.01"],
    ["postgresql", "boolean", "true", "false"],
    ["postgresql", "date", "'2026-01-01'", "'2026-01-02'::date"],
    ["postgresql", "public.mood", "'good'", "'bad'::public.mood"],
    ["mysql", "boolean", "true", "false"],
    ["mysql", "decimal(12,2)", "1.23", "1.24"],
    ["mysql", "varchar(20)", "1.50", "'1.5'"],
    ["mysql", "varchar(20)", "'a\\\\b'", "'ab'"],
    ["mysql", "varchar(20)", "'a\\%'", "'a%'"],
    ["mysql", "datetime", "'2026-01-01'", "'2026-01-01 09:00:00'"],
    ["mysql", "datetime", "now()", undefined],
    ["mysql", "enum('new','done')", "'new'", "'done'"],
    ["mariadb", "int", "0", "1"],
    ["mysql", "double", "0.5", "100"],
    ["postgresql", "real", "0", "'-1'::integer"],
    ["sqlite", "text", "'a'", "'b'"],
    ["sqlite", "text", "1.0", "1"],
    ["bigquery", "STRING", "'a'", "'b'"],
  ])("%s %s: %s と %s", (...c) => expect(both(c)).toEqual(["different", "different"]));
});

describe("同じとも違うとも言わず、要確認にする組", () => {
  test.each<Case>([
    // 意味が違うのに、書き方の違いに見えやすいもの
    ["postgresql", "integer", "1 / 2", "(1 / 2.0)"],
    ["postgresql", "integer", "10 / 3", "((10)::numeric / (3)::numeric)"],
    ["postgresql", "integer", "(1 + 2) * 3", "(1 + (2 * 3))"],
    ["postgresql", "integer", "10 - (2 - 1)", "((10 - 2) - 1)"],
    ["postgresql", "text", "E'\\x41'", "'x41'::text"],
    ["postgresql", "text", '"current_user"', "CURRENT_USER"],
    ["postgresql", "varchar(20)", "'abc'::varchar(2)", "'abc'::character varying"],
    ["postgresql", "text", "f('a'::varchar)", "f('a'::text)"],
    ["postgresql", "text", "f(null::integer)", "f(NULL::text)"],
    ["postgresql", "timestamptz", "now()", "clock_timestamp()"],
    ["postgresql", "timestamp", "now() at time zone 'utc'", "(now() AT TIME ZONE 'jst'::text)"],
    ["postgresql", "timestamptz", "now() + interval '1 day'", "(now() + '2 days'::interval)"],
    ["postgresql", "text", "'a' || 'b'", "'ab'::text"],
    ["postgresql", "boolean", "1 = 2 is null", "(1 = (2 IS NULL))"],
    ["mysql", "datetime", "now()", "now(6)"],
    ["mysql", "datetime", "now()", "CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"],
    ["mysql", "varchar(20)", "_latin1'é'", "'é'"],
    ["mysql", "int", "(1 || 2 and 3)", "((1 or 2) and 3)"],
    ["mysql", "int", "(a = b like c)", "(a = (b like c))"],
    ["mysql", "int", "(1 xor 1 and 0)", "((1 xor 1) and 0)"],
    ["mysql", "float", "0.123456789", "0.123457"],
    ["postgresql", "double precision", "0.1", "0.1000000001"],
    ["mariadb", "double", "(pi())", "3.141592653589793"],
    ["postgresql", "interval", "'24 hours'", "'24:00:00'::interval"],
    ["sqlite", "text", '"a"', "'a'"],
    ["bigquery", "STRING", "r'a\\n'", "'a\\n'"],
  ])("%s %s: %s と %s", (...c) => {
    for (const verdict of both(c)) expect(verdict).toMatch(/^(review|likely)$/);
  });
});

test("深い入れ子や長い式でも、止まったり落ちたりしない", () => {
  const deep = `${"(".repeat(50_000)}1${")".repeat(50_000)}`;
  const long = Array.from({ length: 50_000 }, () => "1").join("+");
  for (const text of [deep, long, "-".repeat(50_000), "'", "$$", "1 +", "(", "case when"]) {
    expect(judge(["postgresql", "integer", text, "2"])).toMatch(/^(review|likely)$/);
  }
});
