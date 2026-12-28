// 設計の誤りを、DDL を流す前に見つける。
import { type Message, message } from "../../../i18n/message.ts";
import { type Add, adder, type FoundIssue, within } from "../../issue.ts";
import {
  type Column,
  compare,
  type Model,
  type Relation,
  relationKey,
  resolveType,
  type Table,
} from "../../model.ts";
import { hasRequired, isReferable, relationTables } from "../keys.ts";
import { checkViews } from "../view-check.ts";
import { affinity, canonicalType, typeError, typeSurprise } from "./types.ts";

const MAX_COLUMNS = 2000;
/** Cloudflare D1 の上限 */
const MAX_COLUMNS_D1 = 100;

const key = (name: string): string => name.toLowerCase();

export function checkDesign(model: Model): FoundIssue[] {
  const issues: FoundIssue[] = [];
  const tables = [...model.tables].sort((a, b) => compare(a.name, b.name));
  // テーブルとインデックスの名前は、DB の中で重複できない。大文字と小文字は区別されない
  const names = new Set<string>();
  const adderOf = (t: Table) => adder(issues, { table: t.name }, t.name);
  const claim = (name: string, kind: Message, add: Add) => {
    if (/^sqlite_/i.test(name)) add("error", message("check.sqliteReserved", { kind, name }));
    if (names.has(key(name))) add("error", message("check.sqliteDuplicate", { kind, name }));
    names.add(key(name));
  };
  for (const t of tables) claim(t.name, message("term.table"), adderOf(t));
  for (const t of tables) {
    const add = adderOf(t);
    checkTable(model, t, add);
    for (const i of t.indexes ?? []) claim(i.name, message("term.index"), add);
  }
  for (const r of model.relations) {
    checkRelation(model, r, adder(issues, { relation: relationKey(r) }, r.name));
  }
  checkViews(model, issues, ({ view, add }) => {
    claim(view.name, message("term.view"), add);
    if (view.columns.length > MAX_COLUMNS)
      add("error", message("check.tooManyColumns", { max: MAX_COLUMNS }));
  });
  return issues.sort((a, b) => compare(a.severity, b.severity));
}

function checkTable(model: Model, t: Table, add: Add): void {
  if (t.columns.length === 0) add("error", message("check.noColumnsRefused", { product: "SQLite" }));
  else if (!t.primaryKey) add("warning", message("check.noPrimaryKey"));
  if (t.columns.length > MAX_COLUMNS) add("error", message("check.tooManyColumns", { max: MAX_COLUMNS }));
  else if (t.columns.length > MAX_COLUMNS_D1) {
    add("warning", message("check.tooManyColumnsD1", { max: MAX_COLUMNS_D1 }));
  }
  const columns = new Set<string>();
  for (const c of t.columns) {
    if (columns.has(key(c.name))) add("error", message("check.columnCase", { column: c.name }));
    columns.add(key(c.name));
    checkColumn(model, t, c, within(add, c.name));
  }
}

function checkColumn(model: Model, t: Table, c: Column, add: Add): void {
  const type = resolveType(model, c);
  const mistake = typeError(type);
  const surprise = typeSurprise(type);
  if (mistake) add("error", mistake);
  else if (surprise) add("warning", surprise);
  if (c.identity === undefined) return;
  if (canonicalType(type) !== "integer") add("error", message("check.identitySqliteType"));
  if (t.primaryKey?.columns.join("\n") !== c.name) {
    add("error", message("check.identitySqliteKey"));
  }
}

function checkRelation(model: Model, r: Relation, add: Add): void {
  const { parent, child } = relationTables(model, r);
  if (!parent || !child) return;
  if (!isReferable(parent, r.parent.columns)) {
    add("error", message("check.notKeySqlite", { table: parent.name, columns: r.parent.columns.join(", ") }));
  }
  r.parent.columns.forEach((name, i) => {
    const from = parent.columns.find((c) => c.name === name);
    const to = child.columns.find((c) => c.name === r.child.columns[i]);
    if (!from || !to) return;
    const [a, b] = [resolveType(model, from), resolveType(model, to)];
    if (affinity(a) !== affinity(b)) {
      add(
        "warning",
        message("check.typesDiffer", {
          parent: `${parent.name}.${name}`,
          parentType: a,
          child: `${child.name}.${to.name}`,
          childType: b,
        }),
      );
    }
  });
  if ([r.onDelete, r.onUpdate].includes("setNull") && hasRequired(child, r)) {
    add("warning", message("check.setNullRequiredSqlite"));
  }
}
