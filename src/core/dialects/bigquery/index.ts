import { resolveType } from "../../model.ts";
import { BIGQUERY_QUERY } from "../../sql/syntaxes.ts";
import type { Dialect } from "../dialect.ts";
import { checkDesign } from "./check.ts";
import { generateDdl } from "./ddl.ts";
import { MAX_CLUSTER } from "./limits.ts";
import { parsePartition, partitionColumn, partitionExamples, withPartitionColumn } from "./partition.ts";
import { baseType, typeError, typeProblem } from "./types.ts";

export const bigquery: Dialect = {
  label: "BigQuery",
  experimental: true,
  types: [
    "INT64",
    "STRING",
    "NUMERIC",
    "NUMERIC(12, 2)",
    "BIGNUMERIC",
    "FLOAT64",
    "BOOL",
    "DATE",
    "DATETIME",
    "TIME",
    "TIMESTAMP",
    "BYTES",
    "JSON",
    "GEOGRAPHY",
    "ARRAY<STRING>",
    "STRUCT<name STRING, value INT64>",
    "ARRAY<STRUCT<name STRING, value INT64>>",
    "RANGE<DATE>",
  ],
  defaultType: "STRING",
  domainExample: "NUMERIC(12, 0)",
  keyColumn: { type: "INT64", notNull: true },
  identities: [
    ["always", "ALWAYS"],
    ["byDefault", "BY DEFAULT"],
  ],
  onDelete: [],
  onUpdate: [],
  schema: {
    label: "データセット(省略できます)",
    noun: "データセット",
    description: "BigQuery のデータセット名。省略すると、DDL は既定のデータセットに作る",
    required: false,
  },
  ddlNote:
    "主キーと外部キーは、BigQuery では守られません(NOT ENFORCED)。重複や参照先のない値も入り、そのまま問い合わせると結果を誤ることがあります。BigQuery への対応は試験的で、この DDL を本物の BigQuery では確かめていません。",
  importing: {
    file: {
      hint: "bq コマンドで書き出した、テーブルの定義(JSON)を選んでください。複数のファイルを一度に選べます。読むのは定義だけです。",
      multiple: true,
      command:
        "bq show --format=prettyjson データセット.テーブル > table.json\n" +
        "# データセットの全部\n" +
        'for t in $(bq ls --max_results=10000 --format=csv データセット | sed 1d | cut -d, -f1); do bq show --format=prettyjson "データセット.$t"; done > tables.json',
    },
  },
  indexScope: "table",
  noIndexes: true,
  views: { syntax: BIGQUERY_QUERY, names: "exact", materialized: "bigquery" },
  storage: {
    maxCluster: MAX_CLUSTER,
    examples: (model, table) =>
      partitionExamples(table.columns.map((c) => ({ name: c.name, type: baseType(resolveType(model, c)) }))),
    problem: (expression) =>
      parsePartition(expression)
        ? undefined
        : "使えない形です。DATE(カラム)、DATE_TRUNC(カラム, MONTH) などの形で書いてください",
    columnOf: partitionColumn,
    withColumn: withPartitionColumn,
  },
  typeProblem,
  generateDdl,
  findIssues: checkDesign,
  typeError,
  referenceType: (type) => type,
};
