// モデルファイル(.kasasagi.json)の読み込み、検証、書き出し。
import type * as z from "zod";
import { LANGUAGES } from "../i18n/languages.ts";
import { type Message, message, type Text, TextError } from "../i18n/message.ts";
import { type FoundFileIssue, integrityIssues } from "./integrity.ts";
import { issueCode } from "./issue-codes.ts";
import { jsonErrorPosition, type TextPosition } from "./json-position.ts";
import { DATABASES, FORMAT, FORMAT_VERSION, formatVersionOf, isDatabase, type Model } from "./model.ts";
import { existing } from "./place.ts";
import { modelSchema, ZOD_TEXTS } from "./schema.ts";

export { type FileIssue, integrityIssues } from "./integrity.ts";
export { serializeModel } from "./serialize.ts";

export class ModelFileError extends TextError {
  override name = "ModelFileError";
  readonly issues: FoundFileIssue[];
  /** 読んだ JSON。モデルのファイルだと分かるときだけ入る */
  readonly raw?: unknown;
  /** JSON か UTF-8 として読めないときの、その場所。JSON のときは、text に中身の一部が入るので、コマンドの結果には reasonOf の文を使う */
  readonly position?: TextPosition;
  constructor(
    text: Text,
    { issues = [], ...more }: { issues?: FoundFileIssue[]; raw?: unknown; position?: TextPosition } = {},
  ) {
    super(text);
    this.issues = issues;
    Object.assign(this, more);
  }
}

type Raw = Record<string, unknown>;
export const parseModel = (text: string): Model => readModelText(text).model;

/** raw は、省かれた項目を補う前の、書かれているとおりの内容 */
export function readModelText(given: string): { model: Model; raw: unknown } {
  const { raw } = readRaw(given);
  return { model: modelIn(raw), raw };
}

/** モデルのファイルだと分かるところまで読む。text は、BOM を除いたもの */
export function readRaw(given: string): { text: string; raw: Raw } {
  const text = given.charCodeAt(0) === 0xfeff ? given.slice(1) : given;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    const position = jsonErrorPosition(text);
    throw new ModelFileError(message("file.notJson", { reason: (e as Error).message }), { position });
  }
  if (typeof raw !== "object" || raw === null || (raw as Raw).format !== FORMAT) {
    throw new ModelFileError(message("file.notModel", { format: FORMAT }));
  }
  return { text, raw: raw as Raw };
}

/** fixVersion なら、知っている版が DB の種類とビューの有無に合わないだけのとき、合う版として読む */
export function modelIn(raw: Raw, { fixVersion = false } = {}): Model {
  const version = raw.formatVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new ModelFileError(message("file.badVersion"), { raw });
  }
  if (version > FORMAT_VERSION) {
    const text = message("file.newVersion", { version: String(version), known: FORMAT_VERSION });
    throw new ModelFileError(text, { raw });
  }
  const { database, views } = raw;
  const hasViews = Array.isArray(views) && views.length > 0;
  if (isDatabase(database) && version !== formatVersionOf(database, hasViews)) {
    const wanted = { database, version: formatVersionOf(database, hasViews) };
    if (fixVersion) return validateModel({ ...raw, formatVersion: wanted.version });
    throw new ModelFileError(message(hasViews ? "file.wrongVersionViews" : "file.wrongVersion", wanted), {
      raw,
    });
  }
  return validateModel(raw);
}

/** 形と参照の両方を検証する。問題があれば ModelFileError を投げる */
export function validateModel(raw: unknown): Model {
  const database = typeof raw === "object" && raw !== null ? (raw as Raw).database : undefined;
  if (database !== undefined && !isDatabase(database)) {
    const known = DATABASES.map((d) => `"${d}"`);
    const text = message("file.databases", { databases: known });
    const issues = [{ path: "database", message: text, code: issueCode(text), place: ["database"] }];
    throw new ModelFileError(message("file.invalid"), { issues, raw });
  }
  const schema = modelSchema(database ?? "postgresql");
  const result = schema.safeParse(raw);
  if (!result.success)
    throw new ModelFileError(message("file.invalid"), { issues: shapeIssues(raw, schema), raw });
  const issues = integrityIssues(result.data);
  if (issues.length > 0) throw new ModelFileError(message("file.invalid"), { issues, raw });
  return result.data;
}

/** 形の誤り。zod の文は、言語ごとに読み直して、全部の言語で持つ */
function shapeIssues(raw: unknown, schema: ReturnType<typeof modelSchema>): FoundFileIssue[] {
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
    ...shapePlace(raw, issue),
  }));
}

/** 知らない項目が 1 つなら、その項目を指す。いくつもあれば、それらを含むところを指す */
function shapePlace(raw: unknown, issue: z.core.$ZodIssue): Pick<FoundFileIssue, "code" | "place"> {
  const place = issue.path as (string | number)[];
  if (issue.code === "custom") return { code: issueCode(issue.params?.found as Message), place };
  if (issue.code === "unrecognized_keys") {
    return { code: "unknownProperty", place: issue.keys.length === 1 ? [...place, ...issue.keys] : place };
  }
  if (issue.code === "too_big" && place.at(-1) === "clusterBy") {
    return { code: "tooManyClusteringColumns", place };
  }
  return { code: existing(raw, place).length < place.length ? "missingProperty" : "invalidValue", place };
}

export function describePath(raw: unknown, path: readonly PropertyKey[]): Text {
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
