// MariaDB の information_schema の読み方。MySQL と違うところだけを持つ。

import { type Message, message } from "../../../i18n/message.ts";
import type { Definition, Source } from "../mysql/catalog.ts";
import { normalizeString, plainNumber, TOLD_ONLY_KINDS } from "../mysql/catalog.ts";
import { quoted } from "../mysql/ddl.ts";
import { parseType } from "../mysql/types.ts";
import type { Detail, Skip } from "../notes.ts";
import { MARIADB } from "./product.ts";
import { PLAIN_QUERY, QUERY } from "./query.ts";

type Column = Definition["columns"][number];

/** 確かめている版は、サポートの長い 12.3、11.8、11.4 */
function judgeVersion(version: string): { refused?: Message; note?: Detail } {
  if (!/mariadb/i.test(version)) {
    return {
      refused: message("source.isMysql", { version }),
    };
  }
  const number = version.replace(/-.*/, "");
  const [major = 0, minor = 0] = number.split(".").map(Number);
  if (major < 10 || (major === 10 && minor < 11)) {
    return { refused: message("source.oldMariadb", { version: number }) };
  }
  if (["11.4", "11.8", "12.3"].includes(`${major}.${minor}`)) return {};
  const missing = major === 10 ? { withoutPeriods: true as const } : {};
  return { note: { code: "untestedVersion", product: MARIADB.label, version: number, ...missing } };
}

/** デフォルトは、SQL の式で返る。指定がなければ、NULL を許すカラムでは文字列の NULL になる */
function defaultOf(c: Column, skip: (detail: Detail) => void): string | undefined {
  const text = c.default;
  if (text === null || text === "NULL") return undefined;
  const { base } = parseType(c.type);
  const now = text.match(/^current_timestamp\((\d?)\)$/i);
  if (now) return `CURRENT_TIMESTAMP${now[1] ? `(${now[1]})` : ""}`;
  if (!text.startsWith("'") && /\b(nextval|lastval|setval)\s*\(/i.test(text)) {
    skip({ code: "usesSequence", expression: text });
    return undefined;
  }
  // 11.4 は、バイト列をそのまま文字にして返すので、読めない文字は元に戻せない
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 読めない文字を見つけるため
  if (/^(var)?binary$|blob$/.test(base) && /^'.*[?\\\u0000-\u001f\u007f-\uffff]/s.test(text)) {
    skip({ code: "unreadableBytes", expression: text });
    return undefined;
  }
  return plainNumber(base, text) ?? normalizeString(text);
}

/** json は longtext の別名で、中身を確かめる CHECK 制約が付く */
function isJson(c: Column, checks: Definition["checks"]): boolean {
  return (
    c.type === "longtext" &&
    c.collation === "utf8mb4_bin" &&
    checks.some((check) => isJsonCheck(check) && check.table === c.table && check.name === c.name)
  );
}
const isJsonCheck = (check: Definition["checks"][number]): boolean =>
  check.level === "Column" && check.clause === `json_valid(${quoted(check.name)})`;

/** 値まで知らせてよい指定。圧縮と暗号化の、決まった値だけを取るもの */
const SHOWN_OPTIONS = new Set([
  "page_compressed",
  "page_compression_level",
  "encrypted",
  "encryption_key_id",
]);
const PLAIN_VALUE = /^(?:\d+|yes|no|on|off|default)$/i;

/**
 * ストレージエンジンごとの指定。引用符で囲まれた名前で返る。
 * ほかの指定の値には、接続の情報のように、人に見せてはいけないものがあり得るので、名前だけにする
 */
function engineOptions(text: string): string[] {
  // 閉じない引用符は、長さの上限で切れたもの。終わりまでを値とみなす。
  // 指定の区切りからだけ読み始める。途中からも試すと、長い文字で極端に遅くなる
  const found = text.matchAll(/(?<!\S)(`((?:[^`]|``)+)`)=(?:'((?:[^'\\]|''|\\.)*)(?:'|\\?$)|(\S*))/gs);
  return [...found].map(([whole, quotedName, name = "", inQuotes, bare = ""]) =>
    SHOWN_OPTIONS.has(name.toLowerCase()) && PLAIN_VALUE.test(inQuotes ?? bare)
      ? whole
      : (quotedName as string),
  );
}

/** 履歴を残すテーブルの期間。キーには使えない */
const isSystemTime = (period: { name: string }): boolean => /^system_time$/i.test(period.name);

/** 普通のテーブルと外部キーの形にそろえる。表せないものは skip で知らせる */
function prepare(found: Definition, skip: Skip): Definition {
  const rowEnds = new Set(
    found.columns.filter((c) => c.generation === "ROW END").map((c) => `${c.table}\n${c.name}`),
  );
  const periodKeys = new Set(found.periodKeys.map((k) => `${k.table}\n${k.name}`));
  const periods = found.periods.filter((p) => !isSystemTime(p));
  for (const p of found.periods) {
    skip("period", `${p.table}.${p.name}`, `PERIOD FOR ${p.name} (${p.start}, ${p.end})`, p.table);
  }

  const tables = found.tables.map((t) => {
    // MariaDB だけの指定は、引用符で囲まれて返る
    for (const option of engineOptions(t.options ?? "")) skip("tableOption", t.name, option, t.name);
    if (t.type !== "SYSTEM VERSIONED") return t;
    skip("tableOption", t.name, "WITH SYSTEM VERSIONING", t.name);
    return { ...t, type: "BASE TABLE" };
  });

  const json = new Set<string>();
  const columns = found.columns.map((c) => {
    const label = `${c.table}.${c.name}`;
    // 圧縮の指定は、型のうしろにコメントで付く
    const compressed = /\s*\/\*M!\d+ COMPRESSED\*\//;
    if (compressed.test(c.type)) skip("columnOption", label, "COMPRESSED", c.table);
    if (/WITHOUT SYSTEM VERSIONING/.test(c.extra ?? "")) {
      skip("columnOption", label, "WITHOUT SYSTEM VERSIONING", c.table);
    }
    if (isJson(c, found.checks)) {
      json.add(`${c.table}\n${c.name}`);
      return { ...c, type: "json", collated: false };
    }
    return { ...c, type: c.type.replace(compressed, "") };
  });

  const checks = found.checks.filter(
    (c) =>
      !(isJsonCheck(c) && json.has(`${c.table}\n${c.name}`)) &&
      // 期間を指定すると、始まりが終わりより前であることを確かめる CHECK 制約が付く
      !(c.level === "Table" && periods.some((p) => p.table === c.table && p.name === c.name)),
  );

  const unique = new Set<string>();
  const indexes = found.indexes.filter((i) => {
    const key = `${i.table}\n${i.name}`;
    if (periodKeys.has(key)) {
      if (!unique.has(key))
        skip(
          i.name === "PRIMARY" ? "primaryKey" : "constraint",
          key.replace("\n", "."),
          "WITHOUT OVERLAPS",
          i.table,
        );
      unique.add(key);
      return false;
    }
    // 履歴を持つテーブルでは、主キーとユニーク制約に、行の終わりの時刻が自動で加わる
    return !(i.unique && i.position > 1 && rowEnds.has(`${i.table}\n${i.column}`));
  });

  const unreadable = new Map<string, string>();
  for (const k of found.foreignKeys) {
    if (k.onDelete === null || k.onUpdate === null) unreadable.set(`${k.table}.${k.name}`, k.table);
  }
  for (const [name, table] of unreadable) {
    skip("foreignKeyAction", name, { code: "unreadableActions" }, table);
  }
  return { ...found, tables, columns, checks, indexes };
}

export const MARIADB_SOURCE: Source = {
  product: MARIADB,
  query: QUERY,
  plainQuery: PLAIN_QUERY,
  told: TOLD_ONLY_KINDS,
  judgeVersion,
  prepare,
  defaultOf,
  plainExpression: (expression) => expression,
  // 指定がない外部キーも RESTRICT と返るので、区別できない。働きは同じ
  actions: { CASCADE: "cascade", "SET NULL": "setNull" },
  unusedIndex: "IGNORED",
  // WITHOUT OVERLAPS は、テーブルに SELECT のほかの権限がないと見えず、ふつうのキーに見える
  needs: [
    {
      codes: ["constraint", "primaryKey"],
      privileges: [
        ...["INSERT", "UPDATE", "DELETE", "DELETE HISTORY", "CREATE", "DROP", "INDEX", "ALTER"],
        ...["REFERENCES", "CREATE VIEW", "SHOW VIEW", "TRIGGER"],
      ],
      // 期間とキーは見えるので、どちらかがなければ、あり得ないと分かる。
      // テーブルやカラムに付いた権限で、1 つでも見えていれば、そのテーブルのものはすべて見えている
      told: "WITHOUT OVERLAPS",
      toldIn: (found) =>
        found.periods
          .filter((p) => !isSystemTime(p) && found.indexes.some((i) => i.table === p.table && i.unique))
          .filter((p) => !found.periodKeys.some((k) => k.table === p.table))
          .map((p) => p.table),
    },
  ],
};
