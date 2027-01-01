// serial のカラムに DB が自動で付けるユニーク制約を、変換した先に書き足す設計。
import { type Column, emptyModel, type Model, type Relation, type Table } from "../src/core/model.ts";

const ID: Column = { name: "id", type: "bigint", notNull: true };
const PRIMARY = { primaryKey: { columns: ["id"] } };

/** 主キーではない serial のカラム no を持つテーブル */
export const numbered = (name: string, more: Partial<Table> = {}, column = "no"): Table => ({
  name,
  columns: [ID, { name: column, type: "serial" }],
  ...PRIMARY,
  ...more,
});
/** parent の serial のカラムを参照するテーブル */
export const referring = (name: string): Table => ({
  name,
  columns: [ID, { name: "parent_no", type: "bigint unsigned", notNull: true }],
  ...PRIMARY,
});
export const toSerial = (child: string, parent: string, column = "no", name = "fk"): Relation => ({
  name,
  parent: { table: parent, columns: [column] },
  child: { table: child, columns: ["parent_no"] },
  childCardinality: "0..n",
});
export const mysqlModel = (
  tables: Table[],
  relations: Relation[] = [],
  database: "mysql" | "mariadb" = "mysql",
): Model => ({ ...emptyModel("x", database), tables, relations });

/** 参照先の serial のカラムと、変換した先でそこに付く、1 つだけのユニーク制約の名前 */
type Added = [title: string, model: Model, parent: string, column: string, name: string];

/** 変換した先に、ユニーク制約を書き足す設計 */
export const ADDED: Added[] = [
  ["書いていない", mysqlModel([numbered("p"), referring("c")], [toSerial("c", "p")]), "p", "no", "p_no_key"],
  [
    "型ドメイン",
    {
      ...mysqlModel(
        [numbered("p", { columns: [ID, { name: "no", domain: "番号" }] }), referring("c")],
        [toSerial("c", "p")],
      ),
      domains: [{ name: "番号", type: "SERIAL" }],
    },
    "p",
    "no",
    "p_no_key",
  ],
  [
    "主キーがない",
    mysqlModel([numbered("p", { primaryKey: undefined }), referring("c")], [toSerial("c", "p")]),
    "p",
    "no",
    "p_no_key",
  ],
  [
    "ほかのカラムとの組のキーと、ただのインデックスがある",
    mysqlModel(
      [
        numbered("p", {
          primaryKey: { columns: ["no", "id"] },
          uniques: [{ name: "pair", columns: ["id", "no"] }],
          indexes: [{ name: "plain", columns: [{ name: "no" }] }],
        }),
        referring("c"),
      ],
      [toSerial("c", "p")],
    ),
    "p",
    "no",
    "p_no_key",
  ],
  [
    "名前が、ほかのテーブル、ビュー、インデックスと重なる",
    {
      ...mysqlModel(
        [
          numbered("p"),
          referring("c"),
          referring("p_no_key"),
          { ...referring("other"), indexes: [{ name: "P_no_key_2", columns: [{ name: "id" }] }] },
          { ...referring("other2"), indexes: [{ name: "p_no_key_2", columns: [{ name: "id" }] }] },
        ],
        [toSerial("c", "p")],
      ),
      views: [{ name: "p_no_key_3", sql: ["SELECT 1 AS n"], columns: [{ name: "n" }] }],
    },
    "p",
    "no",
    "p_no_key_4",
  ],
  [
    "名前が、同じテーブルの外部キーと重なる",
    mysqlModel(
      [
        numbered("p", {
          columns: [ID, { name: "no", type: "serial" }, { name: "parent_no", type: "bigint unsigned" }],
        }),
      ],
      [toSerial("p", "p", "no", "p_no_key")],
    ),
    "p",
    "no",
    "p_no_key_2",
  ],
];

/**
 * 長い名前。PostgreSQL は、63 バイトより長い名前を黙って切る。切ったあとの名前が、
 * テーブルの名前とも、ほかのテーブルに書き足した名前とも重ならないようにする。
 */
const LONG = "b".repeat(60);
export const LONG_NAMES: [title: string, model: Model, added: [table: string, name: string][]][] = [
  [
    "テーブルの名前が、上限と同じ",
    mysqlModel([numbered("a".repeat(63)), referring("c")], [toSerial("c", "a".repeat(63))]),
    [["a".repeat(63), `${"a".repeat(59)}_key`]],
  ],
  [
    "切ると同じになる名前が 2 つ",
    mysqlModel(
      [
        numbered(`${LONG}2`, { primaryKey: undefined }),
        numbered(`${LONG}1`, { primaryKey: undefined }),
        referring("c"),
      ],
      [toSerial("c", `${LONG}2`)],
    ),
    [
      [`${LONG}1`, `${"b".repeat(59)}_key`],
      [`${LONG}2`, `${"b".repeat(57)}_key_2`],
    ],
  ],
  [
    "上限より長いインデックスの名前が、切ると同じになる",
    mysqlModel(
      [
        numbered(LONG),
        { ...referring("c"), indexes: [{ name: `${"b".repeat(59)}_key_long`, columns: [{ name: "id" }] }] },
      ],
      [toSerial("c", LONG)],
    ),
    [[LONG, `${"b".repeat(57)}_key_2`]],
  ],
  [
    "1 文字が 3 バイトの名前",
    mysqlModel([numbered("注".repeat(20)), referring("c")], [toSerial("c", "注".repeat(20))]),
    [["注".repeat(20), `${"注".repeat(19)}_key`]],
  ],
];

/** すでにそのカラムだけのキーがあり、書き足さない設計 */
export const KEPT: [string, Model][] = (
  [
    ["主キー", { primaryKey: { columns: ["no"] } }],
    ["ユニーク制約", { uniques: [{ name: "u", columns: ["no"] }] }],
    ["ユニークなインデックス", { indexes: [{ name: "i", unique: true, columns: [{ name: "no" }] }] }],
    [
      "降順のユニークなインデックス",
      { indexes: [{ name: "i", unique: true, columns: [{ name: "no", order: "desc" }] }] },
    ],
  ] as [string, Partial<Table>][]
).map(([title, more]) => [title, mysqlModel([numbered("p", more), referring("c")], [toSerial("c", "p")])]);
