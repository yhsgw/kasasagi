// 設計の誤りを、DDL を流す前に見つける。
import {
  type Column,
  compare,
  type Model,
  type Relation,
  relationKey,
  resolveType,
  type Table,
} from "../../model.ts";
import type { DesignIssue } from "../dialect.ts";
import { hasRequired, isReferable, relationTables } from "../keys.ts";
import { checkViews } from "../view-check.ts";
import { affinity, canonicalType, typeError, typeSurprise } from "./types.ts";

const MAX_COLUMNS = 2000;
/** Cloudflare D1 の上限 */
const MAX_COLUMNS_D1 = 100;

type Add = (severity: DesignIssue["severity"], message: string) => void;

const key = (name: string): string => name.toLowerCase();

export function checkDesign(model: Model): DesignIssue[] {
  const issues: DesignIssue[] = [];
  const tables = [...model.tables].sort((a, b) => compare(a.name, b.name));
  // テーブルとインデックスの名前は、DB の中で重複できない。大文字と小文字は区別されない
  const names = new Set<string>();
  const adder =
    (t: Table): Add =>
    (severity, message) =>
      issues.push({ severity, table: t.name, message: `${t.name}: ${message}` });
  const claim = (name: string, what: string, add: Add) => {
    if (/^sqlite_/i.test(name))
      add("error", `${what}「${name}」の名前は使えません。sqlite_ で始まる名前は予約されています`);
    if (names.has(key(name)))
      add("error", `${what}「${name}」の名前が、ほかのテーブルかインデックスと重複しています`);
    names.add(key(name));
  };
  for (const t of tables) claim(t.name, "テーブル", adder(t));
  for (const t of tables) {
    const add = adder(t);
    checkTable(model, t, add);
    for (const i of t.indexes ?? []) claim(i.name, "インデックス", add);
  }
  for (const r of model.relations) {
    checkRelation(model, r, (severity, message) =>
      issues.push({ severity, relation: relationKey(r), message: `${r.name}: ${message}` }),
    );
  }
  checkViews(model, issues, ({ view, add }) => {
    claim(view.name, "ビュー", add);
    if (view.columns.length > MAX_COLUMNS) add("error", `カラムが ${MAX_COLUMNS} 個を超えています`);
  });
  return issues.sort((a, b) => compare(a.severity, b.severity));
}

function checkTable(model: Model, t: Table, add: Add): void {
  if (t.columns.length === 0)
    add("error", "カラムがありません。SQLite では、カラムのないテーブルを作れません");
  else if (!t.primaryKey) add("warning", "主キーがありません");
  if (t.columns.length > MAX_COLUMNS) add("error", `カラムが ${MAX_COLUMNS} 個を超えています`);
  else if (t.columns.length > MAX_COLUMNS_D1) {
    add("warning", `カラムが ${MAX_COLUMNS_D1} 個を超えています。Cloudflare D1 では作れません`);
  }
  const columns = new Set<string>();
  for (const c of t.columns) {
    if (columns.has(key(c.name)))
      add("error", `カラム ${c.name} の名前が、大文字と小文字だけの違いで重複しています`);
    columns.add(key(c.name));
    checkColumn(model, t, c, (severity, message) => add(severity, `${c.name}: ${message}`));
  }
}

function checkColumn(model: Model, t: Table, c: Column, add: Add): void {
  const type = resolveType(model, c);
  const mistake = typeError(type);
  const surprise = typeSurprise(type);
  if (mistake) add("error", mistake);
  else if (surprise) add("warning", surprise);
  if (c.identity === undefined) return;
  if (canonicalType(type) !== "integer") add("error", "自動採番にできるのは、型が integer のカラムだけです");
  if (t.primaryKey?.columns.join("\n") !== c.name) {
    add("error", "自動採番にできるのは、1 つのカラムだけの主キーです");
  }
}

function checkRelation(model: Model, r: Relation, add: Add): void {
  const { parent, child } = relationTables(model, r);
  if (!parent || !child) return;
  if (!isReferable(parent, r.parent.columns)) {
    add(
      "error",
      `参照先の ${parent.name}(${r.parent.columns.join(", ")}) が、主キーでもユニークでもありません。テーブルは作れますが、行を追加できません`,
    );
  }
  r.parent.columns.forEach((name, i) => {
    const from = parent.columns.find((c) => c.name === name);
    const to = child.columns.find((c) => c.name === r.child.columns[i]);
    if (!from || !to) return;
    const [a, b] = [resolveType(model, from), resolveType(model, to)];
    if (affinity(a) !== affinity(b)) {
      add("warning", `${parent.name}.${name}(${a})と ${child.name}.${to.name}(${b})の型が違います`);
    }
  });
  if ([r.onDelete, r.onUpdate].includes("setNull") && hasRequired(child, r)) {
    add("warning", "SET NULL ですが、子のカラムが必須です。親を変えると失敗します");
  }
}
