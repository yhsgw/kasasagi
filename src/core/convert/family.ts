// 書き方の多くが同じ DB の組。
import type { Database } from "../model.ts";

/** MySQL と、そこから分かれた MariaDB */
export const isMysqlFamily = (database: Database): database is "mysql" | "mariadb" =>
  database === "mysql" || database === "mariadb";

/** 片方からもう片方への変換か。型やデフォルトの多くを、書き換えずに使える */
export const isSibling = (from: Database, to: Database): boolean =>
  from !== to && isMysqlFamily(from) && isMysqlFamily(to);
