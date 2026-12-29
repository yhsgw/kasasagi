import * as z from "zod";
import { DATABASES } from "./model.ts";
import { modelSchema } from "./schema.ts";

const TITLES = {
  ja: "kasasagi モデルファイル(.kasasagi.json)",
  en: "kasasagi model file (.kasasagi.json)",
};
export type SchemaLanguage = keyof typeof TITLES;

/** 言語ごとの置き場所。日本語のファイルは、言語を選べるようになる前からの名前のまま */
export const JSON_SCHEMA_PATHS: Readonly<Record<SchemaLanguage, string>> = {
  ja: "schema/kasasagi.schema.json",
  en: "schema/kasasagi.en.schema.json",
};

/** 言語で変わるのは、説明とタイトルだけ。参照切れや名前の重複など、JSON Schema で表せない条件は含まない */
export function jsonSchemaText(language: SchemaLanguage): string {
  const oneOf = DATABASES.map((database) => {
    const { $schema: _, ...schema } = z.toJSONSchema(modelSchema(database), { io: "input" });
    return schema;
  });
  const $schema = "https://json-schema.org/draft/2020-12/schema";
  // 説明は、schema.ts の text で、言語ごとの組にしてある
  const described = JSON.parse(JSON.stringify(oneOf), (key, value) =>
    key === "description" && typeof value === "string" ? JSON.parse(value)[language] : value,
  );
  return `${JSON.stringify({ $schema, title: TITLES[language], oneOf: described }, null, 2)}\n`;
}
