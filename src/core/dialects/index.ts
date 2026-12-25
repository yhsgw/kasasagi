// モデルの database の値から、使う部品を選ぶ。
import type { Database, Model } from "../model.ts";
import type { Dialect } from "./dialect.ts";
import { mysql } from "./mysql/index.ts";
import { postgresql } from "./postgresql/index.ts";
import { sqlite } from "./sqlite/index.ts";

const DIALECTS: Record<Database, Dialect> = { postgresql, mysql, sqlite };

export const dialectOf = (model: { database: Database }): Dialect => DIALECTS[model.database];

export const generateDdl = (model: Model) => dialectOf(model).generateDdl(model);
export const checkDesign = (model: Model) => dialectOf(model).checkDesign(model);
