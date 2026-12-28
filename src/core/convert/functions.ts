// そのまま残したデフォルトの式が、変換先で失敗すると分かっているかを調べる。
import { type Message, message } from "../../i18n/message.ts";
import { dialectOf } from "../dialects/index.ts";
import type { Database } from "../model.ts";
import { isMysqlFamily } from "./family.ts";

const words = (text: string): ReadonlySet<string> => new Set(text.trim().split(/\s+/));

/**
 * SQLite の関数のすべて。SQLite は、テーブルを作るときには関数があるかを確かめない。
 * ない関数は、値を省いて行を追加したときに、初めて失敗する。
 */
export const SQLITE_FUNCTIONS = words(`
  abs acos acosh asin asinh atan atan2 atanh ceil ceiling changes char coalesce concat concat_ws cos cosh
  current_date current_time current_timestamp date datetime degrees exp floor format glob hex if ifnull iif instr
  json json_array json_array_insert json_array_length json_error_position json_extract json_insert json_object
  json_patch json_pretty json_quote json_remove json_replace json_set json_type json_valid
  jsonb jsonb_array jsonb_array_insert jsonb_extract jsonb_insert jsonb_object jsonb_patch jsonb_remove
  jsonb_replace jsonb_set julianday last_insert_rowid length like likelihood likely ln log log10 log2 lower ltrim
  max min mod nullif octet_length pi pow power printf quote radians random randomblob replace round rtrim sign sin
  sinh sqrt strftime substr substring subtype tan tanh time timediff total_changes trim trunc typeof unhex
  unicode unistr unistr_quote unixepoch unlikely upper zeroblob
`);

/** デフォルトによく使う関数のうち、その DB にないもの。ここにない関数は、あるかどうかが分からない */
export const MISSING_FUNCTIONS: Record<Exclude<Database, "sqlite">, ReadonlySet<string>> = {
  postgresql: words(`
    uuid uuid_short uuid_v4 uuid_v7 sys_guid uuid_to_bin bin_to_uuid generate_uuid random_bytes randomblob zeroblob rand hex unhex
    curdate curtime sysdate utc_date utc_time utc_timestamp unix_timestamp from_unixtime
    current_datetime datetime strftime julianday unixepoch
  `),
  mysql: words(`
    gen_random_uuid uuidv4 uuidv7 uuid_generate_v4 generate_uuid gen_random_bytes randomblob zeroblob random to_hex
    nextval currval clock_timestamp statement_timestamp transaction_timestamp
    current_datetime datetime strftime julianday unixepoch
    json_build_object json_build_array jsonb_build_object jsonb_build_array jsonb_object jsonb_array to_jsonb
    uuid_v4 uuid_v7 sys_guid
  `),
  mariadb: words(`
    gen_random_uuid uuidv4 uuidv7 uuid_generate_v4 generate_uuid gen_random_bytes randomblob zeroblob random to_hex
    uuid_to_bin bin_to_uuid is_uuid
    currval clock_timestamp statement_timestamp transaction_timestamp
    current_datetime datetime strftime julianday unixepoch
    json_build_object json_build_array jsonb_build_object jsonb_build_array jsonb_object jsonb_array to_jsonb
  `),
  bigquery: words(`
    gen_random_uuid uuidv4 uuidv7 uuid_generate_v4 uuid uuid_short uuid_to_bin bin_to_uuid
    gen_random_bytes random_bytes randomblob zeroblob random hex unhex nextval currval
    now clock_timestamp statement_timestamp transaction_timestamp
    curdate curtime sysdate utc_date utc_time utc_timestamp unix_timestamp from_unixtime
    strftime julianday unixepoch
    json_build_object json_build_array jsonb_build_object jsonb_build_array jsonb_object jsonb_array to_jsonb
  `),
};

/** 決まった DB でしか使えない書き方 */
const SYNTAX: [RegExp, string, Database[]][] = [
  [/::/, "::", ["postgresql"]],
  [/\bon\s+update\b/i, "ON UPDATE", ["mysql", "mariadb"]],
  [/^\(*\[/, "[…]", ["bigquery"]],
  [/\bb''/i, "b'…'", ["postgresql", "mysql", "mariadb", "bigquery"]],
  [/\binterval\s+[\d(]/i, "INTERVAL 1 DAY", ["mysql", "mariadb", "bigquery"]],
  [/\bcurrent_(timestamp|date|time)\s*\(\s*\)/i, "CURRENT_TIMESTAMP()", ["mysql", "mariadb", "bigquery"]],
  // MariaDB のシーケンスは、名前を文字列で書けない
  [/\bnextval\s*\(\s*''/i, "nextval('…')", ["postgresql", "mysql", "sqlite", "bigquery"]],
];

/** 関数ではないのに、うしろに括弧を書ける語 */
const KEYWORDS = words("and or not in is between case when then else cast as interval select exists values");

/** 名前と、うしろの括弧。cast(x as varchar(3)) のような型は除く */
const CALL = /(?<![\p{L}\p{N}_$]|\bas\s+|::\s*)([\p{L}_][\p{L}\p{N}_$]*)\s*\(/giu;

/** 引用符の中身を消す */
function withoutQuoted(expression: string, from: Database): string {
  const pattern =
    isMysqlFamily(from) || from === "bigquery"
      ? /(['"`])(?:\\.|(?!\1)[^\\])*(?:\1|$)/gs
      : /(['"`])(?:(?!\1).)*(?:\1|$)/gs;
  return expression.replace(pattern, "$1$1");
}

/** 残した式が失敗する理由。失敗すると分かっていなければ undefined */
export function defaultProblem(expression: string, from: Database, to: Database): Message | undefined {
  const { label } = dialectOf({ database: to });
  const code = withoutQuoted(expression, from);
  const form = SYNTAX.find(([pattern, , databases]) => !databases.includes(to) && pattern.test(code));
  if (form) return message("conversion.badSyntax", { database: label, syntax: form[1] });
  const names = new Set([...code.matchAll(CALL)].map((m) => (m[1] as string).toLowerCase()));
  const missing = [...names].filter((name) =>
    to === "sqlite" ? !SQLITE_FUNCTIONS.has(name) && !KEYWORDS.has(name) : MISSING_FUNCTIONS[to].has(name),
  );
  if (missing.length === 0) return undefined;
  return message(to === "sqlite" ? "conversion.noFunctionSqlite" : "conversion.noFunction", {
    database: label,
    functions: missing.map((n) => `${n}()`),
  });
}
