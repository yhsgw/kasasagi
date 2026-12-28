import { message } from "../../../i18n/message.ts";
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
    ["always", message("identity.always")],
    ["byDefault", message("identity.byDefault")],
  ],
  onDelete: REFERENTIAL_ACTIONS,
  onUpdate: REFERENTIAL_ACTIONS,
  schema: {
    label: message("schema.postgresql"),
    noun: message("schema.postgresql"),
    description: message("schema.postgresqlName"),
    required: true,
  },
  importing: {
    connection: {
      fallback: message("connection.environmentPgpass"),
      fields: [
        ["host", message("connection.host"), "PGHOST"],
        [
          "port",
          message("connection.port"),
          message("connection.withDefault", { name: "PGPORT", value: "5432" }),
        ],
        ["database", message("connection.database"), "PGDATABASE"],
        ["user", message("connection.user"), "PGUSER"],
        ["password", message("connection.password"), "PGPASSWORD / ~/.pgpass"],
      ],
      tls: [
        ["", message("tls.pgsslmode")],
        ["verify", message("tls.verify")],
        ["encrypt", message("tls.encrypt")],
        ["off", message("tls.off")],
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
