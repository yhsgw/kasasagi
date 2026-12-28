import { message } from "../../../i18n/message.ts";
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
    label: message("schema.bigquery"),
    noun: message("connection.dataset"),
    description: message("schema.bigqueryName"),
    required: false,
  },
  ddlNote: message("note.bigqueryDdl"),
  importing: {
    file: {
      hint: message("export.bigqueryHint"),
      multiple: true,
      command: [message("export.bqTable"), message("export.bqAll"), message("export.bqLoop")],
    },
  },
  indexScope: "table",
  noIndexes: true,
  views: { syntax: BIGQUERY_QUERY, names: "exact", materialized: "bigquery" },
  storage: {
    maxCluster: MAX_CLUSTER,
    examples: (model, table) =>
      partitionExamples(table.columns.map((c) => ({ name: c.name, type: baseType(resolveType(model, c)) }))),
    problem: (expression) => (parsePartition(expression) ? undefined : message("partition.badForm")),
    columnOf: partitionColumn,
    withColumn: withPartitionColumn,
  },
  typeProblem,
  generateDdl,
  findIssues: checkDesign,
  typeError,
  referenceType: (type) => type,
};
