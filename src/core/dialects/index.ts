// モデルの database の値から、使う部品を選ぶ。
import type { Model } from "../model.ts";
import type { Dialect } from "./dialect.ts";
import { postgresql } from "./postgresql/index.ts";

const DIALECTS: Record<Model["database"], Dialect> = { postgresql };

export const dialectOf = (model: Pick<Model, "database">): Dialect => DIALECTS[model.database];

export const generateDdl = (model: Model) => dialectOf(model).generateDdl(model);
export const checkDesign = (model: Model) => dialectOf(model).checkDesign(model);
