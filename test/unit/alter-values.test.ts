// 必ず成功すると言える型とデフォルト。迷うものは、認めない側に入れる。
import { expect, test } from "vitest";
import { isConstant, isKnownCall, isSorted, keySize, widening } from "../../src/core/alter/values.ts";

test.each([
  ["smallint", "integer", "rewrite"],
  ["integer", "bigint", "rewrite"],
  ["int4", "int8", "rewrite"],
  ["serial", "bigserial", "rewrite"],
  ["varchar(10)", "varchar(20)", "quick"],
  ["character varying(10)", "text", "quick"],
  ["varchar(10)", "varchar", "quick"],
  ["varchar", "text", "quick"],
  ["numeric(10,2)", "numeric(12,2)", "quick"],
  ["numeric(10,2)", "numeric", "quick"],
])("%s → %s は広がる", (from, to, how) => {
  expect(widening(from, to)).toBe(how);
  // 逆向きは狭くなる
  expect(widening(to, from)).toBeUndefined();
});

test.each([
  ["integer", "integer"],
  ["integer", "bigserial"],
  ["integer", "numeric"],
  ["integer", "text"],
  ["integer", "double precision"],
  ["text", "varchar"],
  ["char(3)", "text"],
  ["char(3)", "char(5)"],
  ["numeric(10,2)", "numeric(12,3)"],
  ["numeric(10,2)", "numeric(12,1)"],
  ["real", "double precision"],
  ["date", "timestamp"],
  ["timestamp", "timestamptz"],
  ["timestamp(3)", "timestamp(6)"],
  ["json", "jsonb"],
  ["integer[]", "bigint[]"],
  ["varchar(5)[]", "varchar(9)[]"],
  ["mood", "text"],
])("%s → %s は認めない", (from, to) => expect(widening(from, to)).toBeUndefined());

test.each([
  ["0", "integer"],
  ["-32768", "smallint"],
  ["'5'::bigint", "bigint"],
  ["9999999999.99", "numeric(12,2)"],
  ["1.5", "double precision"],
  ["'it''s'", "text"],
  ["'abc'::character varying", "varchar(3)"],
  ["'あいう'", "varchar(3)"],
  ["TRUE", "boolean"],
  ["'2024-02-29'::date", "date"],
  ["'2024-02-29 23:59:59+09'", "timestamptz"],
  ["'{}'::jsonb", "jsonb"],
  ["'{}'::text[]", "text[]"],
  ["'00000000-0000-4000-8000-000000000001'", "uuid"],
])("%s は %s に必ず入る定数", (text, type) => expect(isConstant(text, type)).toBe(true));

test.each([
  ["32768", "smallint"],
  ["1.5", "integer"],
  ["99999999999.99", "numeric(12,2)"],
  ["0.005", "numeric(12,2)"],
  ["'abcd'", "varchar(3)"],
  ["'abcd'::character(4)", "varchar(9)"],
  ["'abc'::char", "char(3)"],
  ["'a\\b'", "text"],
  ["E'a'", "text"],
  ["'yes'", "integer"],
  ["1", "boolean"],
  ["1", "text"],
  ["'2023-02-29'", "date"],
  ["'now'", "timestamptz"],
  ["'today'", "date"],
  ["'2024-01-01 00:00:00+09'", "timestamp"],
  ["'{'", "jsonb"],
  ["'{1}'", "integer[]"],
  ["now()", "timestamptz"],
  ["1 + 1", "integer"],
  ["'a' || 'b'", "text"],
  ["'a'; drop table t; --'", "text"],
  ["'x'", "mood"],
  ["NULL", "text"],
])("%s を %s の定数とは認めない", (text, type) => expect(isConstant(text, type)).toBe(false));

test("関数のデフォルトは、型の合う決まったものだけ", () => {
  expect(isKnownCall("now()", "timestamptz(3)")).toBe(true);
  expect(isKnownCall("CURRENT_DATE", "date")).toBe(true);
  expect(isKnownCall("gen_random_uuid()", "uuid")).toBe(true);
  for (const [text, type] of [
    ["now()", "text"],
    ["my_now()", "timestamptz"],
    ["gen_random_uuid()", "text"],
    ["now() + '1 day'", "date"],
  ] as const)
    expect(isKnownCall(text, type)).toBe(false);
});

test("インデックスに使える型と、大きさの上限", () => {
  for (const type of ["integer", "text", "varchar(20)", "timestamptz(3)", "uuid", "integer[]", "jsonb"])
    expect(isSorted(type), type).toBe(true);
  for (const type of ["json", "xml", "point", "mood"]) expect(isSorted(type), type).toBe(false);
  expect(keySize("varchar(100)")).toBe(408);
  // 長さに上限のないものは、値によって失敗する
  for (const type of ["text", "varchar", "numeric", "jsonb", "bytea", "integer[]"])
    expect(keySize(type), type).toBeUndefined();
});
