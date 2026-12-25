import { REFERENTIAL_ACTIONS } from "../../model.ts";
import type { Dialect } from "../dialect.ts";
import { checkDesign, typeError } from "./check.ts";
import { generateDdl } from "./ddl.ts";
import { referenceType } from "./types.ts";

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
  keyColumn: { type: "bigint", notNull: true, identity: "always" },
  identities: [
    ["always", "常に採番"],
    ["byDefault", "値がなければ採番"],
  ],
  onDelete: REFERENTIAL_ACTIONS,
  onUpdate: REFERENTIAL_ACTIONS,
  schemaLabel: "PostgreSQL のスキーマ",
  generateDdl,
  checkDesign,
  typeError,
  referenceType,
};
