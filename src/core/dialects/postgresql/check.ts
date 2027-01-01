// 設計の誤りを、DDL を流す前に見つける。
import { type Message, message } from "../../../i18n/message.ts";
import { type AddWithId, adder, type FoundIssue, within } from "../../issue.ts";
import {
  type Column,
  compare,
  type Model,
  parentCardinality,
  type Relation,
  relationKey,
  resolveType,
  type Table,
} from "../../model.ts";
import type { Path } from "../../place.ts";
import { orderViews, viewSources } from "../../views.ts";
import { actionField } from "../keys.ts";
import { checkUpdatable, checkViews, type ViewContext } from "../view-check.ts";
import {
  canonicalType,
  comparable,
  findTypeMistake,
  isBuiltin,
  isInteger,
  isSerial,
  isWiderNumber,
  referenceType,
  typeMistake,
} from "./types.ts";

/** PostgreSQL の識別子の上限(バイト)。超えた分は、黙って切り捨てられる */
const MAX_IDENTIFIER = 63;
const encoder = new TextEncoder();
export const byteLength = (text: string): number => encoder.encode(text).length;

/** 末尾に suffix を付けた名前。上限を超えるなら、head の後ろを切って収める */
export function fittedName(head: string, suffix: string): string {
  let fitted = head;
  while (byteLength(fitted) > MAX_IDENTIFIER - byteLength(suffix)) fitted = [...fitted].slice(0, -1).join("");
  return `${fitted}${suffix}`;
}

/** PostgreSQL が、名前のない主キーに付ける名前 */
export const defaultPrimaryKeyName = (table: string): string => fittedName(table, "_pkey");

export function checkDesign(model: Model): FoundIssue[] {
  const issues: FoundIssue[] = [];
  if (model.schema?.startsWith("pg_")) {
    const add: AddWithId = adder(issues, {});
    add("error", message("check.reservedSchema", { name: model.schema }), ["reservedSchema", model.schema]);
  }
  const tables = [...model.tables].sort((a, b) => compare(a.name, b.name));
  checkObjectNames(model, tables, issues);
  for (const t of tables) checkTable(model, t, issues);
  for (const r of model.relations) checkRelation(model, r, issues);
  const empty = emptyViews(model);
  checkViews(model, issues, (context) => checkView(context, empty));
  return issues.sort((a, b) => compare(a.severity, b.severity));
}

/** 中身を入れずに作るマテリアライズドビューと、それを読む普通のビュー → 中身のないもの */
function emptyViews(model: Model): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const sources = viewSources(model);
  for (const v of orderViews(model, sources).ordered) {
    const from = v.noData
      ? v.name
      : sources
          .get(v.name)
          ?.map((s) => found.get(s))
          .find((s) => s !== undefined);
    if (from !== undefined) found.set(v.name, from);
  }
  return found;
}

function checkView({ view, query, find, add }: ViewContext, empty: ReadonlyMap<string, string>): void {
  checkLength(
    [[view.name, "name"], ...namesIn("columns", view.columns), ...namesIn("indexes", view.indexes)],
    add,
  );
  checkUpdatable({ view, query, find, add });
  const from = empty.get(view.name);
  if (view.materialized && !view.noData && from !== undefined) {
    add("error", message("check.readsEmptyView", { view: from }), ["readsEmptyView", from]);
  }
}

/** テーブル、ビュー、主キー、ユニーク制約、インデックスの名前は、スキーマの中で重複できない */
function checkObjectNames(model: Model, tables: Table[], issues: FoundIssue[]): void {
  type Owner = { kind: keyof typeof OWNERS; table: string };
  const owners = new Map<string, Owner>();
  const claim = (name: string, kind: Owner["kind"], table: string, ...spot: Path) => {
    const other = owners.get(name);
    if (other === undefined) {
      owners.set(name, { kind, table });
      return;
    }
    const add: AddWithId = adder(issues, { table });
    const [a, b] = [OWNERS[kind](table), OWNERS[other.kind](other.table)];
    const id = ["duplicateName", name, kind, table, other.kind, other.table] as const;
    add("error", message("check.duplicateName", { first: a, second: b, name }), id, [], spot);
  };
  for (const t of tables) claim(t.name, "table", t.name, "name");
  for (const t of tables) {
    if (t.primaryKey)
      claim(t.primaryKey.name ?? defaultPrimaryKeyName(t.name), "primaryKey", t.name, "primaryKey", "name");
    for (const [name, ...spot] of namesIn("uniques", t.uniques)) claim(name, "unique", t.name, ...spot);
    for (const [name, ...spot] of namesIn("indexes", t.indexes)) claim(name, "index", t.name, ...spot);
  }
  for (const v of model.views) claim(v.name, "view", v.name, "name");
  for (const v of model.views) {
    for (const [name, ...spot] of namesIn("indexes", v.indexes)) claim(name, "index", v.name, ...spot);
  }
}
/** 名前と、その場所 */
type Named = readonly [name: string, ...spot: Path];
const namesIn = (field: string, items: readonly { name: string }[] = []): Named[] =>
  items.map((item, i) => [item.name, field, i, "name"]);

/** 名前の持ち主の、文の中での書き方 */
const OWNERS = {
  table: (name: string) => message("owner.table", { name }),
  view: (name: string) => message("owner.view", { name }),
  primaryKey: (table: string) => message("owner.primaryKey", { name: table }),
  unique: (table: string) => message("owner.unique", { name: table }),
  index: (table: string) => message("owner.index", { name: table }),
};

function checkTable(model: Model, t: Table, issues: FoundIssue[]): void {
  const found = adder(issues, { table: t.name }, t.name);
  const add: AddWithId = found;

  const names: Named[] = [[t.name, "name"], ...namesIn("columns", t.columns)];
  names.push(...namesIn("uniques", t.uniques), ...namesIn("indexes", t.indexes));
  if (t.primaryKey?.name) names.push([t.primaryKey.name, "primaryKey", "name"]);
  checkLength(names, add);
  if (t.columns.length === 0) add("warning", message("check.noColumns"), ["noColumns"]);
  else if (!t.primaryKey) add("warning", message("check.noPrimaryKey"), ["noPrimaryKey"]);
  for (const c of t.columns) checkColumn(resolveType(model, c), c, within(found, c.name));
}

function checkLength(names: readonly Named[], add: AddWithId): void {
  for (const [name, ...spot] of names) {
    if (byteLength(name) <= MAX_IDENTIFIER) continue;
    const text = message("check.truncatedName", { name, max: MAX_IDENTIFIER });
    add("warning", text, ["longName", name], [], spot);
  }
}

/** DDL が失敗する型の誤り */
export function typeError(type: string): Message | undefined {
  // 時刻の精度が大きすぎるときは、PostgreSQL は警告を出して上限に直すだけで、失敗はしない
  const adjusted = isBuiltin(type) && /^(time|interval)/.test(canonicalType(type));
  return adjusted ? undefined : typeMistake(type);
}

function checkColumn(type: string, c: Column, add: AddWithId): void {
  const mistake = findTypeMistake(type);
  if (mistake) add(typeError(type) ? "error" : "warning", mistake.text, mistake.id);
  else if (!isBuiltin(type)) add("warning", message("check.customType", { type }), ["customType", type]);
  if (c.identity !== undefined && !isInteger(type)) {
    add("error", message("check.identityInteger"), ["identityType"]);
  }
  if (c.identity !== undefined && c.default !== undefined)
    add("error", message("check.identityWithDefault"), ["identityWithDefault"]);
  if (isSerial(type) && c.default !== undefined)
    add("error", message("check.serialWithDefault", { type }), ["serialWithDefault", type]);
}

function checkRelation(model: Model, r: Relation, issues: FoundIssue[]): void {
  const add: AddWithId = adder(issues, { relation: relationKey(r) }, r.name);
  const parent = model.tables.find((t) => t.name === r.parent.table);
  const child = model.tables.find((t) => t.name === r.child.table);
  if (!parent || !child) return;

  if (byteLength(r.name) > MAX_IDENTIFIER)
    add("warning", message("check.truncatedRelation", { max: MAX_IDENTIFIER }), ["longRelationName", r.name]);
  const own = [
    child.primaryKey?.name ?? defaultPrimaryKeyName(child.name),
    ...(child.uniques ?? []).map((u) => u.name),
  ];
  if (own.includes(r.name))
    add("error", message("check.duplicateConstraint", { table: child.name }), [
      "duplicateConstraint",
      child.name,
    ]);

  const wanted = [...r.parent.columns].sort().join("\n");
  const keys = [
    parent.primaryKey?.columns ?? [],
    ...(parent.uniques ?? []).map((u) => u.columns),
    ...(parent.indexes ?? []).filter((i) => i.unique).map((i) => i.columns.map((c) => c.name)),
  ];
  if (!keys.some((k) => [...k].sort().join("\n") === wanted)) {
    add("error", message("check.notKey", { table: parent.name, columns: r.parent.columns.join(", ") }), [
      "notUnique",
      parent.name,
      ...r.parent.columns,
    ]);
  }

  r.parent.columns.forEach((name, i) => {
    const from = parent.columns.find((c) => c.name === name);
    const to = child.columns.find((c) => c.name === r.child.columns[i]);
    if (!from || !to) return;
    const [a, b] = [referenceType(resolveType(model, from)), referenceType(resolveType(model, to))];
    const result = comparable(a, b);
    const pair = [parent.name, name, a, child.name, to.name, b];
    const spot = ["child", "columns", i];
    const both = {
      ...{ parent: `${parent.name}.${name}`, parentType: a },
      ...{ child: `${child.name}.${to.name}`, childType: b },
    };
    if (isWiderNumber(a, b)) {
      add("error", message("check.widerChild", both), ["widerChild", ...pair], [], spot);
    } else if (result === "impossible")
      add("error", message("check.typesDoNotFit", both), ["typesDoNotFit", ...pair], [], spot);
    if (result === "different")
      add("warning", message("check.typesDiffer", both), ["typesDiffer", ...pair], [], spot);
  });

  const actions = [r.onDelete, r.onUpdate];
  const required = r.child.columns.some(
    (n) => child.primaryKey?.columns.includes(n) || child.columns.find((c) => c.name === n)?.notNull,
  );
  if (actions.includes("setNull") && required)
    add("warning", message("check.setNullRequired"), ["setNullRequired"], [], [actionField(r, "setNull")]);
  const noDefault = r.child.columns.some(
    (n) => child.columns.find((c) => c.name === n)?.default === undefined,
  );
  if (actions.includes("setDefault") && noDefault && parentCardinality(model, r) === "1") {
    add(
      "warning",
      message("check.setDefaultMissing"),
      ["setDefaultMissing"],
      [],
      [actionField(r, "setDefault")],
    );
  }
}
