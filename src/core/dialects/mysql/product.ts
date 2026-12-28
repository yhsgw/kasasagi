// MySQL と、そこから分かれた MariaDB の違い。型、DDL、検査の部品は、これを受け取って両方で働く。
import { type Message, message, type Text } from "../../../i18n/message.ts";
import type { DesignIssue } from "../../issue.ts";

export interface Product {
  database: "mysql" | "mariadb";
  label: string;
  /** DDL の見出しに書く版 */
  versions: string;
  /** 引用符なしではテーブル名やカラム名に使えない語 */
  reserved: ReadonlySet<string>;
  /** はじめからある型 */
  types: ReadonlySet<string>;
  /** 共通の名前と違う名前の型。共通の名前 → この DB の名前 */
  typeNames: ReadonlyMap<string, string>;
  /** 長さを省けない型(varchar と varbinary のほかに) */
  needsLength: ReadonlySet<string>;
  /** ほかの DB の型を書いたときの、代わりの案 */
  hints: ReadonlyMap<string, Text>;
  /** 対応する版の一部にしかない型と、その注意 */
  recentTypes: ReadonlyMap<string, Message>;
  /** decimal の小数の桁数の上限 */
  maxScale: number;
  maxKeyColumns: number;
  /** 現在時刻の桁数を、カラムと同じに書かなければならないか */
  strictNowDigits: boolean;
  /** timestamp に入る時刻の範囲の説明 */
  timestampLimit: Message;
  /** 上限を超える長さのユニーク制約と、先頭だけの索引を、エラーにせずに作るか */
  allowsLongKeys: boolean;
  /** カラムが自分自身を参照する外部キーを、断るか */
  refusesSelfReference: boolean;
  /** 外部キーの参照先に、ユニークでないインデックスも使うか。並びは、どちらの DB でも同じでなければならない */
  referencesAnyIndex: boolean;
  /** 別のテーブルの外部キーと、名前が重なったとき */
  duplicateRelation: { severity: DesignIssue["severity"]; text: Message };
}

export const words = (text: string): ReadonlySet<string> => new Set(text.trim().split(/\s+/));

/** どちらの DB にもある型(別名をそろえたあとの名前) */
export const COMMON_TYPES =
  "tinyint smallint mediumint int bigint decimal float double bit boolean serial " +
  "date time datetime timestamp year char varchar binary varbinary " +
  "tinytext text mediumtext longtext tinyblob blob mediumblob longblob enum set json vector " +
  "geometry point linestring polygon multipoint multilinestring multipolygon geomcollection";

export const COMMON_HINTS: readonly [string, Text][] = Object.entries<Text>({
  timestamptz: "timestamp",
  "timestamp with time zone": "timestamp",
  timetz: "time",
  jsonb: "json",
  bytea: "longblob",
  clob: "longtext",
  money: "decimal(19,4)",
  bigserial: message("type.hint.bigserial"),
  smallserial: message("type.hint.smallserial"),
  string: "varchar",
  int64: "bigint",
});

export const MYSQL: Product = {
  database: "mysql",
  label: "MySQL",
  versions: "9.7 and 8.4",
  // MySQL 9.7 の information_schema.KEYWORDS から
  reserved: words(`
    accessible add all alter analyze and as asc asensitive before between bigint binary blob both by
    call cascade case change char character check collate column condition constraint continue convert
    create cross cube cume_dist current_date current_time current_timestamp current_user cursor database
    databases day_hour day_microsecond day_minute day_second dec decimal declare default delayed delete
    dense_rank desc describe deterministic distinct distinctrow div double drop dual each else elseif
    empty enclosed escaped except exists exit explain external false fetch first_value float float4
    float8 for force foreign from fulltext function generated get grant group grouping groups having
    high_priority hour_microsecond hour_minute hour_second if ignore in index infile inner inout
    insensitive insert int int1 int2 int3 int4 int8 integer intersect interval into io_after_gtids
    io_before_gtids is iterate join json_table key keys kill lag last_value lateral lead leading leave
    left library like limit linear lines load localtime localtimestamp lock long longblob longtext loop
    low_priority manual master_bind master_ssl_verify_server_cert match maxvalue mediumblob mediumint
    mediumtext middleint minute_microsecond minute_second mod modifies natural not no_write_to_binlog
    nth_value ntile null numeric of on optimize optimizer_costs option optionally or order out outer
    outfile over parallel partition percent_rank precision primary procedure purge qualify range rank
    read reads read_write real recursive references regexp release rename repeat replace require
    resignal restrict return revoke right rlike row rows row_number schema schemas second_microsecond
    select sensitive separator set show signal smallint spatial specific sql sqlexception sqlstate
    sqlwarning sql_big_result sql_calc_found_rows sql_small_result ssl starting stored straight_join
    system table tablesample terminated then tinyblob tinyint tinytext to trailing trigger true undo
    union unique unlock unsigned update usage use using utc_date utc_time utc_timestamp values varbinary
    varchar varcharacter varying virtual when where while window with write xor year_month zerofill
  `),
  types: words(COMMON_TYPES),
  typeNames: new Map(),
  needsLength: new Set(),
  hints: new Map<string, Text>([...COMMON_HINTS, ["uuid", "char(36)"], ["inet", "varchar(45)"]]),
  recentTypes: new Map([["vector", message("check.recentVectorMysql")]]),
  maxScale: 30,
  maxKeyColumns: 16,
  strictNowDigits: true,
  timestampLimit: message("conversion.timestampMysql"),
  allowsLongKeys: false,
  refusesSelfReference: true,
  referencesAnyIndex: false,
  duplicateRelation: {
    severity: "error",
    text: message("check.sameRelationMysql"),
  },
};
