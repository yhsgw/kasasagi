// 取り込めなかった定義の記録: 読み書き、改名、DDL の先頭の一覧。
import { describe, expect, test } from "vitest";
import type { Skipped } from "../../src/core/dialects/dialect.ts";
import { generateDdl } from "../../src/core/dialects/index.ts";
import { NOTE_CODES } from "../../src/core/dialects/notes.ts";
import { DATABASES, type Database, emptyModel, type Model } from "../../src/core/model.ts";
import {
  isUnread,
  itemsFrom,
  type NotImported,
  type NotImportedItem,
  notImportedPathOf,
  noticeLines,
  placeOf,
  readNotImported,
  renameOwners,
  serializeNotImported,
  summarize,
  withMarks,
  withNotice,
} from "../../src/core/not-imported.ts";
import { withoutComments } from "../sql-comments.ts";

const modelOf = (database: Database, ...names: string[]): Model => ({
  ...emptyModel("shop", database),
  tables: names.map((name) => ({ name, columns: [{ name: "id", type: "int" }] })),
});
const model = modelOf("postgresql", "orders", "customers");
const check: NotImportedItem = {
  id: "note:check:orders.orders_note",
  code: "check",
  name: "orders.orders_note",
  table: "orders",
  details: ["CHECK ((total < 100))"],
};
const index: NotImportedItem = {
  id: "note:index:orders_open",
  code: "index",
  name: "orders_open",
  table: "orders",
  details: [{ code: "partialIndex", definition: "CREATE INDEX orders_open ON orders (at) WHERE open" }],
  handled: true,
  memo: "migrations/0012.sql で作る",
};
const type: NotImportedItem = { id: "note:type:state", code: "type", name: "state", details: [] };
const record = (...notImported: NotImportedItem[]): NotImported => ({
  formatVersion: 1,
  database: "postgresql",
  notImported,
});
const bytes = (value: unknown) =>
  new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));

test("モデルの隣の、決まった名前にする", () => {
  expect(notImportedPathOf("/db/shop.kasasagi.json")).toBe("/db/shop.kasasagi-not-imported.json");
});

describe("ファイル", () => {
  test("id の順に、1 件を複数の行に書き、読み直すと同じになる", () => {
    const text = serializeNotImported(record(index, type, check));
    expect(text.split("\n").slice(0, 14)).toEqual([
      "{",
      '  "formatVersion": 1,',
      '  "database": "postgresql",',
      '  "notImported": [',
      "    {",
      '      "id": "note:check:orders.orders_note",',
      '      "code": "check",',
      '      "name": "orders.orders_note",',
      '      "table": "orders",',
      '      "details": [',
      '        "CHECK ((total < 100))"',
      "      ]",
      "    },",
      "    {",
    ]);
    expect(text.endsWith("}\n")).toBe(true);
    expect(readNotImported(bytes(text))).toEqual(record(check, index, type));
  });

  test("意味のない印とメモは書かない", () => {
    const raw = { ...check, handled: false, memo: "" };
    expect(readNotImported(bytes(record(raw as never)))).toEqual(record(check));
  });

  test.each<[string, unknown]>([
    ["知らない種類", record({ ...check, code: "future" } as never)],
    ["知らない説明", record({ ...check, details: [{ code: "future" }] } as never)],
    ["知らない DB", { ...record(check), database: "future" }],
    ["新しい形式", { formatVersion: 2, anything: [] }],
  ])("%s があれば、新しい版のものとして、全体を読まない", (_, raw) => {
    expect(readNotImported(bytes(raw))).toEqual({ problem: "newer" });
  });

  test.each<[string, unknown, object]>([
    ["途中で切れている", '{\n  "formatVersion": 1,', { position: { line: 2, column: 22 } }],
    [
      "同じ項目が 2 回ある",
      '{"formatVersion": 1,\n "database": "mysql", "database": "mysql", "notImported": []}',
      { position: { line: 2, column: 23 } },
    ],
    ["形が違う", [], {}],
    ["知らない項目", { ...record(), extra: 1 }, {}],
    ["版がない", { database: "mysql", notImported: [] }, { at: "formatVersion" }],
    ["一覧ではない", { ...record(), notImported: {} }, { at: "notImported" }],
    ["項目の打ち間違い", record(check, { ...type, handeld: true } as never), { at: "notImported[1]" }],
    ["同じ id が 2 つ", record(check, check), { at: "notImported[1]" }],
    ["値の型が違う", record({ ...check, handled: "yes" } as never), { at: "notImported[0]" }],
    [
      "説明の値がない",
      record({ ...check, details: [{ code: "badType" }] } as never),
      { at: "notImported[0]" },
    ],
  ])("%s ときは、場所だけを返す", (_, raw, more) => {
    expect(readNotImported(bytes(raw))).toEqual({ problem: "broken", ...more });
  });

  test("UTF-8 ではない文字があれば、場所を返す", () => {
    const content = new Uint8Array([...bytes('{\n"a": "'), 0xff, ...bytes('"}')]);
    expect(readNotImported(content)).toEqual({ problem: "broken", position: { line: 2, column: 7 } });
  });

  test("BOM が付いていても読む", () => {
    expect(readNotImported(bytes(`\ufeff${serializeNotImported(record(check))}`))).toEqual(record(check));
  });

  test("どの種類も、書いて読み直せる", () => {
    const all = record(
      ...NOTE_CODES.map((code): NotImportedItem => ({ id: `note:${code}:x`, code, name: "x", details: [] })),
    );
    expect(isUnread(readNotImported(bytes(serializeNotImported(all))))).toBe(false);
  });
});

describe("取り込みの知らせから作る", () => {
  const made = (...skipped: Skipped[]) => itemsFrom(model, skipped);

  test("同じものの説明をまとめ、持ち主を付ける", () => {
    expect(
      made(
        { code: "tableOption", name: "orders", table: "orders", detail: "UNLOGGED" },
        { code: "tableOption", name: "orders", table: "orders", detail: { code: "rowSecurity" } },
        { code: "trigger", name: "orders.touch", table: "orders", detail: "" },
        { code: "type", name: "state", detail: "" },
      ),
    ).toEqual([
      {
        id: "note:tableOption:orders",
        code: "tableOption",
        name: "orders",
        table: "orders",
        details: ["UNLOGGED", { code: "rowSecurity" }],
      },
      {
        id: "note:trigger:orders.touch",
        code: "trigger",
        name: "orders.touch",
        table: "orders",
        details: [],
      },
      type,
    ]);
  });

  test("持ち主ごと取り込めなかったものには、持ち主を付けない", () => {
    const [table, trigger] = made(
      { code: "table", name: "x y", detail: { code: "badName" } },
      { code: "trigger", name: "x y.touch", table: "x y", detail: "" },
    );
    expect(table).not.toHaveProperty("table");
    expect(trigger).not.toHaveProperty("table");
  });

  test("定義ではない知らせと、ビューの作成者は残さない", () => {
    expect(
      made(
        { code: "databaseVersion", name: "9.8.0", detail: "" },
        { code: "wal", name: "", detail: { code: "unappliedChanges" } },
        { code: "definer", name: "someone@example.test", detail: { code: "definerDropped", views: 1 } },
      ),
    ).toEqual([]);
  });

  test("秘密や接続先が入りうる説明は、残さない", () => {
    const kept = made(
      { code: "constraintTrigger", name: "orders.t", table: "orders", detail: "… f('DUMMY')" },
      { code: "statement", name: "x", detail: 'near "DUMMY": syntax error' },
      { code: "viewError", name: "orders", table: "orders", detail: "no such column: DUMMY" },
      {
        code: "viewDatabaseName",
        name: "orders",
        table: "orders",
        detail: { code: "databaseAlias", database: "DUMMY" },
      },
      {
        code: "viewDefinition",
        name: "orders",
        table: "orders",
        detail: { code: "columnsOnlyGrant", view: "`DUMMY`.`orders`" },
      },
    );
    expect(JSON.stringify(kept)).not.toContain("DUMMY");
    expect(kept.map((i) => i.details)).toEqual([[], [], [], [], [{ code: "columnsOnly" }]]);
  });
});

describe("印と改名", () => {
  test("中身が同じものにだけ、印とメモを残す", () => {
    const fresh = [check, { ...index, handled: undefined, memo: undefined }] as NotImportedItem[];
    expect(withMarks(fresh, [{ ...check, handled: true, details: ["CHECK (old)"] }, index])).toEqual([
      check,
      index,
    ]);
  });

  test("前の記録が 2 つあれば、先のものを使う。先のもので戻した印は、付けない", () => {
    expect(withMarks([check], [check], [{ ...check, handled: true }])).toEqual([check]);
    expect(withMarks([check], [], [{ ...check, handled: true }])).toEqual([{ ...check, handled: true }]);
  });

  test("名前を入れ替えても、それぞれ正しい持ち主になる", () => {
    const other = { ...type, id: "note:check:customers.c", table: "customers" };
    const renamed = renameOwners(
      [check, other],
      new Map([
        ["orders", "customers"],
        ["customers", "orders"],
      ]),
    );
    expect(renamed.map((i) => i.table)).toEqual(["customers", "orders"]);
    expect(renamed.map((i) => i.id)).toEqual([check.id, other.id]);
  });

  test("対応済みのものと、モデルにないテーブルのものを分ける", () => {
    const gone = { ...check, id: "note:check:old.c", name: "old.c", table: "old" };
    expect(summarize(record(check, index, type, gone), model)).toEqual({
      open: [check, type],
      handled: [index],
      elsewhere: [gone],
    });
  });

  test("改名していれば、今の持ち主と、取り込んだときの名前を出す", () => {
    expect(placeOf(check, "postgresql")).toEqual({ name: "orders.orders_note" });
    expect(placeOf({ ...check, table: "sales" }, "postgresql")).toEqual({
      name: "sales",
      imported: "orders.orders_note",
    });
    expect(placeOf(index, "postgresql")).toEqual({ name: "orders.orders_open" });
    const statistics: NotImportedItem = { ...index, code: "statistics", name: "orders_stats", details: [] };
    expect(placeOf(statistics, "postgresql")).toEqual({ name: "orders.orders_stats" });
    // SQLite では、トリガーに書いた名前の大文字と小文字が、テーブルと違うことがある
    const trigger: NotImportedItem = { ...check, code: "trigger", name: "Orders.touch", details: [] };
    expect(placeOf(trigger, "sqlite")).toEqual({ name: "Orders.touch" });
    expect(placeOf(trigger, "postgresql")).toEqual({ name: "orders", imported: "Orders.touch" });
    expect(placeOf({ ...index, name: "orders.i", table: "sales" }, "mysql")).toEqual({
      name: "sales",
      imported: "orders.i",
    });
  });
});

describe("DDL の先頭の一覧", () => {
  const notice = (found: Parameters<typeof noticeLines>[0], of = model) =>
    withNotice(generateDdl(of), noticeLines(found, of));

  test("記録がないか空なら、1 文字も変わらない", () => {
    expect(notice(undefined)).toBe(generateDdl(model));
    expect(notice(record())).toBe(generateDdl(model));
  });

  test("初めの 2 行のうしろに、1 件を 1 行で出す", () => {
    const text = notice(record(check, index, type));
    expect(text.split("\n\n")[0]).toBe(
      [
        "-- Model: shop",
        "-- For PostgreSQL. Generated by kasasagi",
        "--",
        "-- NOT INCLUDED: 2 definitions that kasasagi couldn't import. Add them yourself if the new database needs them.",
        "--   CHECK constraint orders.orders_note: CHECK ((total < 100))",
        "--   User-defined type state",
        "-- 1 more is marked as handled.",
      ].join("\n"),
    );
    expect(text.split("\n\n").slice(1)).toEqual(generateDdl(model).split("\n\n").slice(1));
  });

  test("DDL が使う型が一覧にあれば、先に作ることを伝える", () => {
    const [table] = model.tables;
    const using = { ...model, tables: [{ ...table, columns: [{ name: "s", type: "state[]" }] }] } as Model;
    expect(notice(record(type), using)).toContain("-- Create the types, sequences, and functions before");
    expect(notice(record({ ...type, name: "stat" }), using)).not.toContain("-- Create the types");
    const routine: NotImportedItem = { ...type, code: "routine", name: "next_no(integer)" };
    const calls = {
      ...model,
      tables: [{ ...table, columns: [{ name: "n", type: "int", default: "next_no(1)" }] }],
    };
    expect(notice(record(routine), calls as Model)).toContain("-- Create the types");
  });

  test("すべて対応済みなら、件数だけにする", () => {
    expect(noticeLines(record(index), model)).toEqual([
      "1 definition that kasasagi couldn't import is marked as handled.",
    ]);
  });

  test("モデルにないテーブルのものは、名前を 1 行で出す", () => {
    const gone = { ...check, table: "old\norders" };
    expect(noticeLines(record(check, { ...gone, id: "x" }), model).at(-1)).toBe(
      "1 more definition that kasasagi couldn't import belongs to tables that aren't in this model: old\\norders",
    );
    expect(noticeLines(record(gone), model)).toHaveLength(1);
  });

  test("変換したモデルでは、元の DB のものだと伝える", () => {
    expect(notice(record(check), modelOf("mysql", "orders"))).toContain(
      "-- It comes from the original PostgreSQL database, and may not work as written.",
    );
  });

  test("記録を読めなければ、抜けがありうることを書く", () => {
    for (const problem of ["newer", "broken"] as const)
      expect(notice({ problem })).toContain("\n-- NOT CHECKED: kasasagi couldn't read");
  });

  // 1 件でも改行などが残ると、2 行めから先が SQL として実行される
  const BREAKS = ["\n", "\r", "\r\n", "\v", "\f", "\u0085", "\u2028", "\u2029", "\0", "\u001b[2K", "\u202e"];
  const COMMAND = "DROP TABLE orders;";
  test.each(DATABASES)("%s: どの値からも、コメントの外に出ない", (database) => {
    const of = modelOf(database, "orders");
    for (const br of [...BREAKS, "*/", "/*", "--", "'", '"', "`", "$$", ";", "\\", "::error::"]) {
      const odd = `x${br}${COMMAND}`;
      const items = (["check", "type", "routine", "index", "tableOption"] as const).flatMap((code) => [
        {
          id: `${code}1${odd}`,
          code,
          name: odd,
          table: "orders",
          details: [odd, { code: "partialIndex", definition: odd }],
        },
        { id: `${code}2${odd}`, code, name: odd, details: [{ code: "domainExpanded", lost: [odd] }] },
        { id: `${code}3${odd}`, code, name: odd, table: odd, details: [] },
      ]) as NotImportedItem[];
      const plain = generateDdl(of);
      const text = withNotice(plain, noticeLines({ ...record(...items), database }, of));
      expect(text).not.toBe(plain);
      expect(withoutComments(text)).toBe(withoutComments(plain));
      // 足した所は、どの行もコメントで、見えない文字がない
      const added = text.slice(0, text.length - plain.length + plain.indexOf("\n\n"));
      for (const line of added.split("\n")) expect(line).toMatch(/^--(?: [^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*)?$/u);
    }
  });
});

test("調べていないものは、取り込めなかったものの件数に入れず、あるとは書かない", () => {
  const unchecked = (name: string): NotImportedItem => ({
    ...{ id: `note:notChecked:${name}`, code: "notChecked", name, details: [{ code: "noPrivilege" }] },
  });
  const only = noticeLines(record(unchecked("trigger"), unchecked("event")), model);
  expect(only).toEqual([
    "NOT CHECKED: kasasagi couldn't check whether the original database has the following. If it does, they aren't in this DDL.",
    "  Trigger: The database user doesn't have the privileges to see these, so there may or may not be some",
    "  Event: The database user doesn't have the privileges to see these, so there may or may not be some",
  ]);
  const mixed = noticeLines(record(check, unchecked("trigger")), model);
  expect(mixed[0]).toContain("NOT INCLUDED: 1 definition that");
  expect(mixed[2]).toContain("NOT CHECKED:");

  // 改名したあと、モデルにないとき、対応済みのときも、取り込めなかったとは書かない
  const overlaps = { ...unchecked("orders.WITHOUT OVERLAPS"), table: "orders" };
  const lines = (...items: NotImportedItem[]) => noticeLines(record(...items), model).join("\n");
  expect(lines({ ...overlaps, table: "customers" })).toContain(
    "  customers (imported as orders.WITHOUT OVERLAPS): The database user",
  );
  const [gone, handled] = [
    { ...overlaps, table: "gone" },
    { ...overlaps, handled: true as const },
  ];
  expect(lines(gone)).toBe(
    "1 definition that kasasagi couldn't check belongs to tables that aren't in this model: gone",
  );
  expect(lines(handled)).toBe("1 definition that kasasagi couldn't check is marked as handled.");
  expect(lines(handled, { ...check, handled: true })).toBe(
    "2 definitions that kasasagi couldn't import or check are marked as handled.",
  );
});
