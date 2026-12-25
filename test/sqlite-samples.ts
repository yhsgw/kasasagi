// SQLite のモデルの見本。PostgreSQL の見本から作れるものは、型だけを置き換えて使う。
import { type Column, emptyModel, type Model, type Table } from "../src/core/model.ts";

const TYPES: [RegExp, string][] = [
  [/^(bigint|smallint|serial|bigserial)$/, "integer"],
  [/^(uuid|jsonb?|text\[\])$/, "text"],
  [/^timestamptz.*$/, "datetime"],
  [/^double precision$/, "real"],
];
const typeOf = (type: string) => TYPES.reduce((t, [from, to]) => t.replace(from, to), type);

/** 型の名前と、自動採番、現在時刻の書き方を SQLite のものにする */
export function forSqlite(model: Model): Model {
  const column = (t: Table, c: Column): Column => ({
    ...c,
    type: c.type && typeOf(c.type),
    identity: c.identity && t.primaryKey?.columns.join() === c.name ? "byDefault" : undefined,
    default: c.default?.replace(/^now\(\)$/, "CURRENT_TIMESTAMP"),
  });
  const { schema: _, ...rest } = model;
  return {
    ...rest,
    formatVersion: 2,
    database: "sqlite",
    domains: model.domains.map((d) => ({ ...d, type: typeOf(d.type) })),
    tables: model.tables.map((t) => ({ ...t, columns: t.columns.map((c) => column(t, c)) })),
  };
}

/** 予約語、記号、日本語、複合キー、自己参照、コメント、いろいろなデフォルトを含む */
export function trickySqlite(): Model {
  return {
    ...emptyModel("tricky", "sqlite"),
    tables: [
      {
        name: "order",
        logicalName: "注文 '引用符' (括弧, カンマ) と \"記号\"",
        comment: "1 行目 */ の途中\n2 行目 'x'; -- コメントではない\n\n空行のあと",
        columns: [
          { name: "select", logicalName: "番号", type: "integer", notNull: true, identity: "byDefault" },
          { name: "Mixed Case", type: "varchar(20)", notNull: true, comment: "論理名なし\n(2 行目" },
          { name: 'quote"d', type: "decimal(12,2)", default: "0" },
          { name: "金額", type: "numeric", notNull: true },
          { name: "at", type: "datetime", notNull: true, default: "CURRENT_TIMESTAMP" },
          { name: "price$", type: "double precision", logicalName: "価格" },
          { name: "manager", type: "integer" },
        ],
        primaryKey: { name: "order pk", columns: ["select"] },
        uniques: [{ name: "order_uk", columns: ["Mixed Case", "金額"] }],
        indexes: [
          { name: "Order Idx", columns: [{ name: "at", order: "desc" }, { name: 'quote"d' }] },
          { name: "order_unique_idx", unique: true, columns: [{ name: "manager" }] },
        ],
      },
      {
        name: "明細",
        logicalName: "注文明細",
        columns: [
          { name: "order", type: "integer", notNull: true },
          { name: "no", type: "integer", notNull: true },
          { name: "code", type: "text", default: "'it''s (x'" },
          { name: "flag", type: "boolean", notNull: true, default: "true" },
          { name: "empty", type: "text", notNull: true, default: "''" },
          { name: "minus", type: "real", default: "-1.5" },
          { name: "raw", type: "blob", default: "x'00ff'" },
        ],
        primaryKey: { columns: ["order", "no"] },
      },
      {
        name: "shipments",
        columns: [
          { name: "id", type: "integer", notNull: true },
          { name: "o", type: "integer" },
          { name: "n", type: "integer" },
          { name: "u", type: "text", default: "lower(hex(randomblob(16)))" },
          { name: "day", type: "date", default: "date('now', '+1 day')" },
          { name: "sum", type: "integer", default: "(1) + (2)" },
          { name: "previous", type: "integer" },
        ],
        primaryKey: { name: "check", columns: ["id"] },
      },
      { name: "no_key", columns: [{ name: "x", type: "text" }] },
    ],
    relations: [
      {
        name: "self",
        parent: { table: "order", columns: ["select"] },
        child: { table: "order", columns: ["manager"] },
        childCardinality: "0..1",
        onDelete: "setNull",
      },
      {
        name: "meisai fk",
        parent: { table: "order", columns: ["select"] },
        child: { table: "明細", columns: ["order"] },
        childCardinality: "0..n",
        onDelete: "cascade",
        onUpdate: "cascade",
      },
      {
        name: "composite",
        parent: { table: "明細", columns: ["order", "no"] },
        child: { table: "shipments", columns: ["o", "n"] },
        childCardinality: "0..n",
        onDelete: "restrict",
        onUpdate: "setDefault",
      },
      {
        name: "previous",
        parent: { table: "shipments", columns: ["id"] },
        child: { table: "shipments", columns: ["previous"] },
        childCardinality: "0..n",
      },
    ],
  };
}

const column = (type: string, more: Partial<Column> = {}): Column => ({ name: "c", type, ...more });
const table = (...columns: Column[]): Table => ({ name: "t", columns });
const many = (count: number) => Array.from({ length: count }, (_, i) => ({ name: `c${i}`, type: "text" }));

/** 検査がエラーにする設計。SQLite も断ることを、本物で確かめる */
export const REJECTED: [string, Partial<Model>][] = [
  ["カラムがない", { tables: [table()] }],
  ["多すぎるカラム", { tables: [table(...many(2001))] }],
  [
    "整数でない自動採番",
    { tables: [{ ...table(column("bigint", { identity: "byDefault" })), primaryKey: { columns: ["c"] } }] },
  ],
  ["主キーでない自動採番", { tables: [table(column("integer", { identity: "byDefault" }))] }],
  [
    "複合主キーの自動採番",
    {
      tables: [
        {
          ...table(column("integer", { identity: "byDefault" }), { name: "d", type: "integer" }),
          primaryKey: { columns: ["c", "d"] },
        },
      ],
    },
  ],
  ["閉じない括弧", { tables: [table(column("varchar(10"))] }],
  ["括弧の後ろの語", { tables: [table(column("varchar(10) x"))] }],
  ["数値でない括弧", { tables: [table(column("varchar(,)"))] }],
  ["型に混ざった制約", { tables: [table(column("int primary"))] }],
  ["大文字と小文字だけが違うカラム", { tables: [table(column("int"), { ...column("int"), name: "C" })] }],
  [
    "大文字と小文字だけが違うテーブル",
    { tables: [table(column("int")), { ...table(column("int")), name: "T" }] },
  ],
  ["予約された名前", { tables: [{ ...table(column("int")), name: "sqlite_x" }] }],
  [
    "テーブルと同じ名前のインデックス",
    { tables: [{ ...table(column("int")), indexes: [{ name: "T", columns: [{ name: "c" }] }] }] },
  ],
  [
    "ほかのテーブルと重複したインデックス",
    {
      tables: ["a", "b"].map((name) => ({
        ...table(column("int")),
        name,
        indexes: [{ name: "same", columns: [{ name: "c" }] }],
      })),
    },
  ],
];

/** 検査が通す設計。SQLite も受け付けることを、本物で確かめる */
export const ACCEPTED: [string, Partial<Model>][] = [
  ["D1 の上限を超えるカラム", { tables: [table(...many(101))] }],
  [
    "長い日本語の名前",
    { tables: [{ ...table({ ...column("int"), name: "い".repeat(200) }), name: "あ".repeat(200) }] },
  ],
  [
    "記号の入った名前",
    { tables: [{ ...table({ ...column("int"), name: 'a"b;--' }), name: "a.b/c 'x' [y]" }] },
  ],
  [
    "ほかの DB の型",
    { tables: [table(column("uuid"), { ...column("timestamp with time zone"), name: "d" })] },
  ],
  [
    "同じ名前のユニーク制約",
    {
      tables: ["a", "b"].map((name) => ({
        ...table(column("int")),
        name,
        uniques: [{ name: "same", columns: ["c"] }],
      })),
    },
  ],
  ...[
    "0x1F",
    "+.5e3",
    "null",
    "'a' || 'b'",
    "('a)')",
    "('(')",
    "current_date",
    "strftime('%s','now')",
    "-(1)",
  ].map((value): [string, Partial<Model>] => [
    `デフォルト ${value}`,
    { tables: [table(column("text", { default: value }))] },
  ]),
];
