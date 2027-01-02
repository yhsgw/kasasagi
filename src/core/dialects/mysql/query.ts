// 定義を JSON の 1 行で返す問い合わせ。MariaDB の問い合わせも、ここの部品から作る。
// DB に直接つなぐときも、利用者が自分で流すときも、同じものを使う。
// 読むのは information_schema だけで、テーブルのデータは読まない。

/** 問い合わせの結果の印。別の JSON を読み込んだときに見分ける */
const RESULT_MARK = "kasasagi-mysql-1";

export const list = (fields: Record<string, string>, from: string) =>
  `(SELECT JSON_ARRAYAGG(JSON_OBJECT(${Object.entries(fields)
    .map(([key, column]) => `'${key}', ${column}`)
    .join(", ")}))\n     FROM information_schema.${from})`;

/** カラムの項目 */
export const COLUMNS = {
  table: "c.TABLE_NAME",
  position: "c.ORDINAL_POSITION",
  name: "c.COLUMN_NAME",
  type: "c.COLUMN_TYPE",
  nullable: "c.IS_NULLABLE",
  default: "c.COLUMN_DEFAULT",
  extra: "c.EXTRA",
  generation: "c.GENERATION_EXPRESSION",
  comment: "c.COLUMN_COMMENT",
  collated: "c.COLLATION_NAME IS NOT NULL AND c.COLLATION_NAME <> t.TABLE_COLLATION",
};
export const COLUMNS_FROM = `COLUMNS c JOIN information_schema.TABLES t
       ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME WHERE c.TABLE_SCHEMA = DATABASE()`;

/** 'user'@'host' と user@host を比べる */
const OWN = "REPLACE(GRANTEE, '''', '') = REPLACE(CURRENT_USER(), '''', '')";

const TABLES = {
  name: "TABLE_NAME",
  type: "TABLE_TYPE",
  engine: "ENGINE",
  options: "CREATE_OPTIONS",
  comment: "TABLE_COMMENT",
};
const TABLES_FROM = "TABLES WHERE TABLE_SCHEMA = DATABASE()";
/**
 * 権限は、付いているテーブルとビューを数えるだけで、相手の名前は出さない。消したテーブルの権限も残るので、除く。
 * 接続した利用者の分は、読むために付けたものなので数えない
 */
const GRANTED = (from: string) =>
  `SELECT TABLE_NAME AS name FROM information_schema.${from} WHERE TABLE_SCHEMA = DATABASE() AND NOT ${OWN}`;
/** 知らせるだけの定義。断られたときは、これを除いた問い合わせで読む */
export const TOLD_SECTIONS = {
  tables: list({ ...TABLES, collation: "TABLE_COLLATION" }, TABLES_FROM),
  databaseCollation: `(SELECT DEFAULT_COLLATION_NAME
     FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE())`,
  serverCollation: "@@GLOBAL.collation_server",
  // IN で書くと、MariaDB はテーブルごとに権限の一覧を読み直し、権限の多い DB で終わらなくなる
  grantedTables: `(SELECT COUNT(*)
     FROM (${GRANTED("TABLE_PRIVILEGES")} UNION ${GRANTED("COLUMN_PRIVILEGES")}) AS g
     JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME = g.name)`,
};

/** 項目の名前と、その値を作る式。並び順のまま出力する */
export const SECTIONS = {
  tables: list(TABLES, TABLES_FROM),
  columns: list(COLUMNS, COLUMNS_FROM),
  indexes: list(
    {
      table: "TABLE_NAME",
      name: "INDEX_NAME",
      position: "SEQ_IN_INDEX",
      unique: "NON_UNIQUE = 0",
      column: "COLUMN_NAME",
      expression: "EXPRESSION",
      order: "COLLATION",
      part: "SUB_PART",
      type: "INDEX_TYPE",
      visible: "IS_VISIBLE",
      comment: "INDEX_COMMENT",
    },
    "STATISTICS WHERE TABLE_SCHEMA = DATABASE()",
  ),
  foreignKeys: list(
    {
      table: "k.TABLE_NAME",
      name: "k.CONSTRAINT_NAME",
      position: "k.ORDINAL_POSITION",
      column: "k.COLUMN_NAME",
      parentSchema: "k.REFERENCED_TABLE_SCHEMA",
      parent: "k.REFERENCED_TABLE_NAME",
      parentColumn: "k.REFERENCED_COLUMN_NAME",
      onDelete: "r.DELETE_RULE",
      onUpdate: "r.UPDATE_RULE",
    },
    `KEY_COLUMN_USAGE k LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
       ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
    WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME IS NOT NULL`,
  ),
  views: list(
    {
      name: "TABLE_NAME",
      definition: "VIEW_DEFINITION",
      checkOption: "CHECK_OPTION",
      security: "SECURITY_TYPE",
      definer: "DEFINER",
    },
    "VIEWS WHERE TABLE_SCHEMA = DATABASE()",
  ),
  checks: list(
    { table: "t.TABLE_NAME", name: "c.CONSTRAINT_NAME", clause: "c.CHECK_CLAUSE" },
    `CHECK_CONSTRAINTS c JOIN information_schema.TABLE_CONSTRAINTS t
       ON t.CONSTRAINT_SCHEMA = c.CONSTRAINT_SCHEMA AND t.CONSTRAINT_NAME = c.CONSTRAINT_NAME AND t.CONSTRAINT_TYPE = 'CHECK'
    WHERE c.CONSTRAINT_SCHEMA = DATABASE()`,
  ),
  triggers: list(
    { table: "EVENT_OBJECT_TABLE", name: "TRIGGER_NAME" },
    "TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()",
  ),
  routines: list({ name: "ROUTINE_NAME" }, "ROUTINES WHERE ROUTINE_SCHEMA = DATABASE()"),
  events: list({ name: "EVENT_NAME" }, "EVENTS WHERE EVENT_SCHEMA = DATABASE()"),
  // 権限のないテーブルは、エラーにならずに見えないだけなので、全部が見えているかを確かめる。
  // ほかの利用者の行も見えることがあるので、自分の行だけを読む
  globalGrants: list({ type: "PRIVILEGE_TYPE" }, `USER_PRIVILEGES WHERE ${OWN}`),
  databaseGrants: list(
    { database: "TABLE_SCHEMA", type: "PRIVILEGE_TYPE" },
    `SCHEMA_PRIVILEGES WHERE ${OWN} AND DATABASE() LIKE TABLE_SCHEMA`,
  ),
};

/** 項目を 1 つの JSON にまとめる問い合わせ */
export const definitionQuery = (
  mark: string,
  sections: Record<string, string>,
): string => `SELECT JSON_OBJECT(
  'format', '${mark}',
  'version', VERSION(),
  'database', DATABASE(),
${Object.entries(sections)
  .map(([key, value]) => `  '${key}', ${value}`)
  .join(",\n")}
) AS definition;
`;

const MYSQL_SECTIONS = {
  ...SECTIONS,
  // 有効なら、全体への権限があっても、一部のデータベースだけ取り消されていることがある
  partialRevokes: "@@partial_revokes",
};
export const QUERY = definitionQuery(RESULT_MARK, {
  ...MYSQL_SECTIONS,
  ...TOLD_SECTIONS,
  columns: list({ ...COLUMNS, srid: "c.SRS_ID" }, COLUMNS_FROM),
});
export const PLAIN_QUERY = definitionQuery(RESULT_MARK, MYSQL_SECTIONS);
