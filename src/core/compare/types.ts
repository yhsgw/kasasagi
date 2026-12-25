// 型を、比べるための形にそろえる。画面や DDL に出す型(各 DB の canonicalType)より、広く同じとみなす。
import { canonicalType as bigquery } from "../dialects/bigquery/types.ts";
import { canonicalType as mysql } from "../dialects/mysql/types.ts";
import { canonicalType as postgresql } from "../dialects/postgresql/types.ts";
import { canonicalType as sqlite } from "../dialects/sqlite/types.ts";
import type { Database } from "../model.ts";

/** 同じ型なら、同じ文字列になる。schemas は、独自の型の名前に付いていても、いなくても同じとするスキーマ */
export function comparedType(
  database: Database,
  type: string,
  schemas: readonly string[] = ["public"],
): string {
  switch (database) {
    case "postgresql":
      return postgresqlType(type, schemas);
    case "mysql":
    case "mariadb":
      return mysqlType(type);
    case "sqlite":
      return sqlite(type);
    case "bigquery":
      return bigquery(type).replace(/`([\p{L}_][\p{L}\p{M}\p{N}_]*)`/gu, "$1");
  }
}

function postgresqlType(type: string, schemas: readonly string[]): string {
  let text = type.trim();
  // 独自の型には、いつもスキーマの名前が付いて返る
  for (const s of ["pg_catalog", ...schemas]) {
    for (const prefix of [`${s}.`, `"${s.replaceAll('"', '""')}".`]) {
      if (text.startsWith(prefix)) text = text.slice(prefix.length);
    }
  }
  return (
    postgresql(text.replace(/\s+array(\s*\[\d*\])?$/i, "[]"))
      .replace(/^bpchar(?=\()/, "char")
      // 次元の数は、書いても区別されない
      .replace(/(\[\])+$/, "[]")
  );
}

function mysqlType(type: string): string {
  const text = mysql(type);
  const sized = text.match(/^(text|blob)\((\d+)\)$/);
  if (sized) {
    // 長さを書くと、入りきるいちばん小さい型になる。文字は utf8mb4 の 4 バイトで数える
    const bytes = Number(sized[2]) * (sized[1] === "text" ? 4 : 1);
    const size = bytes < 2 ** 8 ? "tiny" : bytes < 2 ** 16 ? "" : bytes < 2 ** 24 ? "medium" : "long";
    return `${size}${sized[1]}`;
  }
  // 値の終わりの空白は、DB が除く
  return /^(enum|set)\(/.test(text) ? text.replace(/ +'(?=[,)])/g, "'") : text;
}
