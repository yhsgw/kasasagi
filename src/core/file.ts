// モデルファイル(.kasasagi.json)の読み込み、検証、書き出し。
import { LANGUAGES } from "../i18n/languages.ts";
import { type Message, message, type Text, TextError } from "../i18n/message.ts";
import { type FileIssue, integrityIssues } from "./integrity.ts";
import { DATABASES, FORMAT, FORMAT_VERSION, formatVersionOf, isDatabase, type Model } from "./model.ts";
import { modelSchema, ZOD_TEXTS } from "./schema.ts";

export { type FileIssue, integrityIssues } from "./integrity.ts";
export { serializeModel } from "./serialize.ts";

export class ModelFileError extends TextError {
  override name = "ModelFileError";
  readonly issues: FileIssue[];
  constructor(text: Text, issues: FileIssue[] = []) {
    super(text);
    this.issues = issues;
  }
}

type Raw = Record<string, unknown>;
export function parseModel(text: string): Model {
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    throw new ModelFileError(message("file.notJson", { reason: (e as Error).message }));
  }
  if (typeof raw !== "object" || raw === null || (raw as Raw).format !== FORMAT) {
    throw new ModelFileError(message("file.notModel", { format: FORMAT }));
  }
  const version = (raw as Raw).formatVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new ModelFileError(message("file.badVersion"));
  }
  if (version > FORMAT_VERSION) {
    throw new ModelFileError(message("file.newVersion", { version: String(version), known: FORMAT_VERSION }));
  }
  const { database } = raw as Raw;
  const { views } = raw as Raw;
  const hasViews = Array.isArray(views) && views.length > 0;
  if (isDatabase(database) && version !== formatVersionOf(database, hasViews)) {
    const wanted = { database, version: formatVersionOf(database, hasViews) };
    throw new ModelFileError(message(hasViews ? "file.wrongVersionViews" : "file.wrongVersion", wanted));
  }
  return validateModel(raw);
}

/** 形と参照の両方を検証する。問題があれば ModelFileError を投げる */
export function validateModel(raw: unknown): Model {
  const database = typeof raw === "object" && raw !== null ? (raw as Raw).database : undefined;
  if (database !== undefined && !isDatabase(database)) {
    const known = DATABASES.map((d) => `"${d}"`);
    throw new ModelFileError(message("file.invalid"), [
      { path: "database", message: message("file.databases", { databases: known }) },
    ]);
  }
  const schema = modelSchema(database ?? "postgresql");
  const result = schema.safeParse(raw);
  if (!result.success) throw new ModelFileError(message("file.invalid"), shapeIssues(raw, schema));
  const issues = integrityIssues(result.data);
  if (issues.length > 0) throw new ModelFileError(message("file.invalid"), issues);
  return result.data;
}

/** 形の誤り。zod の文は、言語ごとに読み直して、全部の言語で持つ */
function shapeIssues(raw: unknown, schema: ReturnType<typeof modelSchema>): FileIssue[] {
  const found = LANGUAGES.map(
    (l) => [l, schema.safeParse(raw, { error: ZOD_TEXTS[l] }).error?.issues ?? []] as const,
  );
  const [[, first] = []] = found;
  return (first ?? []).map((issue, i) => ({
    path: describePath(raw, issue.path),
    message:
      issue.code === "custom"
        ? (issue.params?.found as Message)
        : { each: Object.fromEntries(found.map(([l, issues]) => [l, issues[i]?.message ?? ""])) },
  }));
}

function describePath(raw: unknown, path: readonly PropertyKey[]): Text {
  let out = "";
  let at: unknown = raw;
  for (const key of path) {
    at = typeof at === "object" && at !== null ? (at as Record<PropertyKey, unknown>)[key] : undefined;
    out += typeof key === "number" ? `[${key}]` : `${out ? "." : ""}${String(key)}`;
    const name = typeof key === "number" ? (at as { name?: unknown } | undefined)?.name : undefined;
    if (typeof name === "string") out += `(${name})`;
  }
  return out || message("at.whole");
}
