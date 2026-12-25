// モデルファイル(.kasasagi.json)の読み込み、検証、書き出し。
import {
  DATABASES,
  FORMAT,
  FORMAT_VERSION,
  formatVersionOf,
  isDatabase,
  type Model,
  relationKey,
  type View,
} from "./model.ts";
import { modelSchema } from "./schema.ts";

export { serializeModel } from "./serialize.ts";

export interface FileIssue {
  /** 問題のある場所。例: tables[3](orders).columns[0] */
  path: string;
  message: string;
}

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

function duplicates(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const n of names) (seen.has(n) ? dup : seen).add(n);
  return [...dup];
}

/** 名前の重複と、存在しない相手への参照を調べる */
export function integrityIssues(model: Model): FileIssue[] {
  const issues: FileIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  const domains = new Set(model.domains.map((d) => d.name));
  const columnsOf = new Map(model.tables.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));

  for (const n of duplicates(model.domains.map((d) => d.name)))
    add("domains", `型ドメイン「${n}」が重複しています`);
  for (const n of duplicates(model.tables.map((t) => t.name)))
    add("tables", `テーブル「${n}」が重複しています`);

  for (const t of model.tables) {
    const known = columnsOf.get(t.name) as Set<string>;
    const checkColumns = (path: string, names: readonly string[]) => {
      for (const n of names) if (!known.has(n)) add(path, `カラム「${n}」がありません`);
      for (const n of duplicates(names)) add(path, `カラム「${n}」を 2 回以上指定しています`);
    };
    for (const n of duplicates(t.columns.map((c) => c.name))) add(t.name, `カラム「${n}」が重複しています`);
    for (const c of t.columns) {
      const path = `${t.name}.${c.name}`;
      if ((c.type === undefined) === (c.domain === undefined)) {
        add(path, "type と domain は、どちらか一方だけを書いてください");
      }
      if (c.domain !== undefined && !domains.has(c.domain))
        add(path, `型ドメイン「${c.domain}」がありません`);
    }
    if (t.primaryKey) checkColumns(`${t.name} の主キー`, t.primaryKey.columns);
    if (t.clusterBy) checkColumns(`${t.name} の clusterBy`, t.clusterBy);
    for (const u of t.uniques ?? []) checkColumns(`${t.name} のユニーク制約 ${u.name}`, u.columns);
    for (const i of t.indexes ?? []) {
      checkColumns(
        `${t.name} のインデックス ${i.name}`,
        i.columns.map((c) => c.name),
      );
    }
  }

  const names = new Set(columnsOf.keys());
  for (const v of model.views) {
    if (names.has(v.name)) add("views", `ビュー「${v.name}」と同じ名前の、テーブルかビューがあります`);
    names.add(v.name);
    checkView(v, add);
  }

  const relationKeys = new Set<string>();
  for (const r of model.relations) {
    const path = `リレーション ${r.name}`;
    const key = relationKey(r);
    if (relationKeys.has(key)) add(path, `テーブル「${r.child.table}」に同じ名前のリレーションがあります`);
    relationKeys.add(key);
    for (const end of [r.parent, r.child]) {
      const known = columnsOf.get(end.table);
      if (!known) {
        add(path, `テーブル「${end.table}」がありません`);
        continue;
      }
      for (const n of end.columns) if (!known.has(n)) add(path, `カラム「${end.table}.${n}」がありません`);
      for (const n of duplicates(end.columns))
        add(path, `カラム「${end.table}.${n}」を 2 回以上指定しています`);
    }
    if (r.parent.columns.length !== r.child.columns.length) add(path, "親と子のカラム数が違います");
  }

  for (const n of Object.keys(model.layout)) if (!names.has(n)) add("layout", `テーブル「${n}」がありません`);
  return issues;
}

/** マテリアライズドビューだけの指定と、普通のビューだけの指定 */
const MATERIALIZED_ONLY = [
  "indexes",
  "noData",
  "partitionBy",
  "clusterBy",
  "autoRefresh",
  "refreshMinutes",
  "stalenessMinutes",
  "nonIncremental",
] as const;
const PLAIN_ONLY = ["security", "checkOption"] as const;

function checkView(v: View, add: (path: string, message: string) => void): void {
  const known = new Set(v.columns.map((c) => c.name));
  for (const n of duplicates(v.columns.map((c) => c.name))) add(v.name, `カラム「${n}」が重複しています`);
  const wrong = v.materialized ? PLAIN_ONLY : MATERIALIZED_ONLY;
  for (const field of wrong) {
    if (v[field] === undefined) continue;
    add(v.name, `${field} は、${v.materialized ? "普通のビュー" : "マテリアライズドビュー"}だけに書けます`);
  }
  const checkColumns = (path: string, names: readonly string[]) => {
    for (const n of names) if (!known.has(n)) add(path, `カラム「${n}」がありません`);
    for (const n of duplicates(names)) add(path, `カラム「${n}」を 2 回以上指定しています`);
  };
  if (v.clusterBy) checkColumns(`${v.name} の clusterBy`, v.clusterBy);
  for (const i of v.indexes ?? []) {
    checkColumns(
      `${v.name} のインデックス ${i.name}`,
      i.columns.map((c) => c.name),
    );
  }
}
