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
  ddlNote:
    "SQLite の外部キーは、接続するたびに PRAGMA foreign_keys = ON を実行しないと働きません(Cloudflare D1 では、いつも働きます)。",
  importing: {
    file: {
      hint: "DB のファイルか、定義を書き出した .sql を選んでください。DB のファイルと同じ場所に、名前が -wal で終わるファイルがあれば、一緒に選びます。読むのは定義だけで、送ったファイルは読み終えたら消します。",
      multiple: true,
      command:
        "sqlite3 app.db .schema > schema.sql\nnpx wrangler d1 export データベース名 --remote --no-data --output=schema.sql",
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
