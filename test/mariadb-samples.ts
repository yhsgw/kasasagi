// MariaDB のモデルの見本。MySQL の見本をもとに、違うところだけを差し替える。
import type { Column, Model } from "../src/core/model.ts";
import {
  forMysql,
  ACCEPTED as MYSQL_ACCEPTED,
  REJECTED as MYSQL_REJECTED,
  reference,
  trickyMysql,
} from "./mysql-samples.ts";

/** 指定のない外部キーと区別できない RESTRICT を除く */
const toMariadb = (model: Model): Model => ({
  ...model,
  database: "mariadb",
  relations: model.relations.map((r) => ({
    ...r,
    onDelete: r.onDelete === "restrict" ? undefined : r.onDelete,
    onUpdate: r.onUpdate === "restrict" ? undefined : r.onUpdate,
  })),
});

export const forMariadb = (model: Model): Model => toMariadb(forMysql(model));

/** MySQL の難しい組み合わせに、MariaDB だけの型と、長いユニーク制約を足す */
export function trickyMariadb(schema?: string): Model {
  const model = toMariadb(trickyMysql(schema));
  return {
    ...model,
    tables: [
      ...model.tables,
      {
        name: "returning",
        columns: [
          { name: "id", type: "uuid", notNull: true, default: "uuid()" },
          { name: "offset", type: "inet6", default: "'::1'" },
          { name: "v4", type: "inet4" },
          { name: "place", type: "geometrycollection" },
          { name: "long", type: "text", default: "'it''s \\\\ x'" },
          { name: "`json`", type: "json", notNull: true, default: "'[]'" },
          { name: "日本 語", type: "json" },
          { name: "exact", type: "decimal(50,38)", default: "0.5" },
          { name: "later", type: "datetime", default: "(current_timestamp() + interval 1 day)" },
          { name: "literal", type: "varchar(10)", default: "'NULL'" },
        ],
        primaryKey: { columns: ["id"] },
        uniques: [{ name: "long_uk", columns: ["long", "v4"] }],
      },
    ],
  };
}

const column = (type: string, more: Partial<Column> = {}): Column => ({ name: "c", type, ...more });
const table = (...columns: Column[]) => ({ name: "t", columns });
const many = (count: number) => Array.from({ length: count }, (_, i) => ({ name: `c${i}`, type: "int" }));
const indexed = (...columns: Column[]): Partial<Model> => ({
  tables: [
    { ...table(...columns), indexes: [{ name: "i", columns: columns.map(({ name }) => ({ name })) }] },
  ],
});

/** 検査がエラーにする設計。MariaDB も断ることを、本物で確かめる */
const isSelfReference = (title: string) => title.startsWith("自分自身を参照するカラム");

export const REJECTED: [string, Partial<Model>][] = [
  ...MYSQL_REJECTED.filter(
    ([title]) => !["大きすぎるキー", "ON UPDATE の桁数の違い"].includes(title) && !isSelfReference(title),
  ),
  [
    "大きすぎる主キー",
    {
      tables: [{ ...table(column("varchar(769)", { notNull: true })), primaryKey: { columns: ["c"] } }],
    },
  ],
  ["2 つのカラムで大きすぎるインデックス", indexed(column("varchar(769)"), { name: "d", type: "int" })],
  ["text を含む 2 つのカラムのインデックス", indexed({ name: "d", type: "int" }, column("text"))],
  ["長さのない vector", { tables: [table(column("vector"))] }],
  ["この DB にない名前の型", { tables: [table(column("geomcollection"))] }],
  ["小数の多すぎる decimal", { tables: [table(column("decimal(65,39)"))] }],
  ["カラムの多すぎるインデックス", indexed(...many(33))],
  ["長いユニーク制約への参照", longParent("varchar(769)", "varchar(10)")],
  ["長いカラムからの参照", reference("varchar(10)", "varchar(769)")],
  ["text どうしの参照", longParent("text", "text")],
  ["uuid と文字列の参照", reference("uuid", "char(36)")],
];

/** 検査が通す設計。MariaDB も受け付けることを、本物で確かめる */
export const ACCEPTED: [string, Partial<Model>][] = [
  // MariaDB は、値の決まる式を、テーブルを作るときに確かめる
  ...MYSQL_ACCEPTED.filter(([title]) => title !== "datetime のデフォルト (1) + (2)"),
  ["int のデフォルト (1) + (2)", { tables: [table(column("int", { default: "(1) + (2)" }))] }],
  // 自分自身を参照するカラムは、MySQL だけが断る
  ...MYSQL_REJECTED.filter(([title]) => title === "ON UPDATE の桁数の違い" || isSelfReference(title)),
  ["長いユニーク制約", { tables: [{ ...table(column("text")), uniques: [{ name: "u", columns: ["c"] }] }] }],
  ["長いカラムのインデックス", indexed(column("varchar(769)"))],
  ["text のインデックス", indexed(column("text"))],
  ["カラムの多いインデックス", indexed(...many(32))],
  ["uuid と binary の参照", reference("uuid", "binary(16)")],
  ["小数の多い decimal", { tables: [table(column("decimal(65,38)"))] }],
];

/** 主キーではなく、ユニーク制約を参照する */
function longParent(parent: string, child: string): Partial<Model> {
  const model = reference(parent, child);
  return {
    ...model,
    tables: model.tables?.map((t) =>
      t.primaryKey ? { ...t, primaryKey: undefined, uniques: [{ name: "u", columns: ["c"] }] } : t,
    ),
  };
}
