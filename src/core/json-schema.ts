import * as z from "zod";
import { ModelSchema } from "./schema.ts";

/** 参照切れや名前の重複など、JSON Schema で表せない条件は含まない */
export function jsonSchemaText(): string {
  const schema = z.toJSONSchema(ModelSchema, { io: "input" });
  return `${JSON.stringify({ title: "kasasagi モデルファイル(.kasasagi.json)バージョン 1", ...schema }, null, 2)}\n`;
}
