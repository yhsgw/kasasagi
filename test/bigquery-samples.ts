// BigQuery のモデルの見本。本物では流せないので、公式の文書の決まりをもとにしている。
import { type Column, emptyModel, type Model, type Table } from "../src/core/model.ts";

const TYPES: [RegExp, string][] = [
  [/^(bigint|integer|smallint|serial|bigserial)$/, "INT64"],
  [/^(text|uuid|(varchar|char)\(\d+\))$/, "STRING"],
  [/^timestamptz.*$/, "TIMESTAMP"],
  [/^double precision$/, "FLOAT64"],
  [/^boolean$/, "BOOL"],
  [/^jsonb?$/, "JSON"],
  [/^text\[\]$/, "ARRAY<STRING>"],
  [/^(numeric|decimal|date)(.*)$/, "$1$2"],
];
const typeOf = (type: string) => TYPES.reduce((t, [from, to]) => t.replace(from, to), type).toUpperCase();

/** 型の名前と、現在時刻の書き方を BigQuery のものにする */
export function forBigQuery(model: Model): Model {
  const { schema: _, ...rest } = model;
  return {
    ...rest,
    formatVersion: 2,
    database: "bigquery",
    domains: model.domains.map((d) => ({ ...d, type: typeOf(d.type) })),
    tables: model.tables.map(({ uniques: _u, indexes: _i, ...t }) => ({
      ...t,
      columns: t.columns.map((c) => ({
        ...c,
        type: c.type && typeOf(c.type),
        default: c.default?.replace(/^now\(\)$/, "CURRENT_TIMESTAMP()"),
      })),
    })),
    relations: model.relations.map(({ onDelete: _d, onUpdate: _p, ...r }) => r),
  };
}

/** 入れ子、予約語、日本語、パーティション、クラスタリング、コメントを含む */
export function trickyBigQuery(): Model {
  return {
    ...emptyModel("tricky", "bigquery"),
    schema: "sales_mart",
    tables: [
      {
        name: "order",
        logicalName: "注文 \"引用符\" と 'q'",
        comment: "1 行目 \\n は改行ではない\n2 行目 */ -- 続き\t終わり",
        columns: [
          { name: "select", logicalName: "番号", type: "INT64", notNull: true, identity: "always" },
          { name: "region", type: "STRING(10)", notNull: true, comment: "論理名なし\n2 行目" },
          { name: "金額", type: "NUMERIC(12, 2)", default: "0" },
          { name: "ordered_at", type: "TIMESTAMP", notNull: true, default: "CURRENT_TIMESTAMP()" },
          { name: "tags", type: "ARRAY<STRING>", default: "['a', 'b']" },
          {
            name: "lines",
            logicalName: "明細",
            type: "ARRAY<STRUCT<sku STRING NOT NULL, qty INT64, `単 価` NUMERIC, opts STRUCT<gift BOOL>>>",
          },
        ],
        primaryKey: { columns: ["select", "region"] },
        partitionBy: "TIMESTAMP_TRUNC(ordered_at, MONTH)",
        clusterBy: ["region", "select"],
      },
      {
        name: "出荷",
        columns: [
          { name: "id", type: "STRING", notNull: true, default: "GENERATE_UUID()" },
          { name: "order", type: "INT64" },
          { name: "region", type: "STRING" },
          { name: "day", type: "DATE" },
          { name: "valid", type: "RANGE<DATE>" },
        ],
        primaryKey: { columns: ["id"] },
        partitionBy: "day",
      },
      {
        name: "events",
        columns: [
          { name: "bucket", type: "INT64" },
          { name: "payload", type: "JSON" },
        ],
        partitionBy: "RANGE_BUCKET(bucket, GENERATE_ARRAY(0, 100, 10))",
      },
      { name: "logs", columns: [{ name: "line", type: "STRING" }], partitionBy: "_PARTITIONDATE" },
    ],
    relations: [
      {
        name: "出荷 fk",
        parent: { table: "order", columns: ["select", "region"] },
        child: { table: "出荷", columns: ["order", "region"] },
        childCardinality: "0..n",
      },
    ],
  };
}

const column = (type: string, more: Partial<Column> = {}): Column => ({ name: "c", type, ...more });
const table = (columns: Column[], more: Partial<Table> = {}): Table => ({ name: "t", columns, ...more });
const many = (count: number) => Array.from({ length: count }, (_, i) => ({ name: `c${i}`, type: "INT64" }));
const reference = (
  parent: Partial<Table>,
  child: string,
  onto: "p" | "c" = "p",
  columns = ["c"],
): Partial<Model> => ({
  tables: [
    {
      ...table([column("INT64"), { name: "d", type: "INT64" }]),
      primaryKey: { columns: ["c"] },
      ...parent,
      name: "p",
    },
    { ...table([column(child), { name: "x", type: "INT64" }]), primaryKey: { columns: ["x"] }, name: "c" },
  ],
  relations: [
    {
      name: "fk",
      parent: { table: onto, columns: onto === "c" ? ["x"] : columns },
      child: { table: "c", columns: ["c"] },
      childCardinality: "0..n",
    },
  ],
});

/** 公式の文書で、できないとされている設計 */
export const REJECTED: [string, Partial<Model>][] = [
  ["カラムがない", { tables: [table([])] }],
  [
    "17 カラムの主キー",
    { tables: [table(many(17), { primaryKey: { columns: many(17).map((c) => c.name) } })] },
  ],
  ["主キーに使えない型", { tables: [table([column("FLOAT64")], { primaryKey: { columns: ["c"] } })] }],
  ["配列の主キー", { tables: [table([column("ARRAY<INT64>")], { primaryKey: { columns: ["c"] } })] }],
  ["必須の配列", { tables: [table([column("ARRAY<INT64>", { notNull: true })])] }],
  ["ほかの DB の型", { tables: [table([column("varchar(10)")])] }],
  ["大きすぎる桁数", { tables: [table([column("NUMERIC(40, 2)")])] }],
  ["文字列の自動採番", { tables: [table([column("STRING", { identity: "always" })])] }],
  [
    "デフォルト値のある自動採番",
    { tables: [table([column("INT64", { identity: "always", default: "1" })])] },
  ],
  [
    "大文字と小文字だけが違うカラム",
    { tables: [table([column("INT64"), { ...column("INT64"), name: "C" }])] },
  ],
  ["記号のあるカラム", { tables: [table([{ ...column("INT64"), name: "a.b" }])] }],
  ["内部で使う名前のカラム", { tables: [table([{ ...column("INT64"), name: "_partition_x" }])] }],
  ["記号のあるテーブル", { tables: [table([column("INT64")], { name: "a.b" })] }],
  ["長すぎるカラムの説明", { tables: [table([column("INT64", { comment: "x".repeat(1024) })])] }],
  ["データセットの名前", { schema: "my-dataset", tables: [] }],
  ["型の合わないパーティション", { tables: [table([column("STRING")], { partitionBy: "DATE(c)" })] }],
  ["ないカラムのパーティション", { tables: [table([column("DATE")], { partitionBy: "d" })] }],
  [
    "使えない形のパーティション",
    { tables: [table([column("DATE")], { partitionBy: "EXTRACT(YEAR FROM c)" })] },
  ],
  ["クラスタリングに使えない型", { tables: [table([column("JSON")], { clusterBy: ["c"] })] }],
  ["同じテーブルへの外部キー", reference({}, "INT64", "c")],
  ["主キーでない参照先", reference({}, "INT64", "p", ["d"])],
  ["型の違う外部キー", reference({}, "STRING")],
];

/** DDL は作れるが、書けないものを除いて知らせる設計と、問題のない設計 */
export const ACCEPTED: [string, Partial<Model>][] = [
  [
    "16 カラムの主キー",
    { tables: [table(many(16), { primaryKey: { columns: many(16).map((c) => c.name) } })] },
  ],
  [
    "名前のある主キー",
    { tables: [table([column("INT64")], { primaryKey: { name: "pk", columns: ["c"] } })] },
  ],
  [
    "ユニーク制約とインデックス",
    {
      tables: [
        table([column("INT64")], {
          uniques: [{ name: "u", columns: ["c"] }],
          indexes: [{ name: "i", columns: [{ name: "c" }] }],
        }),
      ],
    },
  ],
  ["別名の型", { tables: [table([column("integer"), { ...column("decimal(10)"), name: "d" }])] }],
  [
    "書き方の違うパーティション",
    { tables: [table([column("DATETIME")], { partitionBy: "datetime_trunc( C , hour )" })] },
  ],
];
