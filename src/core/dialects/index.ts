// モデルの database の値から、使う部品を選ぶ。
import type { Database, Model } from "../model.ts";
import { bigquery } from "./bigquery/index.ts";
import type { Dialect } from "./dialect.ts";
import { mariadb } from "./mariadb/index.ts";
import { mysql } from "./mysql/index.ts";
import { postgresql } from "./postgresql/index.ts";
import { sqlite } from "./sqlite/index.ts";

const DIALECTS: Record<Database, Dialect> = { postgresql, mysql, mariadb, sqlite, bigquery };

export const dialectOf = (model: { database: Database }): Dialect => DIALECTS[model.database];

export const generateDdl = (model: Model) => dialectOf(model).generateDdl(model);
export const checkDesign = (model: Model) => dialectOf(model).checkDesign(model);

/** DB の種類を選ぶところに出す名前 */
export function choiceLabel(database: Database): string {
  const { label, experimental } = DIALECTS[database];
  return experimental ? `${label}(試験的)` : label;
}
