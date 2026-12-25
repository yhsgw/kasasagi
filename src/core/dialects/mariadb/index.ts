import { familyDialect } from "../mysql/index.ts";
import { MARIADB } from "./product.ts";
import { QUERY } from "./query.ts";

export const mariadb = familyDialect(MARIADB, { query: QUERY, client: "mariadb" }, ["uuid", "inet6"]);
