// DDL と取り込みの、難しい組み合わせを集めたモデル。
import { emptyModel, type Model } from "../src/core/model.ts";

/** 予約語、記号、日本語、複合キー、自己参照、循環、型の別名などを含む。値は PostgreSQL が返す形で書く */
export function trickyModel(schema = "public"): Model {
  return {
    ...emptyModel("tricky"),
    schema,
    tables: [
      {
        name: "order",
        logicalName: "注文 '引用符' \\ と \"記号\"",
        comment: "1 行目\n2 行目 'x'; -- コメントではない\n\n空行のあと",
        columns: [
          { name: "select", logicalName: "番号", type: "bigint", notNull: true, identity: "always" },
          { name: "Mixed Case", type: "varchar(20)", notNull: true, comment: "論理名なし" },
          { name: 'quote"d', type: "numeric(12,2)", default: "0" },
          { name: "金額", type: "numeric(12,0)", notNull: true },
          { name: "tags", type: "text[]" },
          { name: "at", type: "timestamptz(3)", notNull: true, default: "now()" },
          { name: "price$", type: "double precision" },
          { name: "manager", type: "bigint" },
        ],
        primaryKey: { columns: ["select"] },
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
          { name: "order", type: "bigint", notNull: true },
          { name: "no", type: "integer", notNull: true },
          { name: "code", type: "char(3)", default: "'abc'::bpchar" },
          { name: "flag", type: "boolean", notNull: true, default: "true" },
        ],
        primaryKey: { name: "meisai_pk", columns: ["order", "no"] },
      },
      {
        name: "shipments",
        columns: [
          { name: "id", type: "serial", notNull: true },
          { name: "o", type: "bigint" },
          { name: "n", type: "integer" },
          { name: "u", type: "uuid", default: "gen_random_uuid()" },
          { name: "previous", type: "integer", identity: undefined },
          { name: "seq", type: "smallint", notNull: true, identity: "byDefault" },
        ],
        primaryKey: { columns: ["id"] },
      },
      { name: "no_key", columns: [{ name: "x", type: "jsonb", default: "'{}'::jsonb" }] },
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
        name: "meisai_fk",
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

/** 互いに参照し合う 2 つのテーブル */
export function cyclicModel(): Model {
  const side = (name: string, other: string) => ({
    name,
    columns: [
      { name: "id", type: "uuid", notNull: true },
      { name: `${other}_id`, type: "uuid" },
    ],
    primaryKey: { columns: ["id"] },
  });
  const link = (parent: string, child: string) => ({
    name: `${child}_${parent}_fk`,
    parent: { table: parent, columns: ["id"] },
    child: { table: child, columns: [`${parent}_id`] },
    childCardinality: "0..n" as const,
  });
  return {
    ...emptyModel("cyclic"),
    tables: [side("a", "b"), side("b", "a")],
    relations: [link("a", "b"), link("b", "a")],
  };
}

/** JavaScript のオブジェクトが、はじめから持っている項目と同じ名前を使う */
export function builtinNamesModel(): Model {
  return {
    ...emptyModel("builtin"),
    tables: ["constructor", "toString"].map((name) => ({
      name,
      columns: [
        { name: "valueOf", type: "integer", notNull: true },
        { name: "constructor", type: "integer" },
      ],
      primaryKey: { columns: ["valueOf"] },
    })),
    relations: [
      {
        name: "hasOwnProperty",
        parent: { table: "constructor", columns: ["valueOf"] },
        child: { table: "toString", columns: ["constructor"] },
        childCardinality: "0..n",
      },
    ],
  };
}
