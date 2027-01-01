// モデルを、別の DB のモデルに変換する。元のモデルは変えない。
// 変換だけで移行が終わることはないので、直したものと直せなかったものを、必ず一緒に返す。
import { message, sentences, type Text, translator } from "../../i18n/message.ts";
import { dialectOf, findIssues } from "../dialects/index.ts";
import { isPlainDefault } from "../dialects/mysql/ddl.ts";
import { placed } from "../issue.ts";
import {
  type Column,
  compare,
  type Database,
  emptyModel,
  freeName,
  type Index,
  itemsOf,
  type Model,
  type Relation,
  relationKey,
  resolveType,
  type Table,
  type Unique,
} from "../model.ts";
import { convertDefault } from "./defaults.ts";
import { isMysqlFamily, isSibling } from "./family.ts";
import { defaultProblem } from "./functions.ts";
import { type Common, leaveType, readType, writeType } from "./types.ts";
import { addAutomaticUniques } from "./uniques.ts";
import { convertViews } from "./views.ts";

export interface ConversionNote {
  /** fixed は直したもの、check は確認が必要なもの、stuck は直せないもの、dropped は落としたもの */
  status: "fixed" | "check" | "stuck" | "dropped";
  /** orders.id のような場所 */
  target: Text;
  message: Text;
}

export interface Conversion {
  model: Model;
  notes: ConversionNote[];
}

export type Note = (status: ConversionNote["status"], target: Text, message: Text) => void;

/** カラムを指す鍵。名前に点が入っていても、別のものと重ならない */
const columnKey = (table: string, column: string): string => JSON.stringify([table, column]);

export function convertModel(source: Model, to: Database): Conversion {
  const notes: ConversionNote[] = [];
  const note: Note = (status, target, text) => notes.push({ status, target, message: text });
  if (source.schema !== undefined && source.schema !== "public") {
    const noun = dialectOf(source).schema?.noun ?? message("field.schema");
    note("dropped", source.schema, message("conversion.schemaName", { noun }));
  }
  const keyed = keyColumns(source);
  const domains = source.domains.map((d) => {
    const users = source.tables.flatMap((t) =>
      t.columns.filter((c) => c.domain === d.name).map((c) => place(t, c)),
    );
    const isKey = users.some((u) => keyed.has(u));
    return {
      ...d,
      type: convertType(
        d.type,
        source.database,
        to,
        isKey,
        message("conversion.domain", { name: d.name }),
        note,
      ),
    };
  });
  const names = nameKeeper(source, to, note);
  /** 型を直せなかったカラム */
  const stuck = new Set<string>();
  const tables = source.tables.map((t) => convertTable(source, t, to, keyed, names, note, stuck));
  const relations = convertRelations(source, to, note);
  const draft: Model = {
    ...emptyModel(source.name, to),
    domains,
    tables,
    views: convertViews(source, to, note, (type) => {
      if (isSibling(source.database, to) && dialectOf({ database: to }).typeError(type) === undefined)
        return type;
      const common = readType(type, source.database);
      return common && writeType(common, to, false)?.type;
    }),
    relations,
    layout: source.layout,
  };
  const model = addAutomaticUniques(source, draft, note);
  addProblems(model, notes, stuck);
  return { model, notes: inOrder(notes) };
}

/** 同じ内容のものを続ける。並びは、出す言語によらず同じにする */
function inOrder(notes: ConversionNote[]): ConversionNote[] {
  const { say } = translator("ja");
  return notes
    .map((note) => ({ note, message: say(note.message), target: say(note.target) }))
    .sort((a, b) => compare(a.message, b.message) || compare(a.target, b.target))
    .map(({ note }) => note);
}

const place = (t: Pick<Table, "name">, c: Pick<Column, "name">): string => `${t.name}.${c.name}`;

/** キー、索引、外部キーに使うカラム */
function keyColumns(model: Model): Set<string> {
  const found = new Set<string>();
  const add = (table: string, names: readonly string[]) => {
    for (const name of names) found.add(place({ name: table }, { name }));
  };
  for (const t of model.tables) {
    add(t.name, t.primaryKey?.columns ?? []);
    for (const u of t.uniques ?? []) add(t.name, u.columns);
    for (const i of t.indexes ?? [])
      add(
        t.name,
        i.columns.map((c) => c.name),
      );
  }
  for (const r of model.relations) {
    add(r.parent.table, r.parent.columns);
    add(r.child.table, r.child.columns);
  }
  return found;
}

function convertType(
  type: string,
  from: Database,
  to: Database,
  keyed: boolean,
  target: Text,
  note: Note,
): string {
  // MySQL と MariaDB の間では、両方にある型をそのまま使う
  if (isSibling(from, to) && dialectOf({ database: to }).typeError(type) === undefined) return type;
  const common = readType(type, from);
  const written = common && writeType(common, to, keyed);
  if (!written) {
    const left = leaveType(type, to);
    note(
      "stuck",
      target,
      left === type
        ? message("conversion.noType", { type })
        : message("conversion.noTypeLeft", { type, left }),
    );
    return left;
  }
  const change =
    written.type === type
      ? message("conversion.type", { type })
      : message("conversion.typeChanged", { type, next: written.type });
  if (written.check) note("check", target, sentences(change, written.check));
  else if (written.type !== type) note("fixed", target, change);
  return written.type;
}

function convertTable(
  source: Model,
  t: Table,
  to: Database,
  keyed: ReadonlySet<string>,
  names: KeepName,
  note: Note,
  stuck: Set<string>,
): Table {
  const { noIndexes, storage } = dialectOf({ database: to });
  const { partitionBy, clusterBy, uniques, indexes, ...rest } = t;
  const drop = <T extends Unique | Index>(kind: NamedKind, items: T[] | undefined): T[] | undefined => {
    if (!noIndexes) return items?.map((i) => ({ ...i, name: names(kind, t.name, i.name) }));
    for (const i of items ?? []) note("dropped", `${t.name}.${i.name}`, message(kind));
    return undefined;
  };
  const table: Table = {
    ...rest,
    columns: t.columns.map((c) => convertColumn(source, t, c, to, keyed.has(place(t, c)), note, stuck)),
    uniques: drop("term.uniques", uniques),
    indexes: drop("term.indexes", indexes),
    ...(storage ? { partitionBy, clusterBy } : {}),
  };
  if (!storage && partitionBy !== undefined)
    note("dropped", t.name, message("conversion.partition", { value: partitionBy }));
  if (!storage && clusterBy !== undefined)
    note("dropped", t.name, message("conversion.cluster", { value: clusterBy.join(", ") }));
  // MySQL、MariaDB、BigQuery の主キーには、名前を付けられない
  if (t.primaryKey?.name !== undefined && (isMysqlFamily(to) || to === "bigquery")) {
    note("dropped", t.name, message("conversion.keyName", { name: t.primaryKey.name }));
    table.primaryKey = { columns: t.primaryKey.columns };
  }
  return table;
}

function convertColumn(
  source: Model,
  t: Table,
  c: Column,
  to: Database,
  keyed: boolean,
  note: Note,
  stuck: Set<string>,
): Column {
  const from = source.database;
  const target = place(t, c);
  const original = resolveType(source, c);
  const common = readType(original, from);
  const next: Column = { ...c };
  if (c.type !== undefined) {
    const noteType: Note = (status, ...rest) => {
      if (status === "stuck") stuck.add(columnKey(t.name, c.name));
      note(status, ...rest);
    };
    next.type = convertType(c.type, from, to, keyed, target, noteType);
  }

  next.identity = convertIdentity(source, t, c, common, to, note);
  // SQLite で自動採番を落としても、必須は残す
  const required = to === "sqlite" && isAlwaysRequired(from, c, common);
  if (next.identity !== undefined || required) next.notNull = true;
  if (c.default !== undefined && !(isSibling(from, to) && isPlainDefault(c.default))) {
    const changed = convertDefault(c.default, common, from, to);
    if (changed === undefined) {
      const problem = defaultProblem(c.default, from, to);
      const left = message("conversion.defaultLeft", { value: c.default });
      note(problem ? "stuck" : "check", target, problem ? sentences(left, problem) : left);
    } else if (changed !== c.default)
      note("fixed", target, message("conversion.defaultChanged", { value: c.default, next: changed }));
    next.default = changed ?? c.default;
  }
  if (to === "bigquery" && common?.kind === "array" && c.notNull) {
    note("dropped", target, message("conversion.arrayRequired"));
    next.notNull = undefined;
  }
  return next;
}

const isSerial = (type: Common | undefined): boolean => type?.kind === "integer" && type.serial === true;

/**
 * 設計に書かなくても、DB が NOT NULL にするカラムか。PostgreSQL、MySQL、MariaDB の serial と自動採番が当たる。
 * BigQuery の自動採番は、NULL が入らないとは言い切れないので、含めない。
 */
const isAlwaysRequired = (from: Database, c: Column, type: Common | undefined): boolean =>
  (from === "postgresql" || isMysqlFamily(from)) && (c.identity !== undefined || isSerial(type));

function convertIdentity(
  source: Model,
  t: Table,
  c: Column,
  common: Common | undefined,
  to: Database,
  note: Note,
): Column["identity"] {
  if (isSibling(source.database, to)) return c.identity;
  const target = place(t, c);
  const only = t.primaryKey?.columns.length === 1 && t.primaryKey.columns[0] === c.name;
  let identity = c.identity ?? (isSerial(common) ? "byDefault" : undefined);
  if (identity === undefined) {
    // SQLite では、integer だけの主キーに、指定がなくても番号が入る
    const child = source.relations.some((r) => r.child.table === t.name && r.child.columns.includes(c.name));
    const numbered = source.database === "sqlite" && only && /^integer$/i.test(resolveType(source, c));
    if (!numbered || child || c.default !== undefined) return undefined;
    note("check", target, message("conversion.identityAdded"));
    identity = "byDefault";
  }
  if (to === "sqlite" && !only) {
    note("dropped", target, message("conversion.identityDropped"));
    return undefined;
  }
  const allowed = dialectOf({ database: to }).identities.map(([value]) => value);
  if (allowed.includes(identity)) return identity;
  note("fixed", target, message("conversion.identityByDefault"));
  return allowed[0];
}

type NamedKind = "term.uniques" | "term.indexes";
type KeepName = (kind: NamedKind, table: string, name: string) => string;

/** 制約と索引の名前が重複するときに、別の名前にする */
function nameKeeper(source: Model, to: Database, note: Note): KeepName {
  const shared = dialectOf({ database: to }).indexScope === "schema";
  // PostgreSQL のほかは、大文字と小文字だけが違う名前も、同じとみなす
  const key = (name: string) => (to === "postgresql" ? name : name.toLowerCase());
  const primary = source.tables.map((t) => t.primaryKey?.name ?? `${t.name}_pkey`);
  const global = new Set(shared ? [...itemsOf(source).map((t) => t.name), ...primary].map(key) : []);
  const perTable = new Map(source.tables.map((t) => [t.name, new Set<string>()]));
  return (kind, table, name) => {
    const used = shared ? global : (perTable.get(table) ?? global);
    let next = name;
    if (used.has(key(name))) {
      next = freeName(`${table}_${name}`, []);
      for (let n = 2; used.has(key(next)); n++) next = `${table}_${name}_${n}`;
      note(
        "fixed",
        `${table}.${name}`,
        message(kind === "term.indexes" ? "conversion.duplicateIndex" : "conversion.duplicateUnique", {
          name: next,
        }),
      );
    }
    used.add(key(next));
    return next;
  };
}

function convertRelations(source: Model, to: Database, note: Note): Relation[] {
  const dialect = dialectOf({ database: to });
  // MySQL と、12.1 より前の MariaDB では、外部キーの名前がデータベースの中で重複できない
  const used = new Set<string>();
  return source.relations.map((r) => {
    const target = `${r.child.table}.${r.name}`;
    const next: Relation = { ...r };
    if (isMysqlFamily(to)) {
      const key = (n: string) => n.toLowerCase();
      if (used.has(key(r.name))) {
        next.name = `${r.child.table}_${r.name}`;
        for (let n = 2; used.has(key(next.name)); n++) next.name = `${r.child.table}_${r.name}_${n}`;
        note("fixed", target, message("conversion.duplicateForeignKey", { name: next.name }));
      }
      used.add(key(next.name));
    }
    for (const field of ["onDelete", "onUpdate"] as const) {
      const action = r[field];
      if (action === undefined || action === "noAction" || dialect[field].includes(action)) continue;
      note("dropped", target, message(`conversion.${field}`, { action }));
      next[field] = undefined;
    }
    return next;
  });
}

/** 変換した先で失敗する設計を、直せないものとして加える */
function addProblems(model: Model, notes: ConversionNote[], stuck: ReadonlySet<string>): void {
  const relations = new Map(model.relations.map((r) => [relationKey(r), `${r.child.table}.${r.name}`]));
  for (const { severity, table, relation, path, text } of findIssues(model)) {
    if (severity !== "error") continue;
    const [first, ...rest] = path;
    // 型を直せなかったカラムは、もう示している
    if (first !== undefined && rest[0] !== undefined && stuck.has(columnKey(first, rest[0]))) continue;
    const target = table ?? relations.get(relation ?? "") ?? model.name;
    notes.push({ status: "stuck", target, message: placed(rest, text) });
  }
}
