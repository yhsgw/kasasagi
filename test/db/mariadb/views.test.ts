import { MARIADB_TARGET } from "../mysql/target.ts";
import { testViews } from "../mysql/view-suite.ts";

testViews(MARIADB_TARGET);
