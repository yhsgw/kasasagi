import { message } from "../../../i18n/message.ts";
import { REFERENTIAL_ACTIONS } from "../../model.ts";
import { SQLITE_QUERY } from "../../sql/syntaxes.ts";
import type { Dialect } from "../dialect.ts";
import { checkDesign } from "./check.ts";
import { generateDdl } from "./ddl.ts";
import { typeError, typeProblem } from "./types.ts";

export const sqlite: Dialect = {
  label: "SQLite",
  types: [
    "integer",
    "text",
    "real",
    "blob",
    "numeric",
    "decimal(12,2)",
    "varchar(255)",
    "boolean",
    "date",
    "datetime",
  ],
  defaultType: "text",
  domainExample: "decimal(12,0)",
  // integer の主キーには、AUTOINCREMENT がなくても番号が入る。付けると遅くなるので、必要なときだけ選んでもらう
  keyColumn: { type: "integer", notNull: true },
  identities: [["byDefault", "AUTOINCREMENT"]],
  onDelete: REFERENTIAL_ACTIONS,
  onUpdate: REFERENTIAL_ACTIONS,
  ddlNote: message("note.sqliteDdl"),
  importing: {
    file: {
      hint: message("export.sqliteHint"),
      multiple: true,
      command: ["sqlite3 app.db .schema > schema.sql", message("export.d1Command")],
    },
  },
  indexScope: "schema",
  views: { syntax: SQLITE_QUERY, names: "insensitive" },
  typeProblem,
  generateDdl,
  findIssues: checkDesign,
  typeError,
  referenceType: (type) => type,
};
