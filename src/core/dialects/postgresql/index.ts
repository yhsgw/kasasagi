import { REFERENTIAL_ACTIONS } from "../../model.ts";
import { POSTGRESQL_QUERY } from "../../sql/syntaxes.ts";
import type { Dialect } from "../dialect.ts";
import { checkDesign, typeError } from "./check.ts";
import { generateDdl } from "./ddl.ts";
import { referenceType, typeProblem } from "./types.ts";

export const postgresql: Dialect = {
  label: "PostgreSQL",
  types: [
    "bigint",
    "integer",
    "smallint",
    "numeric(12,2)",
    "real",
    "double precision",
    "text",
    "varchar(255)",
    "char(1)",
    "boolean",
    "date",
    "time",
    "timestamp",
    "timestamptz",
    "interval",
    "uuid",
    "json",
    "jsonb",
    "bytea",
    "inet",
    "text[]",
  ],
  defaultType: "text",
  domainExample: "numeric(12,0)",
  keyColumn: { type: "bigint", notNull: true, identity: "always" },
  identities: [
    ["always", "常に採番"],
    ["byDefault", "値がなければ採番"],
  ],
  onDelete: REFERENTIAL_ACTIONS,
  onUpdate: REFERENTIAL_ACTIONS,
  schema: {
    label: "PostgreSQL のスキーマ",
    noun: "PostgreSQL のスキーマ",
    description: "PostgreSQL のスキーマ名",
    required: true,
  },
  importing: {
    connection: {
      fallback: "kasasagi を起動したときの環境変数か ~/.pgpass の値",
      fields: [
        ["host", "ホスト", "PGHOST"],
        ["port", "ポート", "PGPORT(既定 5432)"],
        ["database", "データベース", "PGDATABASE"],
        ["user", "ユーザー", "PGUSER"],
        ["password", "パスワード", "PGPASSWORD / ~/.pgpass"],
      ],
      tls: [
        ["", "環境変数 PGSSLMODE に従う(なければ暗号化しない)"],
        ["verify", "暗号化し、サーバーの証明書も確かめる"],
        ["encrypt", "暗号化する(証明書は確かめない)"],
        ["off", "暗号化しない"],
      ],
      schema: true,
    },
  },
  indexScope: "schema",
  views: {
    syntax: POSTGRESQL_QUERY,
    names: "fold",
    security: true,
    checkOption: true,
    rewrites: true,
    materialized: "postgresql",
  },
  generateDdl,
  findIssues: checkDesign,
  typeProblem,
  typeError,
  referenceType,
};
