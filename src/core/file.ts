// モデルファイル(.kasasagi.json)の読み込み、検証、書き出し。
import type * as z from "zod";
import { LANGUAGES } from "../i18n/languages.ts";
import { type Message, message, sentences, type Text, TextError } from "../i18n/message.ts";
import { type FoundFileIssue, integrityIssues } from "./integrity.ts";
import { issueCode } from "./issue-codes.ts";
import {
  jsonErrorPosition,
  type RepeatedProperty,
  repeatedProperties,
  type TextPosition,
  unreadablePosition,
} from "./json-position.ts";
import {
  DATABASES,
  FORMAT,
  FORMAT_VERSION,
  formatVersionOf,
  isDatabase,
  MATERIALIZED_ONLY,
  type Model,
  PLAIN_ONLY,
} from "./model.ts";
import { existing, type Path } from "./place.ts";
import { modelSchema, propertiesAt, ZOD_TEXTS } from "./schema.ts";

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
export interface ReadModel {
  model: Model;
  /** 省かれた項目を補う前の、書かれているとおりの内容 */
  raw: Raw;
  /** 書かれているとおりの文字。BOM も残す */
  text: string;
}
interface ReadOptions {
  /** 知っている版が DB の種類とビューの有無に合わないだけのとき、合う版として読む */
  fixVersion?: boolean;
}

/**
 * モデルのファイルを読む。画面でもコマンドでも、必ずここを通す。
 * 文字に直すと元のバイトが失われ、JSON として読むと重複した項目の片方が失われる。
 * 黙って失わないよう、どちらも読めないファイルとして断る
 */
export function readModelFile(content: Uint8Array, options?: ReadOptions): ReadModel {
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(content);
  const position = unreadablePosition(content, text);
  if (position) {
    throw new ModelFileError(message("file.notUtf8", { ...position }), { position, raw: rawIfModel(text) });
  }
  return { ...readText(text, options), text };
}

/** 自分で作った文字を読む。ファイルを読むときは、readModelFile を使う */
export const parseModel = (text: string): Model => readText(text).model;

function readText(given: string, options?: ReadOptions): { model: Model; raw: Raw } {
  const { text, raw } = readRaw(given);
  const issues = repeatedProperties(text).map((r) => repeatedIssue(r, raw));
  if (issues.length > 0) throw new ModelFileError(message("file.repeated"), { issues, raw });
  return { model: modelIn(raw, options), raw };
}

/** 外側も重複していると、JSON Pointer と名前では、どちらの中のことか決まらないので、行と桁だけで示す */
const repeatedIssue = ({ path, position, unclear }: RepeatedProperty, raw: unknown): FoundFileIssue => ({
  path: describePath(unclear ? undefined : raw, path),
  message: message("file.duplicateProperty", { ...position }),
  code: "duplicateProperty",
  position,
  ...(unclear ? {} : { place: path }),
});

function rawIfModel(text: string): Raw | undefined {
  try {
    return readRaw(text).raw;
  } catch {
    return undefined;
  }
}

/** モデルのファイルだと分かるところまで読む。text は、BOM を除いたもの */
function readRaw(given: string): { text: string; raw: Raw } {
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

function modelIn(raw: Raw, { fixVersion = false }: ReadOptions = {}): Model {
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
  return (first ?? []).map((issue, i) => {
    const text =
      issue.code === "custom"
        ? (issue.params?.found as Message)
        : { each: Object.fromEntries(found.map(([l, issues]) => [l, issues[i]?.message ?? ""])) };
    const allowed =
      issue.code === "unrecognized_keys"
        ? allowedAt(raw, schema, issue.path as (string | number)[])
        : undefined;
    return {
      path: describePath(raw, issue.path),
      message: allowed ? sentences(text, message("file.allowed", { names: allowed })) : text,
      ...shapePlace(raw, issue),
      ...(allowed && { allowed }),
    };
  });
}

/** そこで使える項目の名前。DB の種類が書かれていなければ、決められない */
function allowedAt(raw: unknown, schema: ReturnType<typeof modelSchema>, path: Path): string[] | undefined {
  if ((raw as Raw).database === undefined) return undefined;
  const names = propertiesAt(schema, path);
  if (path[0] !== "views" || path.length !== 2) return names;
  // 形の定義は、普通のビューとマテリアライズドビューで同じ。片方だけで使える項目は、もう片方では断るので出さない
  const view = (raw as { views: Raw[] }).views[path[1] as number];
  const materialized = view?.materialized === true && names?.includes("materialized");
  const unusable: readonly string[] = materialized ? PLAIN_ONLY : MATERIALIZED_ONLY;
  return names?.filter((name) => !unusable.includes(name));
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
