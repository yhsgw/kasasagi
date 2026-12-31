// MySQL と MariaDB の部品を、画面とサーバーが使う形にまとめる。
import { message } from "../../../i18n/message.ts";
import { MYSQL_QUERY } from "../../sql/syntaxes.ts";
import type { Dialect } from "../dialect.ts";
import { checkDesign, isOutOfOrder } from "./check.ts";
import { generateDdl } from "./ddl.ts";
import { MYSQL, type Product } from "./product.ts";
import { QUERY } from "./query.ts";
import { referenceType, typeError, typeProblem } from "./types.ts";

const TYPES = [
  "bigint",
  "int",
  "smallint",
  "tinyint",
  "bigint unsigned",
  "decimal(12,2)",
  "float",
  "double",
  "varchar(255)",
  "char(1)",
  "text",
  "longtext",
  "boolean",
  "date",
  "time",
  "datetime",
  "timestamp",
  "json",
  "varbinary(255)",
  "longblob",
  "enum('a','b')",
];

interface Importer {
  /** 定義を読む問い合わせ */
  query: string;
  /** コマンドで接続するときのプログラムの名前 */
  client: string;
}

export const familyDialect = (
  product: Product,
  { query, client }: Importer,
  moreTypes: readonly string[] = [],
): Dialect => ({
  label: product.label,
  types: [...TYPES, ...moreTypes],
  defaultType: "varchar(255)",
  domainExample: "decimal(12,0)",
  keyColumn: { type: "bigint", notNull: true, identity: "byDefault" },
  identities: [["byDefault", message("identity.autoIncrement")]],
  // SET DEFAULT は、書けても働かないので選べないようにする
  onDelete: ["noAction", "restrict", "cascade", "setNull"],
  onUpdate: ["noAction", "restrict", "cascade", "setNull"],
  schema: {
    label: message("schema.mysql"),
    noun: message("connection.database"),
    description: message("schema.mysqlName", { product: product.label }),
    required: false,
  },
  ddlNote: message("note.mysqlDdl", { product: product.label }),
  importing: {
    connection: {
      fallback: message("connection.environment"),
      fields: [
        ["host", message("connection.host"), "MYSQL_HOST"],
        [
          "port",
          message("connection.port"),
          message("connection.withDefault", { name: "MYSQL_TCP_PORT", value: "3306" }),
        ],
        ["database", message("connection.database"), "MYSQL_DATABASE"],
        ["user", message("connection.user"), "MYSQL_USER"],
        ["password", message("connection.password"), "MYSQL_PWD"],
      ],
      tls: [
        ["", message("tls.encrypt")],
        ["verify", message("tls.verify")],
        ["off", message("tls.off")],
      ],
      schema: false,
    },
    file: {
      hint: message("export.mysqlHint"),
      multiple: false,
      query,
      command: [message("export.mysqlCommand", { client })],
    },
  },
  indexScope: "table",
  views: { syntax: MYSQL_QUERY, names: "insensitive", security: true, checkOption: true, rewrites: true },
  typeProblem,
  generateDdl: (model) => generateDdl(model, product),
  findIssues: (model) => checkDesign(model, product),
  isOutOfOrder: (model, relation) => isOutOfOrder(model, relation, product),
  typeError: (type) => typeError(type, product),
  referenceType,
});

export const mysql = familyDialect(MYSQL, { query: QUERY, client: "mysql" });
