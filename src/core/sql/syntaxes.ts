// DB ごとの、SELECT 文の読み方。
import { SQLITE_SYNTAX } from "./lexer.ts";
import type { QuerySyntax } from "./query.ts";

export const POSTGRESQL_QUERY: QuerySyntax = {
  names: '"',
  strings: "'",
  backslash: "prefixed",
  prefixes: /^[ebxn]$/i,
  dollar: true,
  nested: true,
  folds: true,
};

export const MYSQL_QUERY: QuerySyntax = {
  names: "`",
  strings: "'\"",
  backslash: "always",
  prefixes: /^[bxn]$/i,
  hash: true,
  spacedDash: true,
  executable: /^\/\*M?!/,
};

export const SQLITE_QUERY: QuerySyntax = {
  ...SQLITE_SYNTAX,
  prefixes: /^x$/i,
  terminators: /^(?:\/|go)$/i,
  recursiveWith: true,
};

export const BIGQUERY_QUERY: QuerySyntax = {
  names: "`",
  strings: "'\"",
  backslash: "always",
  prefixes: /^(?:r|b|rb|br)$/i,
  escapedNames: true,
  tripled: true,
  hash: true,
  dotted: true,
  fromFirst: true,
  wideSpace: true,
};
