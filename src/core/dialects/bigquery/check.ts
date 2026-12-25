// 設計の誤りを、DDL を流す前に見つける。上限と決まりは、公式の文書による。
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
import type { DesignIssue } from "../dialect.ts";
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

type Add = (severity: DesignIssue["severity"], message: string) => void;

const key = (name: string): string => name.toLowerCase();
const typeOf = (model: Model, t: Table, name: string): string | undefined => {
  const column = t.columns.find((c) => key(c.name) === key(name));
  return column && baseType(resolveType(model, column));
};

export function checkDesign(model: Model): DesignIssue[] {
  const issues: DesignIssue[] = [];
  if (model.schema !== undefined && !/^[A-Za-z0-9_]{1,1024}$/.test(model.schema)) {
    issues.push({
      severity: "error",
      message: `データセット「${model.schema}」の名前は使えません。英数字と _ だけで書いてください`,
    });
  }
  for (const t of [...model.tables].sort((a, b) => compare(a.name, b.name))) {
    checkTable(model, t, (severity, message) =>
      issues.push({ severity, table: t.name, message: `${t.name}: ${message}` }),
    );
  }
  for (const r of model.relations) {
    checkRelation(model, r, (severity, message) =>
      issues.push({ severity, relation: relationKey(r), message: `${r.name}: ${message}` }),
    );
  }
  checkViews(model, issues, (context) => {
    const { view, add } = context;
    checkTableName(view, "ビュー", add);
    for (const c of view.columns) {
      checkColumnName(c, (severity, message) => add(severity, `${c.name}: ${message}`));
    }
    checkBigQueryView(model, context);
  });
  return issues.sort((a, b) => compare(a.severity, b.severity));
}

function checkTable(model: Model, t: Table, add: Add): void {
  checkTableName(t, "テーブル", add);
  if (t.columns.length === 0) add("error", "カラムがありません");
  if (t.columns.length > MAX_COLUMNS) add("error", `カラムが ${MAX_COLUMNS} 個を超えています`);
  const names = new Set<string>();
  for (const c of t.columns) {
    if (names.has(key(c.name))) {
      add("error", `カラム ${c.name} の名前が、大文字と小文字だけの違いで重複しています`);
    }
    names.add(key(c.name));
    checkColumn(model, t, c, (severity, message) => add(severity, `${c.name}: ${message}`));
  }
  checkPrimaryKey(model, t, add);
  checkStorage(model, t, add);
  if (t.uniques?.length) add("warning", "BigQuery にはユニーク制約がないので、DDL に含めません");
  if (t.indexes?.length) add("warning", "BigQuery には通常のインデックスがないので、DDL に含めません");
  if (model.relations.filter((r) => r.child.table === t.name).length > MAX_FOREIGN_KEYS) {
    add("error", `外部キーが ${MAX_FOREIGN_KEYS} 本を超えています`);
  }
}

function checkTableName(t: Table | View, what: string, add: Add): void {
  if (!TABLE_NAME.test(t.name)) add("error", `${what}の名前に使えるのは、文字、数字、空白、_、- だけです`);
  if (new TextEncoder().encode(t.name).length > MAX_TABLE_NAME) {
    add("error", `${what}の名前が ${MAX_TABLE_NAME} バイトを超えています`);
  }
  if ((commentText(t)?.length ?? 0) > MAX_TABLE_DESCRIPTION) {
    add("error", `論理名とコメントが、合わせて ${MAX_TABLE_DESCRIPTION} 文字を超えています`);
  }
}

function checkColumnName(c: Column | ViewColumn, add: Add): void {
  if (!COLUMN_NAME.test(c.name)) add("error", "カラムの名前に、使えない記号があります");
  if (COLUMN_PREFIX.test(c.name)) add("error", "カラムの名前のはじめが、BigQuery が内部で使うものと同じです");
  if (c.name.length > MAX_COLUMN_NAME) add("error", `カラムの名前が ${MAX_COLUMN_NAME} 文字を超えています`);
  if ((commentText(c)?.length ?? 0) > MAX_COLUMN_DESCRIPTION) {
    add("error", `論理名とコメントが、合わせて ${MAX_COLUMN_DESCRIPTION} 文字を超えています`);
  }
}

function checkColumn(model: Model, t: Table, c: Column, add: Add): void {
  checkColumnName(c, add);
  const type = resolveType(model, c);
  const mistake = typeError(type);
  if (mistake) add("error", mistake);
  const base = baseType(type);
  if (base === "ARRAY" && c.notNull && !t.primaryKey?.columns.includes(c.name)) {
    add("error", "ARRAY のカラムは、必須にできません。値がないときは、空の配列になります");
  }
  if (c.identity === undefined) return;
  if (base !== undefined && base !== "INT64")
    add("error", "自動採番にできるのは、型が INT64 のカラムだけです");
  if (c.default !== undefined) add("error", "自動採番のカラムに、デフォルト値は付けられません");
}

function checkPrimaryKey(model: Model, t: Table, add: Add): void {
  if (!t.primaryKey) return;
  const { columns, name } = t.primaryKey;
  if (columns.length > MAX_KEY) add("error", `主キーのカラムが ${MAX_KEY} 個を超えています`);
  if (name !== undefined) add("warning", `主キーには名前を付けられないので、${name} は DDL に含めません`);
  for (const c of columns) {
    const base = typeOf(model, t, c);
    if (base !== undefined && !canBeKey(base)) add("error", `${c}: 型 ${base} は、主キーに使えません`);
  }
}

function checkStorage(model: Model, t: Table, add: Add): void {
  if (t.partitionBy !== undefined) {
    const partition = parsePartition(t.partitionBy);
    const { column, types } = partition ?? {};
    const base = column === undefined ? undefined : typeOf(model, t, column);
    if (!partition) add("error", `パーティションの式 ${t.partitionBy} は、BigQuery で使える形ではありません`);
    else if (column !== undefined && !t.columns.some((c) => key(c.name) === key(column))) {
      add("error", `パーティションの式にあるカラム ${column} がありません`);
    } else if (base !== undefined && !types?.includes(base)) {
      add("error", `パーティションの式 ${t.partitionBy} に使えるのは、${types?.join("、")} のカラムだけです`);
    }
  }
  if ((t.clusterBy?.length ?? 0) > MAX_CLUSTER) {
    add("error", `クラスタリングのカラムが ${MAX_CLUSTER} 個を超えています`);
  }
  for (const c of t.clusterBy ?? []) {
    const base = typeOf(model, t, c);
    if (base !== undefined && !canCluster(base))
      add("error", `${c}: 型 ${base} は、クラスタリングに使えません`);
  }
}

function checkRelation(model: Model, r: Relation, add: Add): void {
  const { parent, child } = relationTables(model, r);
  if (!parent || !child) return;
  if (parent === child) add("error", "同じテーブルを参照する外部キーは作れません");
  const wanted = [...r.parent.columns].sort().join("\n");
  if ([...(parent.primaryKey?.columns ?? [])].sort().join("\n") !== wanted) {
    add("error", `参照先の ${parent.name}(${r.parent.columns.join(", ")}) が、主キーではありません`);
  }
  r.parent.columns.forEach((name, i) => {
    const to = r.child.columns[i] ?? "";
    const [a, b] = [typeOf(model, parent, name), typeOf(model, child, to)];
    if (b !== undefined && !canBeKey(b))
      add("error", `${child.name}.${to}: 型 ${b} は、外部キーに使えません`);
    else if (a !== undefined && b !== undefined && a !== b) {
      add("error", `${parent.name}.${name}(${a})と ${child.name}.${to}(${b})の型が違います`);
    }
  });
  if ([r.onDelete, r.onUpdate].some((a) => a !== undefined && a !== "noAction")) {
    add("warning", "BigQuery には、親を変えたときの動作がないので、DDL に含めません");
  }
}
