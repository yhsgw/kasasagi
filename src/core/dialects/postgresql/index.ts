import type { Dialect } from "../dialect.ts";
import { checkDesign, typeError } from "./check.ts";
import { generateDdl } from "./ddl.ts";
import { referenceType } from "./types.ts";

export const postgresql: Dialect = {
  label: "PostgreSQL",
  generateDdl,
  checkDesign,
  typeError,
  referenceType,
};
