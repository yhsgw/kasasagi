import type { Dialect } from "../dialect.ts";
import { checkDesign } from "./check.ts";
import { generateDdl } from "./ddl.ts";
import { QUERY } from "./query.ts";
import { referenceType, typeError, typeProblem } from "./types.ts";

export const mysql: Dialect = {
  label: "MySQL",
  types: [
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
  ],
  defaultType: "varchar(255)",
  domainExample: "decimal(12,0)",
  keyColumn: { type: "bigint", notNull: true, identity: "byDefault" },
  identities: [["byDefault", "自動採番する"]],
  // SET DEFAULT は、書けても働かないので選べないようにする
  onDelete: ["noAction", "restrict", "cascade", "setNull"],
  onUpdate: ["noAction", "restrict", "cascade", "setNull"],
  schema: {
    label: "データベース(省略できます)",
    description: "MySQL のデータベース名。省略すると、DDL は接続中のデータベースに作る",
    required: false,
  },
  ddlNote:
    "MySQL では、途中で失敗しても、それまでに作ったテーブルが残ります。空のデータベースで試してから使ってください。",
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
      accept: ".json,.txt",
      multiple: false,
      query: QUERY,
      command:
        "mysql --default-character-set=utf8mb4 --batch --raw --skip-column-names -h ホスト -u ユーザー -p データベース < query.sql > schema.json",
    },
  },
  indexScope: "table",
  typeProblem,
  generateDdl,
  checkDesign,
  typeError,
  referenceType,
};
