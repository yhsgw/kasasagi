// モデルファイル(.kasasagi.json)の読み込み、検証、書き出し。
import { type FileIssue, integrityIssues } from "./integrity.ts";
import { DATABASES, FORMAT, FORMAT_VERSION, formatVersionOf, isDatabase, type Model } from "./model.ts";
import { modelSchema } from "./schema.ts";

export { type FileIssue, integrityIssues } from "./integrity.ts";
export { serializeModel } from "./serialize.ts";

export class ModelFileError extends Error {
  readonly issues: FileIssue[];
  constructor(message: string, issues: FileIssue[] = []) {
    super(message);
    this.name = "ModelFileError";
    this.issues = issues;
  }
}

type Raw = Record<string, unknown>;
export function parseModel(text: string): Model {
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    throw new ModelFileError(`JSON として読めません: ${(e as Error).message}`);
  }
  if (typeof raw !== "object" || raw === null || (raw as Raw).format !== FORMAT) {
    throw new ModelFileError(`kasasagi のファイルではありません("format": "${FORMAT}" がありません)`);
  }
  const version = (raw as Raw).formatVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new ModelFileError("formatVersion は 1 以上の整数で書いてください");
  }
  if (version > FORMAT_VERSION) {
    throw new ModelFileError(
      `このファイルは新しい形式(バージョン ${version})です。このツールが扱えるのは ${FORMAT_VERSION} までです。ツールを更新してください`,
    );
  }
  const { database } = raw as Raw;
  const { views } = raw as Raw;
  const hasViews = Array.isArray(views) && views.length > 0;
  if (isDatabase(database) && version !== formatVersionOf(database, hasViews)) {
    throw new ModelFileError(
      `database が "${database}" ${hasViews ? "で、ビューのある" : "の"}ファイルでは、formatVersion に ${formatVersionOf(database, hasViews)} を書いてください`,
    );
  }
  return validateModel(raw);
}

/** 形と参照の両方を検証する。問題があれば ModelFileError を投げる */
export function validateModel(raw: unknown): Model {
  const database = typeof raw === "object" && raw !== null ? (raw as Raw).database : undefined;
  if (database !== undefined && !isDatabase(database)) {
    const known = DATABASES.map((d) => `"${d}"`).join("、");
    throw new ModelFileError("ファイルの内容に誤りがあります", [
      { path: "database", message: `対応している値は ${known} です` },
    ]);
  }
  const result = modelSchema(database ?? "postgresql").safeParse(raw);
  if (!result.success) {
    throw new ModelFileError(
      "ファイルの内容に誤りがあります",
      result.error.issues.map((i) => ({ path: describePath(raw, i.path), message: i.message })),
    );
  }
  const issues = integrityIssues(result.data);
  if (issues.length > 0) throw new ModelFileError("ファイルの内容に誤りがあります", issues);
  return result.data;
}

function describePath(raw: unknown, path: readonly PropertyKey[]): string {
  let out = "";
  let at: unknown = raw;
  for (const key of path) {
    at = typeof at === "object" && at !== null ? (at as Record<PropertyKey, unknown>)[key] : undefined;
    out += typeof key === "number" ? `[${key}]` : `${out ? "." : ""}${String(key)}`;
    const name = typeof key === "number" ? (at as { name?: unknown } | undefined)?.name : undefined;
    if (typeof name === "string") out += `(${name})`;
  }
  return out || "(全体)";
}
