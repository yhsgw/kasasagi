// モデルファイル(.kasasagi.json)の読み込み、検証、書き出し。
import {
  type Column,
  compare,
  DATABASES,
  type Domain,
  FORMAT,
  FORMAT_VERSION,
  formatVersionOf,
  type Index,
  isDatabase,
  type Model,
  type Relation,
  relationKey,
  type Table,
} from "./model.ts";
import { modelSchema } from "./schema.ts";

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
  if (isDatabase(database) && version !== formatVersionOf(database)) {
    throw new ModelFileError(
      `database が "${database}" のファイルでは、formatVersion に ${formatVersionOf(database)} を書いてください`,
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

  for (const n of Object.keys(model.layout))
    if (!columnsOf.has(n)) add("layout", `テーブル「${n}」がありません`);
  return issues;
}

// ---- 書き出し ----
// 同じ内容なら必ず同じ文字列になるよう、並び順と改行位置をここで決める。

const byName = <T extends { name: string }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => compare(a.name, b.name));

function inline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  if (typeof value === "object" && value !== null) {
    const fields = Object.entries(value).filter(([, v]) => v !== undefined);
    return `{ ${fields.map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(", ")} }`;
  }
  return JSON.stringify(value);
}

type Field = [key: string, rendered: string | undefined];

function block(fields: Field[], indent: string): string {
  const lines = fields
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${indent}  ${JSON.stringify(k)}: ${v}`);
  return `{\n${lines.join(",\n")}\n${indent}}`;
}

function list(items: readonly string[] | undefined, indent: string): string | undefined {
  if (!items || items.length === 0) return undefined;
  return `[\n${items.map((i) => `${indent}  ${i}`).join(",\n")}\n${indent}]`;
}

const text = (v: string | undefined): string | undefined => (v === undefined ? undefined : JSON.stringify(v));

const column = (c: Column) =>
  inline({
    name: c.name,
    logicalName: c.logicalName,
    type: c.type,
    domain: c.domain,
    notNull: c.notNull || undefined,
    default: c.default,
    identity: c.identity,
    comment: c.comment,
  });

const domain = (d: Domain) => inline({ name: d.name, type: d.type, comment: d.comment });

const index = (i: Index) =>
  inline({
    name: i.name,
    unique: i.unique || undefined,
    columns: i.columns.map((c) => ({ name: c.name, order: c.order === "desc" ? "desc" : undefined })),
  });

function table(t: Table): string {
  const at = "    ";
  return block(
    [
      ["name", text(t.name)],
      ["logicalName", text(t.logicalName)],
      ["comment", text(t.comment)],
      ["columns", list(t.columns.map(column), `${at}  `) ?? "[]"],
      ["primaryKey", t.primaryKey && inline({ name: t.primaryKey.name, columns: t.primaryKey.columns })],
      [
        "uniques",
        list(
          byName(t.uniques ?? []).map((u) => inline({ name: u.name, columns: u.columns })),
          `${at}  `,
        ),
      ],
      ["indexes", list(byName(t.indexes ?? []).map(index), `${at}  `)],
      ["partitionBy", text(t.partitionBy)],
      ["clusterBy", t.clusterBy && inline(t.clusterBy)],
    ],
    at,
  );
}

function relation(r: Relation): string {
  const action = (a: Relation["onDelete"]) => (a === "noAction" ? undefined : text(a));
  return block(
    [
      ["name", text(r.name)],
      ["parent", inline({ table: r.parent.table, columns: r.parent.columns })],
      ["child", inline({ table: r.child.table, columns: r.child.columns })],
      ["childCardinality", text(r.childCardinality)],
      ["onDelete", action(r.onDelete)],
      ["onUpdate", action(r.onUpdate)],
    ],
    "    ",
  );
}

export function serializeModel(model: Model): string {
  const relations = [...model.relations].sort(
    (a, b) => compare(a.name, b.name) || compare(a.child.table, b.child.table),
  );
  const layout = Object.entries(model.layout)
    .sort(([a], [b]) => compare(a, b))
    .map(([name, p]) => `${JSON.stringify(name)}: ${inline({ x: p.x, y: p.y })}`);
  const body = block(
    [
      ["format", text(model.format)],
      ["formatVersion", String(model.formatVersion)],
      ["name", text(model.name)],
      ["database", text(model.database)],
      ["schema", text(model.schema)],
      ["domains", list(byName(model.domains).map(domain), "  ")],
      ["tables", list(byName(model.tables).map(table), "  ") ?? "[]"],
      ["relations", list(relations.map(relation), "  ")],
      ["layout", layout.length > 0 ? `{\n    ${layout.join(",\n    ")}\n  }` : undefined],
    ],
    "",
  );
  return `${body}\n`;
}
