// MariaDB の定義を JSON の 1 行で返す問い合わせ。MySQL と違うところだけを差し替える。
import { COLUMNS, COLUMNS_FROM, definitionQuery, list, SECTIONS, TOLD_SECTIONS } from "../mysql/query.ts";

const RESULT_MARK = "kasasagi-mariadb-1";

/** 期間の情報。11.4 より前にはないので、版の付いたコメントで、使える DB だけに読ませる */
const PERIODS = `/*M!110400 , 'periods', ${list(
  { table: "TABLE_NAME", name: "PERIOD", start: "START_COLUMN_NAME", end: "END_COLUMN_NAME" },
  "PERIODS WHERE TABLE_SCHEMA = DATABASE()",
)}, 'periodKeys', ${list(
  { table: "TABLE_NAME", name: "CONSTRAINT_NAME" },
  "KEY_PERIOD_USAGE WHERE TABLE_SCHEMA = DATABASE()",
)} */`;

const MARIADB_SECTIONS = {
  ...SECTIONS,
  // JSON 型は、照合順序と CHECK 制約の付いた longtext として返る
  columns: list({ ...COLUMNS, collation: "c.COLLATION_NAME" }, COLUMNS_FROM),
  indexes: list(
    {
      table: "TABLE_NAME",
      name: "INDEX_NAME",
      position: "SEQ_IN_INDEX",
      unique: "NON_UNIQUE = 0",
      column: "COLUMN_NAME",
      order: "COLLATION",
      part: "SUB_PART",
      type: "INDEX_TYPE",
      visible: "IF(IGNORED = 'YES', 'NO', 'YES')",
      comment: "INDEX_COMMENT",
    },
    "STATISTICS WHERE TABLE_SCHEMA = DATABASE()",
  ),
  views: list(
    {
      name: "TABLE_NAME",
      definition: "VIEW_DEFINITION",
      checkOption: "CHECK_OPTION",
      security: "SECURITY_TYPE",
      definer: "DEFINER",
      algorithm: "ALGORITHM",
    },
    "VIEWS WHERE TABLE_SCHEMA = DATABASE()",
  ),
  // CHECK 制約の名前は、テーブルの中でしか一意でない
  checks: list(
    { table: "TABLE_NAME", name: "CONSTRAINT_NAME", clause: "CHECK_CLAUSE", level: "LEVEL" },
    "CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()",
  ),
  events: `${SECTIONS.events}\n  ${PERIODS}`,
};

// 行をまとめる関数の結果は、この設定の長さで黙って切れる。問い合わせの間だけ、上限まで広げる
const query = (sections: Record<string, string>) =>
  `SET STATEMENT group_concat_max_len = 1073741824 FOR\n${definitionQuery(RESULT_MARK, sections)}`;
export const QUERY = query({ ...MARIADB_SECTIONS, ...TOLD_SECTIONS });
export const PLAIN_QUERY = query(MARIADB_SECTIONS);
