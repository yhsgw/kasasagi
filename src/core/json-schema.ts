import * as z from "zod";
import { DATABASES } from "./model.ts";
import { modelSchema } from "./schema.ts";

/** 参照切れや名前の重複など、JSON Schema で表せない条件は含まない */
export function jsonSchemaText(): string {
  const oneOf = DATABASES.map((database) => {
    const { $schema: _, ...schema } = z.toJSONSchema(modelSchema(database), { io: "input" });
    return schema;
  });
  const title = "kasasagi モデルファイル(.kasasagi.json)";
  const $schema = "https://json-schema.org/draft/2020-12/schema";
  return `${JSON.stringify({ $schema, title, oneOf }, null, 2)}\n`;
}
