// 設計の誤りを、DDL を流す前に見つける。上限と決まりは、公式の文書による。
import { type Message, message } from "../../../i18n/message.ts";
import { type Add, adder, type FoundIssue, placing, within } from "../../issue.ts";
import {
  type Column,
  compare,
  type Model,
  type Relation,
  relationKey,
  resolveType,
  type Table,
  type View,
  type ViewColumn,
} from "../../model.ts";
import { commentText } from "../comment.ts";
import { relationTables } from "../keys.ts";
import { checkViews } from "../view-check.ts";
import { MAX_CLUSTER } from "./limits.ts";
import { parsePartition } from "./partition.ts";
import { baseType, canBeKey, canCluster, typeError } from "./types.ts";
import { checkBigQueryView } from "./view-check.ts";

const MAX_COLUMNS = 10_000;
const MAX_COLUMN_NAME = 300;
const MAX_TABLE_NAME = 1024;
const MAX_COLUMN_DESCRIPTION = 1024;
const MAX_TABLE_DESCRIPTION = 16_384;
const MAX_KEY = 16;
const MAX_FOREIGN_KEYS = 64;

const TABLE_NAME = /^[\p{L}\p{M}\p{N}\p{Pc}\p{Pd}\p{Zs}]+$/u;
const COLUMN_NAME = /^[\p{L}\p{M}\p{N}\p{Pc}\p{Pd}\s&%=+:'<>#|]+$/u;
const COLUMN_PREFIX =
  /^(_TABLE_|_FILE_|_PARTITION|_ROW_TIMESTAMP|__ROOT__|_COLIDENTIFIER|_CHANGE_SEQUENCE_NUMBER|_CHANGE_TYPE|_CHANGE_TIMESTAMP)/i;

const key = (name: string): string => name.toLowerCase();
const typeOf = (model: Model, t: Table, name: string): string | undefined => {
  const column = t.columns.find((c) => key(c.name) === key(name));
  return column && baseType(resolveType(model, column));
};

export function checkDesign(model: Model): FoundIssue[] {
  const issues: FoundIssue[] = [];
  if (model.schema !== undefined && !/^[A-Za-z0-9_]{1,1024}$/.test(model.schema)) {
    adder(issues, {})("error", message("check.datasetName", { name: model.schema }));
  }
  for (const t of [...model.tables].sort((a, b) => compare(a.name, b.name))) {
    checkTable(model, t, adder(issues, { table: t.name }, t.name));
  }
  for (const r of model.relations) {
    checkRelation(model, r, adder(issues, { relation: relationKey(r) }, r.name));
  }
  checkViews(model, issues, (context) => {
    const { view, add } = context;
    checkTableName(view, message("term.view"), add);
    for (const c of view.columns) {
      checkColumnName(c, within(add, c.name));
    }
    checkBigQueryView(model, context);
  });
  return issues.sort((a, b) => compare(a.severity, b.severity));
}

function checkTable(model: Model, t: Table, add: Add): void {
  checkTableName(t, message("term.table"), add);
  if (t.columns.length === 0) add("error", message("check.noColumns"));
  if (t.columns.length > MAX_COLUMNS) add("error", message("check.tooManyColumns", { max: MAX_COLUMNS }));
  const names = new Set<string>();
  for (const [i, c] of t.columns.entries()) {
    if (names.has(key(c.name))) {
      placing(add)("error", message("check.columnCase", { column: c.name }), "columns", i, "name");
    }
    names.add(key(c.name));
    checkColumn(model, t, c, within(add, c.name));
  }
  checkPrimaryKey(model, t, add);
  checkStorage(model, t, add);
  if (t.uniques?.length) add("warning", message("check.noUniques"));
  if (t.indexes?.length) add("warning", message("check.noIndexes"));
  if (model.relations.filter((r) => r.child.table === t.name).length > MAX_FOREIGN_KEYS) {
    add("error", message("check.tooManyForeignKeys", { max: MAX_FOREIGN_KEYS }));
  }
}

function checkTableName(t: Table | View, kind: Message, add: Add): void {
  if (!TABLE_NAME.test(t.name)) add("error", message("check.bigqueryName", { kind }));
  if (new TextEncoder().encode(t.name).length > MAX_TABLE_NAME) {
    add("error", message("check.bigqueryLongName", { kind, max: MAX_TABLE_NAME }));
  }
  if ((commentText(t)?.length ?? 0) > MAX_TABLE_DESCRIPTION) {
    add("error", message("check.longComment", { max: MAX_TABLE_DESCRIPTION }));
  }
}

function checkColumnName(c: Column | ViewColumn, add: Add): void {
  if (!COLUMN_NAME.test(c.name)) add("error", message("check.columnCharacter"));
  if (COLUMN_PREFIX.test(c.name)) add("error", message("check.columnPrefix"));
  if (c.name.length > MAX_COLUMN_NAME)
    add("error", message("check.longColumnName", { max: MAX_COLUMN_NAME }));
  if ((commentText(c)?.length ?? 0) > MAX_COLUMN_DESCRIPTION) {
    add("error", message("check.longComment", { max: MAX_COLUMN_DESCRIPTION }));
  }
}

function checkColumn(model: Model, t: Table, c: Column, add: Add): void {
  checkColumnName(c, add);
  const type = resolveType(model, c);
  const mistake = typeError(type);
  if (mistake) add("error", mistake);
  const base = baseType(type);
  if (base === "ARRAY" && c.notNull && !t.primaryKey?.columns.includes(c.name)) {
    add("error", message("check.arrayRequired"));
  }
  if (c.identity === undefined) return;
  if (base !== undefined && base !== "INT64") add("error", message("check.identityInt64"));
  if (c.default !== undefined) add("error", message("check.identityNoDefault"));
}

function checkPrimaryKey(model: Model, t: Table, add: Add): void {
  if (!t.primaryKey) return;
  const { columns, name } = t.primaryKey;
  if (columns.length > MAX_KEY)
    placing(add)("error", message("check.keyTooMany", { max: MAX_KEY }), "primaryKey", "columns");
  if (name !== undefined)
    placing(add)("warning", message("check.keyNameDropped", { name }), "primaryKey", "name");
  for (const [i, c] of columns.entries()) {
    const base = typeOf(model, t, c);
    if (base !== undefined && !canBeKey(base))
      placing(within(add, c))("error", message("check.keyType", { type: base }), "primaryKey", "columns", i);
  }
}

function checkStorage(model: Model, t: Table, add: Add): void {
  if (t.partitionBy !== undefined) {
    const partition = parsePartition(t.partitionBy);
    const { column, types } = partition ?? {};
    const base = column === undefined ? undefined : typeOf(model, t, column);
    if (!partition) add("error", message("check.partitionForm", { expression: t.partitionBy }));
    else if (column !== undefined && !t.columns.some((c) => key(c.name) === key(column))) {
      add("error", message("check.partitionColumn", { column }));
    } else if (base !== undefined && !types?.includes(base)) {
      add("error", message("check.partitionType", { expression: t.partitionBy, types: types ?? [] }));
    }
  }
  if ((t.clusterBy?.length ?? 0) > MAX_CLUSTER) {
    add("error", message("check.clusterColumns", { max: MAX_CLUSTER }));
  }
  for (const [i, c] of (t.clusterBy ?? []).entries()) {
    const base = typeOf(model, t, c);
    if (base !== undefined && !canCluster(base))
      placing(within(add, c))("error", message("check.clusterType", { type: base }), "clusterBy", i);
  }
}

function checkRelation(model: Model, r: Relation, add: Add): void {
  const { parent, child } = relationTables(model, r);
  if (!parent || !child) return;
  const put = placing(add);
  if (parent === child) add("error", message("check.sameTable"));
  const wanted = [...r.parent.columns].sort().join("\n");
  if ([...(parent.primaryKey?.columns ?? [])].sort().join("\n") !== wanted) {
    add(
      "error",
      message("check.notPrimaryKey", { table: parent.name, columns: r.parent.columns.join(", ") }),
    );
  }
  r.parent.columns.forEach((name, i) => {
    const to = r.child.columns[i] ?? "";
    const [a, b] = [typeOf(model, parent, name), typeOf(model, child, to)];
    if (b !== undefined && !canBeKey(b))
      put(
        "error",
        message("check.foreignKeyType", { column: `${child.name}.${to}`, type: b }),
        ...["child", "columns", i],
      );
    else if (a !== undefined && b !== undefined && a !== b) {
      put(
        "error",
        message("check.typesDiffer", {
          parent: `${parent.name}.${name}`,
          parentType: a,
          child: `${child.name}.${to}`,
          childType: b,
        }),
        ...["child", "columns", i],
      );
    }
  });
  const ignored = (["onDelete", "onUpdate"] as const).find((f) => r[f] !== undefined && r[f] !== "noAction");
  if (ignored) {
    put("warning", message("check.noActions"), ignored);
  }
}
