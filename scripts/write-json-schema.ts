// 他のツール向けに、保存形式の JSON Schema を、日本語と英語で書き出す。
import { writeFileSync } from "node:fs";
import { JSON_SCHEMA_PATHS, jsonSchemaText, type SchemaLanguage } from "../src/core/json-schema.ts";

for (const [language, path] of Object.entries(JSON_SCHEMA_PATHS))
  writeFileSync(path, jsonSchemaText(language as SchemaLanguage));
