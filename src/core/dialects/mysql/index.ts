// MySQL と MariaDB の部品を、画面とサーバーが使う形にまとめる。
import { MYSQL_QUERY } from "../../sql/syntaxes.ts";
import type { Dialect } from "../dialect.ts";
import { checkDesign } from "./check.ts";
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
  identities: [["byDefault", "自動採番する"]],
  // SET DEFAULT は、書けても働かないので選べないようにする
  onDelete: ["noAction", "restrict", "cascade", "setNull"],
  onUpdate: ["noAction", "restrict", "cascade", "setNull"],
  schema: {
    label: "データベース(省略できます)",
    noun: "データベース",
    description: `${product.label} のデータベース名。省略すると、DDL は接続中のデータベースに作る`,
    required: false,
  },
  ddlNote: `${product.label} では、途中で失敗しても、それまでに作ったテーブルが残ります。空のデータベースで試してから使ってください。`,
  importing: {
    connection: {
      fallback: "kasasagi を起動したときの環境変数の値",
      fields: [
        ["host", "ホスト", "MYSQL_HOST"],
        ["port", "ポート", "MYSQL_TCP_PORT(既定 3306)"],
        ["database", "データベース", "MYSQL_DATABASE"],
        ["user", "ユーザー", "MYSQL_USER"],
        ["password", "パスワード", "MYSQL_PWD"],
      ],
      tls: [
        ["", "暗号化する(証明書は確かめない)"],
        ["verify", "暗号化し、サーバーの証明書も確かめる"],
        ["off", "暗号化しない"],
      ],
      schema: false,
    },
    file: {
      hint: "次の SQL を DB で実行し、結果をそのままファイルに保存して選んでください。SQL は定義だけを読み、データは読みません。",
      multiple: false,
      query,
      command: `${client} --default-character-set=utf8mb4 --batch --raw --skip-column-names -h ホスト -u ユーザー -p データベース < query.sql > schema.json`,
    },
  },
  indexScope: "table",
  views: { syntax: MYSQL_QUERY, names: "insensitive", security: true, checkOption: true, rewrites: true },
  typeProblem,
  generateDdl: (model) => generateDdl(model, product),
  findIssues: (model) => checkDesign(model, product),
  typeError: (type) => typeError(type, product),
  referenceType,
});

export const mysql = familyDialect(MYSQL, { query: QUERY, client: "mysql" });
