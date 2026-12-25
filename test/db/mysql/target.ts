// MySQL と MariaDB で同じテストを動かすための、違うところの組。
import { MARIADB_SOURCE } from "../../../src/core/dialects/mariadb/catalog.ts";
import { MYSQL_SOURCE, type Source } from "../../../src/core/dialects/mysql/catalog.ts";
import type { Model } from "../../../src/core/model.ts";
import * as mariadb from "../../mariadb-samples.ts";
import * as mysql from "../../mysql-samples.ts";
import { UNSUPPORTED as MARIADB_UNSUPPORTED } from "../mariadb/unsupported.ts";
import { HOSTS, MARIADB_HOSTS } from "./server.ts";
import { UNSUPPORTED } from "./unsupported.ts";

export interface Target {
  source: Source;
  hosts: readonly string[];
  convert(model: Model): Model;
  tricky(schema?: string): Model;
  rejected: [string, Partial<Model>][];
  accepted: [string, Partial<Model>][];
  /** 取り込めないものを、ひととおり含む定義 */
  unsupported: string;
}

export const MYSQL_TARGET: Target = {
  source: MYSQL_SOURCE,
  hosts: HOSTS,
  convert: mysql.forMysql,
  tricky: mysql.trickyMysql,
  rejected: mysql.REJECTED,
  accepted: mysql.ACCEPTED,
  unsupported: UNSUPPORTED,
};

export const MARIADB_TARGET: Target = {
  source: MARIADB_SOURCE,
  hosts: MARIADB_HOSTS,
  convert: mariadb.forMariadb,
  tricky: mariadb.trickyMariadb,
  rejected: mariadb.REJECTED,
  accepted: mariadb.ACCEPTED,
  unsupported: MARIADB_UNSUPPORTED,
};
