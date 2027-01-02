// MariaDB の DDL と検査。DDL は、保存しておいた結果と比べる(本物の MariaDB で通ることは test/db で確かめる)。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { dialectOf, generateDdl } from "../../src/core/dialects/index.ts";
import { MARIADB_SOURCE } from "../../src/core/dialects/mariadb/catalog.ts";
import {
  type Definition,
  modelFromDefinition,
  parseDefinition,
} from "../../src/core/dialects/mysql/catalog.ts";
import { detailText } from "../../src/core/dialects/note-text.ts";
import { parseModel, serializeModel } from "../../src/core/file.ts";
import { emptyModel, type Model } from "../../src/core/model.ts";
import { ACCEPTED, forMariadb, REJECTED, trickyMariadb } from "../mariadb-samples.ts";
import { written } from "../notes.ts";
import { checkDesign, say } from "../texts.ts";

const file = (name: string) => `../frozen/mariadb/${name}`;
const { typeError } = dialectOf({ database: "mariadb" });

test.each<[string, () => Model]>([
  [
    "shop",
    () =>
      forMariadb(
        parseModel(readFileSync(new URL("../../examples/shop.kasasagi.json", import.meta.url), "utf8")),
      ),
  ],
  ["tricky", () => trickyMariadb()],
  ["tricky-schema", () => trickyMariadb("Sales 部")],
])("DDL と保存するファイル: %s", async (name, model) => {
  await expect(generateDdl(model())).toMatchFileSnapshot(file(`${name}.sql`));
  const text = serializeModel(model());
  await expect(text).toMatchFileSnapshot(file(`${name}.kasasagi.json`));
  expect(serializeModel(parseModel(text))).toBe(text);
});

test("設計の検査", async () => {
  const lines = [...REJECTED, ...ACCEPTED].map(([title, part]) =>
    JSON.stringify([title, ...checkDesign({ ...emptyModel("x", "mariadb"), ...part })]),
  );
  expect(lines.join("\n")).not.toContain("MySQL");
  await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(file("check.jsonl"));
});

test("型", () => {
  for (const type of [
    "uuid",
    "inet6",
    "vector(3)",
    "geometrycollection",
    "GeometryCollection",
    "decimal(65,38)",
  ])
    expect(typeError(type), type).toBeUndefined();
  expect(say(typeError("geomcollection"))).toMatch(/geometrycollection/);
  expect(say(typeError("vector"))).toMatch(/長さ/);
  expect(say(typeError("uuid(3)"))).toMatch(/括弧/);
  expect(say(typeError("jsonb"))).toMatch(/MariaDB にありません。json/);
});

test("一部の版にしかない型には、注意を出す", () => {
  const columns = ["vector(3)", "xmltype"].map((type, i) => ({ name: `c${i}`, type }));
  const model = { ...emptyModel("x", "mariadb"), tables: [{ name: "t", columns }] };
  expect(checkDesign(model).map((i) => i.message)).toEqual([
    "t: 主キーがありません",
    expect.stringMatching(/c0: VECTOR .*11\.4 では使えません/),
    expect.stringMatching(/c1: XMLTYPE .*11\.8 と 11\.4 では使えません/),
  ]);
});

describe("取り込み", () => {
  const read = (column: object, more: object = {}) => {
    const definition = parseDefinition(
      JSON.stringify({
        ...{ format: "kasasagi-mariadb-1", version: "12.3.4-MariaDB", database: "d", indexes: null },
        ...{ foreignKeys: null, checks: null, triggers: null, routines: null, events: null },
        ...{ databaseCollation: "utf8mb4_bin", serverCollation: "utf8mb4_bin", grantedTables: 0 },
        tables: [{ name: "t", type: "BASE TABLE", engine: "InnoDB", options: "", comment: "" }],
        columns: [
          {
            ...{ table: "t", position: 1, name: "c", type: "varchar(99)", nullable: "YES", default: "NULL" },
            ...{ extra: "", generation: null, comment: "", collated: 0, collation: null },
            ...column,
          },
        ],
        ...more,
      }),
    ) as Definition;
    const { model, skipped } = modelFromDefinition(MARIADB_SOURCE, "x", definition);
    return { column: model.tables[0]?.columns[0], skipped: written(skipped) };
  };
  test.each<[string, string | null, string | undefined]>([
    ["varchar(99)", "NULL", undefined],
    ["varchar(99)", null, undefined],
    ["varchar(99)", "'NULL'", "'NULL'"],
    ["text", "'it\\'s'", "'it''s'"],
    ["varchar(99)", "'it''s \\\\ x'", "'it''s \\\\ x'"],
    ["int(11)", "3", "3"],
    ["tinyint(1)", "1", "true"],
    ["decimal(8,2)", "1.50", "1.5"],
    ["timestamp(3)", "current_timestamp(3)", "CURRENT_TIMESTAMP(3)"],
    ["datetime", "current_timestamp()", "CURRENT_TIMESTAMP"],
    ["bit(3)", "b'101'", "b'101'"],
    ["varbinary(9)", "x'00ff'", "x'00ff'"],
    ["int(11)", "(1 + 2)", "(1 + 2)"],
    ["varchar(99)", "'nextval(x)'", "'nextval(x)'"],
  ])("デフォルト: %s %s", (type, text, expected) => {
    const { column, skipped } = read({ type, default: text });
    expect(column?.default).toBe(expected);
    expect(skipped).toEqual([]);
  });
  test.each([
    ["varbinary(9)", "'\\0?'", /バイト列/],
    ["bigint(20)", "nextval(`d`.`s`)", /シーケンス/],
  ])("戻せないデフォルトは、落として知らせる: %s", (type, text, reason) => {
    const { column, skipped } = read({ type, default: text });
    expect(column?.default).toBeUndefined();
    expect(skipped).toEqual([{ kind: "デフォルト", name: "t.c", detail: expect.stringMatching(reason) }]);
  });
  test.each([
    ["", []],
    ["stats_persistent=1 row_format=DYNAMIC", []],
    [
      "row_format=DYNAMIC `PAGE_COMPRESSED`=1 `page_compression_level`=9 `encrypted`='yes'",
      ["`PAGE_COMPRESSED`=1", "`page_compression_level`=9", "`encrypted`='yes'"],
    ],
    ["`encrypted`='DUMMY' `encryption_key_id`=1", ["`encrypted`", "`encryption_key_id`=1"]],
    ["`SETTING`='DUMMY' checksum=1 `OTHER`=DUMMY", ["`SETTING`", "`OTHER`"]],
    ["`a`='DUMMY `b`=DUMMY' `c ``d`='it''s DUMMY' `e`=''", ["`a`", "`c ``d`", "`e`"]],
    ["`a`='DUMMY\\' `b`=DUMMY' `c`=1", ["`a`", "`c`"]],
    ["`a`='DUMMY `b`=DUMMY", ["`a`"]],
    ["`a`='DUMMY' `b", ["`a`"]],
  ])("テーブルの指定は、意味の分かるものだけ値を出し、ほかは名前だけを出す: %s", (options, expected) => {
    const tables = [{ name: "t", type: "BASE TABLE", engine: "InnoDB", options, comment: "" }];
    const { skipped } = read({}, { tables });
    expect(skipped).toEqual(expected.map((detail) => ({ kind: "テーブルの指定", name: "t", detail })));
  });
  test("長くて壊れた指定でも、すぐに読み終わる", () => {
    const long = ["`".repeat(200_000), "`a`='".repeat(40_000), "` ".repeat(100_000), "`a".repeat(100_000)];
    const started = performance.now();
    for (const options of long)
      read({}, { tables: [{ name: "t", type: "BASE TABLE", engine: "InnoDB", options, comment: "" }] });
    expect(performance.now() - started).toBeLessThan(2000);
  });
  test("JSON 型だけを json に戻す", () => {
    const json = { type: "longtext", collation: "utf8mb4_bin", collated: 1 };
    const check = { table: "t", name: "c", level: "Column", clause: "json_valid(`c`)" };
    const found = read(json, { checks: [check] });
    expect(found).toEqual({ column: { name: "c", type: "json" }, skipped: [] });
    const other = read(json, { checks: [{ ...check, clause: "json_valid(`c`) and 1" }] });
    expect(other.column?.type).toBe("longtext");
    expect(other.skipped.map((s) => s.kind)).toEqual(["CHECK 制約", "照合順序"]);
    expect(read({ ...json, collation: "utf8mb4_uca1400_ai_ci" }, { checks: [check] }).column?.type).toBe(
      "longtext",
    );
  });
  test.each([
    ["12.3.4-MariaDB-ubu2404", undefined, undefined],
    ["11.4.14-MariaDB-log", undefined, undefined],
    ["10.11.20-MariaDB", undefined, /10\.11\.20 では、動作を確かめていません.*期間/],
    ["13.1.2-MariaDB", undefined, /確かめていません/],
    ["10.6.28-MariaDB", /対応しているのは 11\.4、11\.8、12\.3/, undefined],
    ["9.7.4", /MySQL を選んだモデル/, undefined],
  ])("版: %s", (version, refused, note) => {
    const judged = MARIADB_SOURCE.judgeVersion(version);
    if (refused) expect(say(judged.refused)).toMatch(refused);
    else expect(judged.refused).toBeUndefined();
    if (note) expect(judged.note && say(detailText(judged.note))).toMatch(note);
    else expect(judged.note).toBeUndefined();
  });
});
