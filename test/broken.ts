// 設計の誤りを集めたモデル。検査の結果を固定するテストで使う。
import { emptyModel, type Model, type Table } from "../src/core/model.ts";

const LONG = "長い名前".repeat(6);

const types = [
  "text(3)",
  "varchar(0)",
  "numeric(0)",
  "numeric(1,2,3)",
  "integer(4)",
  "varchar(300",
  "timestamp(9)",
  "interval(9)",
  "interval year to month",
  "citext",
  "public.mood",
  '"My Type"',
  "integer[][]",
];

/** 1 つのモデルに、検査が見つける誤りと注意を、ひととおり入れる */
export function brokenModel(): Model {
  const parent: Table = {
    name: "parent",
    columns: [
      { name: "id", type: "bigint", notNull: true },
      { name: "code", type: "varchar(10)" },
      { name: "at", type: "timestamptz" },
    ],
    primaryKey: { columns: ["id"] },
    uniques: [{ name: "parent_code_key", columns: ["code"] }],
  };
  const child: Table = {
    name: "child",
    columns: [
      { name: "a", type: "integer", notNull: true },
      { name: "b", type: "uuid" },
      { name: "c", type: "text" },
      { name: "d", type: "date", notNull: true },
    ],
    primaryKey: { name: "parent_pkey", columns: ["a"] },
    uniques: [{ name: "child_u", columns: ["b"] }],
    indexes: [
      { name: "parent", columns: [{ name: "b" }] },
      { name: LONG, unique: true, columns: [{ name: "c", order: "desc" }] },
    ],
  };
  const link = (name: string, from: string, to: string, more: Partial<Model["relations"][number]> = {}) => ({
    name,
    parent: { table: "parent", columns: [from] },
    child: { table: "child", columns: [to] },
    childCardinality: "0..n" as const,
    ...more,
  });
  return {
    ...emptyModel("broken"),
    schema: "pg_broken",
    tables: [
      parent,
      child,
      { name: "empty", columns: [] },
      { name: LONG, columns: [{ name: LONG, type: "text" }] },
      { name: "types", columns: types.map((type, i) => ({ name: `t${i}`, type })) },
      {
        name: "numbering",
        columns: [
          { name: "a", type: "text", identity: "always" },
          { name: "b", type: "integer", identity: "byDefault", default: "1" },
          { name: "c", type: "serial", default: "1" },
        ],
      },
    ],
    relations: [
      link("narrow", "id", "a", { onDelete: "setNull", onUpdate: "setDefault" }),
      link("impossible", "id", "b"),
      link("not_unique", "at", "d"),
      link("child_u", "code", "c"),
      link(LONG, "code", "c"),
    ],
  };
}
