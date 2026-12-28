// 設計の誤りを、DDL を流す前に見つける。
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
import { orderViews, viewSources } from "../../views.ts";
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

/** PostgreSQL が、名前のない主キーに付ける名前 */
export function defaultPrimaryKeyName(table: string): string {
  let head = table;
  while (byteLength(head) > MAX_IDENTIFIER - "_pkey".length) head = [...head].slice(0, -1).join("");
  return `${head}_pkey`;
}

export function checkDesign(model: Model): FoundIssue[] {
  const issues: FoundIssue[] = [];
  if (model.schema?.startsWith("pg_")) {
    const add: AddWithId = adder(issues, {});
    add("error", `スキーマ名「${model.schema}」は、PostgreSQL が予約しています`, [
      "reservedSchema",
      model.schema,
    ]);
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
  const names = [view.name, ...view.columns.map((c) => c.name), ...(view.indexes ?? []).map((i) => i.name)];
  checkLength(names, add);
  checkUpdatable({ view, query, find, add });
  const from = empty.get(view.name);
  if (view.materialized && !view.noData && from !== undefined) {
    add(
      "error",
      `中身を入れずに作る ${from} を読むので、作るときに失敗します。このビューも、中身を入れずに作ってください`,
      ["readsEmptyView", from],
    );
  }
}

/** テーブル、ビュー、主キー、ユニーク制約、インデックスの名前は、スキーマの中で重複できない */
function checkObjectNames(model: Model, tables: Table[], issues: FoundIssue[]): void {
  type Owner = { kind: keyof typeof OWNERS; table: string };
  const owners = new Map<string, Owner>();
  const claim = (name: string, kind: Owner["kind"], table: string) => {
    const other = owners.get(name);
    if (other === undefined) {
      owners.set(name, { kind, table });
      return;
    }
    const add: AddWithId = adder(issues, { table });
    const [a, b] = [OWNERS[kind](table), OWNERS[other.kind](other.table)];
    add("error", `${a}と${b}の名前「${name}」が重複しています`, [
      "duplicateName",
      ...[name, kind, table, other.kind, other.table],
    ]);
  };
  for (const t of tables) claim(t.name, "table", t.name);
  for (const t of tables) {
    if (t.primaryKey) claim(t.primaryKey.name ?? defaultPrimaryKeyName(t.name), "primaryKey", t.name);
    for (const u of t.uniques ?? []) claim(u.name, "unique", t.name);
    for (const i of t.indexes ?? []) claim(i.name, "index", t.name);
  }
  for (const v of model.views) claim(v.name, "view", v.name);
  for (const v of model.views) for (const i of v.indexes ?? []) claim(i.name, "index", v.name);
}
/** 名前の持ち主の、文の中での書き方 */
const OWNERS = {
  table: (name: string) => `テーブル ${name} `,
  view: (name: string) => `ビュー ${name} `,
  primaryKey: (table: string) => `${table} の主キー`,
  unique: (table: string) => `${table} のユニーク制約`,
  index: (table: string) => `${table} のインデックス`,
};

function checkTable(model: Model, t: Table, issues: FoundIssue[]): void {
  const found = adder(issues, { table: t.name }, t.name);
  const add: AddWithId = found;

  const names = [t.name, ...t.columns.map((c) => c.name)];
  names.push(...(t.uniques ?? []).map((u) => u.name), ...(t.indexes ?? []).map((i) => i.name));
  if (t.primaryKey?.name) names.push(t.primaryKey.name);
  checkLength(names, add);
  if (t.columns.length === 0) add("warning", "カラムがありません", ["noColumns"]);
  else if (!t.primaryKey) add("warning", "主キーがありません", ["noPrimaryKey"]);
  for (const c of t.columns) checkColumn(resolveType(model, c), c, within(found, c.name));
}

function checkLength(names: readonly string[], add: AddWithId): void {
  for (const n of names) {
    if (byteLength(n) > MAX_IDENTIFIER)
      add("warning", `名前「${n}」は ${MAX_IDENTIFIER} バイトを超えるので、途中で切られます`, [
        "longName",
        n,
      ]);
  }
}

/** DDL が失敗する型の誤り */
export function typeError(type: string): string | undefined {
  // 時刻の精度が大きすぎるときは、PostgreSQL は警告を出して上限に直すだけで、失敗はしない
  const adjusted = isBuiltin(type) && /^(time|interval)/.test(canonicalType(type));
  return adjusted ? undefined : typeMistake(type);
}

function checkColumn(type: string, c: Column, add: AddWithId): void {
  const mistake = findTypeMistake(type);
  if (mistake) add(typeError(type) ? "error" : "warning", mistake.text, mistake.id);
  else if (!isBuiltin(type))
    add("warning", `型 ${type} は組み込みの型ではありません。DB に用意しておいてください`, [
      "customType",
      type,
    ]);
  if (c.identity !== undefined && !isInteger(type)) {
    add("error", "自動採番にできるのは smallint、integer、bigint だけです", ["identityType"]);
  }
  if (c.identity !== undefined && c.default !== undefined)
    add("error", "自動採番とデフォルトは一緒に使えません", ["identityWithDefault"]);
  if (isSerial(type) && c.default !== undefined)
    add("error", `${type} とデフォルトは一緒に使えません`, ["serialWithDefault", type]);
}

function checkRelation(model: Model, r: Relation, issues: FoundIssue[]): void {
  const add: AddWithId = adder(issues, { relation: relationKey(r) }, r.name);
  const parent = model.tables.find((t) => t.name === r.parent.table);
  const child = model.tables.find((t) => t.name === r.child.table);
  if (!parent || !child) return;

  if (byteLength(r.name) > MAX_IDENTIFIER)
    add("warning", `名前が ${MAX_IDENTIFIER} バイトを超えるので、途中で切られます`, [
      "longRelationName",
      r.name,
    ]);
  const own = [
    child.primaryKey?.name ?? defaultPrimaryKeyName(child.name),
    ...(child.uniques ?? []).map((u) => u.name),
  ];
  if (own.includes(r.name))
    add("error", `${child.name} の別の制約と名前が重複しています`, ["duplicateConstraint", child.name]);

  const wanted = [...r.parent.columns].sort().join("\n");
  const keys = [
    parent.primaryKey?.columns ?? [],
    ...(parent.uniques ?? []).map((u) => u.columns),
    ...(parent.indexes ?? []).filter((i) => i.unique).map((i) => i.columns.map((c) => c.name)),
  ];
  if (!keys.some((k) => [...k].sort().join("\n") === wanted)) {
    add(
      "error",
      `参照先の ${parent.name}(${r.parent.columns.join(", ")}) が、主キーでもユニークでもありません`,
      ["notUnique", parent.name, ...r.parent.columns],
    );
  }

  r.parent.columns.forEach((name, i) => {
    const from = parent.columns.find((c) => c.name === name);
    const to = child.columns.find((c) => c.name === r.child.columns[i]);
    if (!from || !to) return;
    const [a, b] = [referenceType(resolveType(model, from)), referenceType(resolveType(model, to))];
    const result = comparable(a, b);
    const pair = [parent.name, name, a, child.name, to.name, b];
    const detail = `${parent.name}.${name}(${a})と ${child.name}.${to.name}(${b})`;
    if (isWiderNumber(a, b)) {
      add(
        "error",
        `${detail}は参照できません。子の数値の型が親より広いので、外部キーを作るときに失敗します。子を ${a} にするか、親を ${b} にして、型をそろえてください`,
        ["widerChild", ...pair],
      );
    } else if (result === "impossible")
      add("error", `${detail}は型が合わず、参照できません`, ["typesDoNotFit", ...pair]);
    if (result === "different") add("warning", `${detail}の型が違います`, ["typesDiffer", ...pair]);
  });

  const actions = [r.onDelete, r.onUpdate];
  const required = r.child.columns.some(
    (n) => child.primaryKey?.columns.includes(n) || child.columns.find((c) => c.name === n)?.notNull,
  );
  if (actions.includes("setNull") && required)
    add("warning", "SET NULL ですが、子のカラムが必須なので、実行時に失敗します", ["setNullRequired"]);
  const noDefault = r.child.columns.some(
    (n) => child.columns.find((c) => c.name === n)?.default === undefined,
  );
  if (actions.includes("setDefault") && noDefault && parentCardinality(model, r) === "1") {
    add("warning", "SET DEFAULT ですが、子のカラムにデフォルトがないので、実行時に失敗します", [
      "setDefaultMissing",
    ]);
  }
}
