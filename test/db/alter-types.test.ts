// 型の変更の前に確かめる SELECT 文を、すべての型の組と値で、本物の ALTER TABLE と突き合わせる。
// 0 件なら、必ず成功し、値も変わらない。0 件でなければ、失敗するか、値が変わる(そう言えない組には、そう書く)。
import { expect, test } from "vitest";
import { castPath, convert, lossOf } from "../../src/core/alter/convert.ts";
import { widening } from "../../src/core/alter/values.ts";
import { readForAlter } from "../../src/server/import/postgresql.ts";
import { HOSTS, withDatabase } from "./server.ts";

const TEXTS = [
  "",
  " ",
  "a",
  "abc  ",
  "0",
  "-0",
  "007",
  " 12",
  "12 ",
  "+5",
  "1.50",
  "1.5",
  ".5",
  "-0.004",
  "123456.789",
  "32768",
  "-32768",
  "2147483648",
  "9223372036854775808",
  "1e3",
  "NaN",
  "true",
  "t",
  "YES",
  "false",
  "infinity",
  "あいう",
  "2020-01-02",
  "2020-01-02 03:04:05.678901",
  "2020-01-02 03:04:05+09",
  "03:04:05",
  "00000000-0000-4000-8000-00000000000a",
  "00000000-0000-4000-8000-00000000000A",
  '{"a": 1, "a": 2}',
  "[1]",
  "12345678901234567890.123",
  "１２",
  "\t1",
  "0x10",
  "1_000",
];
const VALUES: [types: string[], values: string[]][] = [
  [["text", "varchar(5)", "char(5)", "char(40)", "name"], TEXTS],
  [
    ["smallint", "integer", "bigint"],
    [
      "0",
      "1",
      "-1",
      "99",
      "100",
      "-32768",
      "32767",
      "32768",
      "16777217",
      "-2147483648",
      "2147483647",
      "9007199254740993",
      "9223372036854775807",
      "-9223372036854775808",
    ],
  ],
  [
    ["numeric", "numeric(6,2)", "numeric(5,1)", "numeric(10,0)", "numeric(3,-2)", "numeric(40,20)"],
    [
      "0",
      "1",
      "1.5",
      "2.5",
      "-0.5",
      "0.004",
      "0.05",
      "99.99",
      "999.95",
      "9999.99",
      "32767.4",
      "32767.5",
      "-32768.5",
      "2147483647.5",
      "12300",
      "12345",
      "NaN",
      "Infinity",
      "-Infinity",
      "0.1",
      "1e-50",
      "1e40",
      "123456789012345678.9",
    ],
  ],
  [
    ["real", "double precision"],
    [
      "0",
      "-0",
      "1",
      "0.1",
      "0.5",
      "1.5",
      "2.5",
      "1e10",
      "16777217",
      "123456789.125",
      "1e-40",
      "1e39",
      "1e300",
      "NaN",
      "Infinity",
      "-Infinity",
      "3.4028235e38",
      "99999.99",
    ],
  ],
  [["boolean"], ["true", "false"]],
  [["date"], ["2020-01-02", "0001-01-01", "0044-03-15 BC", "infinity", "-infinity", "294277-01-01"]],
  [
    ["timestamp", "timestamp(0)", "timestamptz"],
    [
      "2020-01-02 00:00:00",
      "2020-01-02 03:04:05.678901",
      "2020-01-02 03:04:05.6",
      "infinity",
      "-infinity",
      "1900-01-01 00:00:00",
      "0044-03-15 00:00:00 BC",
    ],
  ],
  [
    ["time", "time(0)", "timetz"],
    ["00:00:00", "03:04:05.678901", "24:00:00", "23:59:59.9"],
  ],
  [["interval"], ["1 day", "36 hours", "1 mon 0.5 sec", "-1 day"]],
  [["uuid"], ["00000000-0000-4000-8000-00000000000a"]],
  [
    ["json", "jsonb"],
    ['{"a": 1, "a": 2}', '{"b": 1, "a": 2}', "[1,  2]", "1", '"x"', "null", "1.50"],
  ],
  [["bytea"], ["\\x00ff", "\\x"]],
  [
    ["integer[]", "bigint[]", "text[]"],
    ["{1,2}", "{}", "{NULL}"],
  ],
];
const TYPES = VALUES.flatMap(([types, values]) => types.map((type) => ({ type, values })));

/** 値を 1 つずつ、行が 1 つの表に入れて、数える文と ALTER TABLE を試す */
const PROBE = `create function probe(a text, b text, how text, cond text, vals text[]) returns table (v text, n bigint, outcome text)
language plpgsql as $$
declare old text; new text; numbers boolean := a !~ 'char|text|name';
begin
  foreach v in array vals || null::text loop
    begin
      execute format('create temp table p (x %s) on commit preserve rows', a);
      execute format('insert into p values (%L::text::%s)', v, a);
    exception when others then continue;
    end;
    execute 'select x::text from p' into old;
    execute 'select count(*) from p where ' || cond into n;
    new := null;
    begin
      execute 'alter table p alter column x type ' || b || how;
      outcome := 'changed';
      begin
        execute format('select x::%s::text from p', case a when 'name' then 'text' else a end) into new;
      exception when others then
        -- 直に戻す変換がなければ、文字を通して戻す
        begin
          execute format('select x::text::%s::text from p', a) into new;
        exception when others then null;
        end;
      end;
      if new is not distinct from old then outcome := 'same'; end if;
      -- 小数の末尾の 0 と、-0 の符号は、同じ数とみなす
      if new ~ '^-?[0-9.]+$' and old ~ '^-?[0-9.]+$' and (
        case when numbers then new::numeric = old::numeric
        else new like '%.%' and rtrim(rtrim(new, '0'), '.') = case when old like '%.%' then rtrim(rtrim(old, '0'), '.') else old end end
      ) then outcome := 'same'; end if;
    exception when others then outcome := 'failed: ' || sqlerrm;
    end;
    drop table p;
    return next;
  end loop;
end $$`;

const PAIRS = TYPES.flatMap((a) => TYPES.filter((b) => a.type !== b.type).map((b) => ({ ...a, to: b.type })));

test.each(HOSTS.map((host, i) => [host, i] as const))(
  "0 件なら成功して値も同じ、0 件でなければ失敗するか変わる: %s",
  { timeout: 300_000 },
  async (host, at) => {
    await withDatabase(host, async (db, database) => {
      const { facts } = await readForAlter({ host, database, user: "postgres" }, "public");
      await db.query(PROBE);
      const wrong: string[] = [];
      let tried = 0;
      // 型の変換は版でほとんど変わらないので、版ごとに分けて試す
      for (const { type: from, values, to } of PAIRS.filter((_, i) => i % HOSTS.length === at)) {
        const path = castPath(from, to, facts.casts);
        const loss = widening(from, to) === undefined ? lossOf("x", from, to) : { where: true as const };
        const how = path === "using" ? ` using ${convert("x", from, to)}` : "";
        const { rows } = await db
          .query<{ v: string; n: string; outcome: string }>("select * from probe($1, $2, $3, $4, $5)", [
            from,
            to,
            how,
            loss.where === true ? "false" : loss.where,
            values,
          ])
          .catch((e: Error) => {
            throw new Error(`${from} → ${to}: ${e.message}\n${loss.where}`);
          });
        for (const { v, n, outcome } of rows) {
          tried++;
          const row = `${from} → ${to} ${JSON.stringify(v)}: ${n} 件、${outcome}`;
          if (path === undefined) {
            if (!outcome.startsWith("failed")) wrong.push(`変換できないはず: ${row}`);
            continue;
          }
          if (n === "0" && outcome !== "same") wrong.push(`見逃し: ${row}`);
          if (n !== "0" && outcome === "same" && !("inexact" in loss)) wrong.push(`余計: ${row}`);
          if (outcome === "changed" && !("silent" in loss)) wrong.push(`黙って変わるとの注意がない: ${row}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(tried).toBeGreaterThan(2_000);
    });
  },
);
