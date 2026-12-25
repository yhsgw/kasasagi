// 他のツール向けに、保存形式の JSON Schema を書き出す。
import { writeFileSync } from "node:fs";
import { jsonSchemaText } from "../src/core/json-schema.ts";

writeFileSync("schema/kasasagi.schema.json", jsonSchemaText());
