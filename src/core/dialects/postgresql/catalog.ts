// PostgreSQL のカタログから読んだ内容を、モデルに変換する。DB への接続は含まない。

import { validateModel } from "../../file.ts";
import {
  type Column,
  type Domain,
  emptyModel,
  type Index,
  type Model,
  nameProblemOf,
  type ReferentialAction,
  type Relation,
  type Table,
  type Unique,
} from "../../model.ts";
import { parseComment } from "../comment.ts";
import type { Skipped } from "../dialect.ts";
import { atMostOne } from "../keys.ts";
import { type Detail, type NoteCode, type Skip, skipInto } from "../notes.ts";
import { type DefinedView, viewsFrom } from "../view-definition.ts";
import { defaultPrimaryKeyName } from "./check.ts";
import { canonicalType, typeProblem } from "./types.ts";

export interface CatalogTable {
  oid: number;
  name: string;
  kind: string;
  isPartition: boolean;
  inherits: boolean;
  unlogged: boolean;
  rowSecurity: boolean;
  storage: boolean;
  comment: string | null;
}

export interface CatalogColumn {
  table: number;
  number: number;
  name: string;
  type: string;
  notNull: boolean;
  identity: string;
  generated: string;
  default: string | null;
  comment: string | null;
  collated: boolean;
  /** 型が DOMAIN のときだけ入る */
  domain: { name: string; type: string; notNull: boolean; default: string | null; checked: boolean } | null;
}

export interface CatalogSequence {
  table: number;
  column: number;
  /** この採番を使うデフォルト式。serial かどうかの判定に使う */
  nextval: string;
  customized: boolean;
}

export interface CatalogConstraint {
  table: number;
  name: string;
  type: string;
  columns: number[];
  definition: string;
  refTable: number;
  refSchema: string | null;
  refName: string | null;
  refColumns: number[] | null;
  onDelete: string;
  onUpdate: string;
  /** モデルで表せない指定 */
  extras: Extra[];
}

export interface CatalogIndex {
  table: number;
  name: string;
  method: string;
  unique: boolean;
  columns: number[];
  options: number[];
  definition: string;
  hasExpression: boolean;
  partial: boolean;
  defaultOperators: boolean;
  extras: Extra[];
}

export interface CatalogView {
  oid: number;
  name: string;
  materialized: boolean;
  /** 取り込むスキーマの名前を省いた SELECT 文 */
  definition: string;
  comment: string | null;
  /** WITH (…) の指定。名前=値 */
  options: string[] | null;
  /** 中身が入っているか。普通のビューでは、いつも真 */
  populated: boolean;
  accessMethod: string;
  /** モデルで表せない指定。accessMethod は、既定でないもの */
  extras: (Extra | "accessMethod")[];
}

export interface CatalogOther {
  code: NoteCode;
  name: string;
  /** 付いているテーブルかビュー。付かないものは null */
  table: string | null;
}

/** 知らせるだけの定義 */
export interface CatalogTold extends CatalogOther {
  detail: string;
}

export interface Catalog {
  schema: string;
  tables: CatalogTable[];
  columns: CatalogColumn[];
  sequences: CatalogSequence[];
  constraints: CatalogConstraint[];
  indexes: CatalogIndex[];
  views: CatalogView[];
  others: CatalogOther[];
  /** 知らせるだけの定義。調べていなければ省く */
  told?: CatalogTold[];
  /** DB に断られて、調べられなかった種類 */
  unread?: NoteCode[];
}

/** 問い合わせが返す、モデルで表せない指定と、その説明 */
export const EXTRAS = {
  deferrable: "DEFERRABLE",
  matchFull: "MATCH FULL",
  notValid: "NOT VALID",
  notEnforced: "NOT ENFORCED",
  period: { code: "periodOption" },
  deleteColumns: { code: "deleteColumns" },
  include: "INCLUDE",
  nullsNotDistinct: "NULLS NOT DISTINCT",
  nullsOrder: "NULLS FIRST / LAST",
  constraintComment: { code: "constraintComment" },
  indexComment: { code: "indexComment" },
  invalid: { code: "invalidIndex" },
  storage: { code: "storageOption" },
  tablespace: { code: "tablespace" },
  columnStorage: { code: "columnStorage" },
} as const satisfies Record<string, Detail>;
export type Extra = keyof typeof EXTRAS;

const ACTIONS: Record<string, ReferentialAction | undefined> = {
  r: "restrict",
  c: "cascade",
  n: "setNull",
  d: "setDefault",
};

const SERIALS = new Map([
  ["smallint", "smallserial"],
  ["integer", "serial"],
  ["bigint", "bigserial"],
]);

export function modelFromCatalog(
  name: string,
  catalog: Catalog,
): { model: Model; skipped: Skipped[]; unsure?: NoteCode[] } {
  const skipped: Skipped[] = [];
  const skip = skipInto(skipped);

  const columnsOf = Map.groupBy(catalog.columns, (c) => c.table);
  const sequences = new Map(catalog.sequences.map((s) => [`${s.table}.${s.column}`, s]));
  const domains = new Map<string, Domain>();
  const tables = new Map<number, Table>();

  for (const t of catalog.tables) {
    if (t.isPartition) {
      skip("partition", t.name, { code: "onlyParentTable" });
      continue;
    }
    const columns = columnsOf.get(t.oid) ?? [];
    const problem = [t.name, ...columns.map((c) => c.name)].map(nameProblemOf).find((p) => p !== undefined);
    const badType = columns.find(
      (c) => typeProblem(c.domain?.type ?? c.type) || (c.domain && nameProblemOf(c.domain.name)),
    );
    if (problem || badType) {
      const column = badType?.name ?? "";
      skip("table", t.name, problem ? { code: "badName", problem } : { code: "badType", column });
      continue;
    }
    if (t.kind === "p") skip("partitioning", t.name, { code: "plainTable" }, t.name);
    if (t.inherits) skip("inheritance", t.name, { code: "inheritedColumns" }, t.name);
    if (t.unlogged) skip("tableOption", t.name, "UNLOGGED", t.name);
    if (t.rowSecurity) skip("tableOption", t.name, { code: "rowSecurity" }, t.name);
    if (t.storage) skip("tableOption", t.name, { code: "storageOption" }, t.name);
    tables.set(t.oid, {
      name: t.name,
      ...parseComment(t.comment),
      columns: columns.map((c) =>
        convertColumn(t.name, c, sequences.get(`${t.oid}.${c.number}`), domains, skip),
      ),
    });
  }

  const columnNames = (table: number, numbers: readonly number[]): string[] => {
    const byNumber = new Map(columnsOf.get(table)?.map((c) => [c.number, c.name]));
    return numbers.map((n) => byNumber.get(n) ?? "");
  };

  for (const c of catalog.constraints) {
    const table = tables.get(c.table);
    if (!table) continue;
    const label = `${table.name}.${c.name}`;
    if (c.type === "c") skip("check", label, c.definition, table.name);
    else if (c.type === "x") skip("exclusion", label, c.definition, table.name);
    else if (c.type === "t") skip("constraintTrigger", label, c.definition, table.name);
    if (c.type !== "p" && c.type !== "u") continue;
    if (nameProblemOf(c.name)) {
      skip("constraint", label, { code: "badName" }, table.name);
      continue;
    }
    for (const extra of c.extras) skip("constraintOption", label, EXTRAS[extra], table.name);
    const columns = columnNames(c.table, c.columns);
    if (c.type === "p") {
      const isDefault = c.name === defaultPrimaryKeyName(table.name);
      table.primaryKey = { ...(isDefault ? {} : { name: c.name }), columns };
    } else {
      const unique: Unique = { name: c.name, columns };
      table.uniques = [...(table.uniques ?? []), unique];
    }
  }

  const views = new Map(catalog.views.map((v) => [v.oid, convertView(v, columnsOf.get(v.oid) ?? [], skip)]));

  for (const i of catalog.indexes) {
    const table = tables.get(i.table) ?? views.get(i.table);
    if (!table) continue;
    const reason = unsupportedIndex(i);
    if (reason !== undefined) {
      skip("index", i.name, reason, table.name);
      continue;
    }
    for (const extra of i.extras) skip("indexOption", i.name, EXTRAS[extra], table.name);
    const index: Index = {
      name: i.name,
      ...(i.unique ? { unique: true } : {}),
      columns: columnNames(i.table, i.columns).map((name, at) => ({
        name,
        ...(((i.options[at] ?? 0) & 1) === 1 ? { order: "desc" as const } : {}),
      })),
    };
    table.indexes = [...(table.indexes ?? []), index];
  }

  // 多重度の判定にユニーク制約と索引を使うので、外部キーは最後に変換する
  const relations: Relation[] = [];
  for (const c of catalog.constraints) {
    const child = tables.get(c.table);
    if (c.type !== "f" || !child) continue;
    const label = `${child.name}.${c.name}`;
    const parent = tables.get(c.refTable);
    if (!parent || nameProblemOf(c.name)) {
      const target = `${c.refSchema}.${c.refName}`;
      const reason: Detail = parent ? { code: "badName" } : { code: "parentMissing", parent: target };
      skip("foreignKey", label, reason, child.name);
      continue;
    }
    for (const extra of c.extras) skip("constraintOption", label, EXTRAS[extra], child.name);
    const columns = columnNames(c.table, c.columns);
    const [onDelete, onUpdate] = [ACTIONS[c.onDelete], ACTIONS[c.onUpdate]];
    relations.push({
      name: c.name,
      parent: { table: parent.name, columns: columnNames(c.refTable, c.refColumns ?? []) },
      child: { table: child.name, columns },
      childCardinality: atMostOne(child, columns) ? "0..1" : "0..n",
      ...(onDelete ? { onDelete } : {}),
      ...(onUpdate ? { onUpdate } : {}),
    });
  }

  for (const o of catalog.others) skip(o.code, o.name, "", o.table ?? undefined);
  // 図に入らなかったインデックスは、作る文の全体を知らせてある
  const indexes = new Set(
    [...tables.values(), ...views.values()].flatMap((t) => t.indexes?.map((i) => i.name) ?? []),
  );
  for (const o of catalog.told ?? [])
    if (o.code !== "indexCollation" || indexes.has(o.name))
      skip(o.code, o.name, o.detail, o.table ?? undefined);
  const unsure = catalog.unread ?? [];
  for (const code of unsure) skip("notChecked", code, { code: "queryFailed" });

  const model = validateModel({
    ...emptyModel(name),
    schema: catalog.schema,
    domains: [...domains.values()],
    tables: [...tables.values()],
    views: viewsFrom("postgresql", [...views.values()], skip),
    relations,
  });
  return { model, skipped, ...(unsure.length > 0 ? { unsure } : {}) };
}

const isOn = (value: string): boolean => /^(t(rue)?|on|y(es)?|1)$/i.test(value);

function convertView(v: CatalogView, columns: readonly CatalogColumn[], skip: Skip): DefinedView {
  const code = v.materialized ? "materializedViewOption" : "viewOption";
  const view: DefinedView = {
    name: v.name,
    comment: v.comment,
    sql: v.definition.replace(/;\s*$/, ""),
    columns: columns.map((c) => ({
      name: c.name,
      type: canonicalType(c.domain?.type ?? c.type),
      comment: c.comment,
    })),
    ...(v.materialized ? { materialized: true } : {}),
    ...(v.populated ? {} : { noData: true }),
  };
  for (const option of v.options ?? []) {
    const at = option.indexOf("=");
    const [name, value] = [option.slice(0, at), option.slice(at + 1)];
    if (name === "security_invoker") {
      if (isOn(value)) view.security = "invoker";
    } else if (name === "check_option" && (value === "local" || value === "cascaded")) {
      view.checkOption = value;
    } else skip(code, v.name, option, v.name);
  }
  for (const extra of v.extras) {
    if (extra !== "accessMethod") skip(code, v.name, EXTRAS[extra], v.name);
    else skip(code, v.name, { code: "accessMethod", method: v.accessMethod }, v.name);
  }
  for (const c of columns) {
    if (c.default !== null) skip("viewOption", `${v.name}.${c.name}`, `DEFAULT ${c.default}`, v.name);
  }
  return view;
}

function convertColumn(
  table: string,
  c: CatalogColumn,
  sequence: CatalogSequence | undefined,
  domains: Map<string, Domain>,
  skip: Skip,
): Column {
  const label = `${table}.${c.name}`;
  let type = canonicalType(c.type);
  let expression = c.default ?? undefined;

  if (c.generated !== "") {
    skip("generated", label, `GENERATED ALWAYS AS (${expression ?? ""})`, table);
    expression = undefined;
  }
  const serial = SERIALS.get(type);
  if (serial && sequence && c.identity === "" && expression === sequence.nextval) {
    type = serial;
    expression = undefined;
  }
  if (sequence?.customized) skip("identityOption", label, { code: "identitySettings" }, table);
  if (c.collated) skip("collation", label, { code: "collationDropped" }, table);

  if (c.domain) {
    const { domain } = c;
    if (!domains.has(domain.name)) {
      domains.set(domain.name, { name: domain.name, type: canonicalType(domain.type) });
      const lost = [
        domain.checked ? "CHECK" : "",
        domain.notNull ? "NOT NULL" : "",
        domain.default === null ? "" : `DEFAULT ${domain.default}`,
      ].filter((s) => s !== "");
      skip("domain", domain.name, { code: "domainExpanded", lost });
    }
  }

  return {
    name: c.name,
    ...parseComment(c.comment),
    ...(c.domain ? { domain: c.domain.name } : { type }),
    ...(c.notNull ? { notNull: true } : {}),
    ...(expression === undefined ? {} : { default: expression }),
    ...(c.identity === "a" ? { identity: "always" as const } : {}),
    ...(c.identity === "d" ? { identity: "byDefault" as const } : {}),
  };
}

/** モデルで表せないインデックスなら、その理由。条件や式を落とすと意味が変わるので、全体を取り込まない */
function unsupportedIndex(i: CatalogIndex): Detail | undefined {
  const { definition, method } = i;
  if (i.hasExpression) return { code: "expressionIndex", definition };
  if (i.partial) return { code: "partialIndex", definition };
  if (method !== "btree") return { code: "indexMethod", method, definition };
  if (!i.defaultOperators) return { code: "operatorClass", definition };
  if (nameProblemOf(i.name)) return { code: "badIndexName", definition };
  return undefined;
}
