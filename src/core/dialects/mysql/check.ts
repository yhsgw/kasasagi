// 設計の誤りを、DDL を流す前に見つける。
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
} from "../../model.ts";
import type { Path } from "../../place.ts";
import { commentText } from "../comment.ts";
import { actionField, hasParentKey, hasRequired, parentKeys, relationTables, uniqueKeys } from "../keys.ts";
import { checkUpdatable, checkViews } from "../view-check.ts";
import { nowPrecision, parseDefault, relationsInOrder } from "./ddl.ts";
import type { Product } from "./product.ts";
import {
  byteSize,
  comparable,
  isInteger,
  isLarge,
  isSerial,
  parseType,
  referenceType,
  typeError,
} from "./types.ts";

const MAX_IDENTIFIER = 64;
const MAX_COMMENT = { table: 2048, column: 1024 };
const MAX_COLUMNS = 1017;
const MAX_ROW = 65535;
const MAX_KEY = 3072;
/** ファイル名の上限 255 から、拡張子 .ibd を除いた長さ */
const MAX_FILE_NAME = 251;

/** テーブル名は、記号と日本語などを符号に直してファイル名になる。その長さ */
function fileNameLength(name: string): number {
  let length = 0;
  for (const ch of name) {
    if (/[A-Za-z0-9_]/.test(ch)) length += 1;
    // アクセント付きの文字やギリシャ文字などは、短い符号になる
    else if (/[\u00c0-\u05ff\u1e00-\u1fff\uff21-\uff5a]/.test(ch)) length += 3;
    else length += 5;
  }
  return length;
}

const sameName = (name: string): string => name.toLowerCase();

export function checkDesign(model: Model, product: Product): FoundIssue[] {
  const issues: FoundIssue[] = [];
  if (model.schema !== undefined) checkName(model.schema, adder(issues, {}), "schema");
  const tables = [...model.tables].sort((a, b) => compare(a.name, b.name));
  const seen = new Map<string, string>();
  for (const t of tables) {
    const add = adder(issues, { table: t.name }, t.name);
    const other = seen.get(sameName(t.name));
    if (other !== undefined) {
      add("warning", message("check.tableCase", { table: other }));
    }
    seen.set(sameName(t.name), t.name);
    checkTable(model, t, product, add);
  }
  const names = new Map<string, string[]>();
  for (const r of model.relations) {
    const add = adder(issues, { relation: relationKey(r) }, r.name);
    const users = names.get(sameName(r.name)) ?? [];
    if (users.includes(r.child.table) && product.duplicateRelation.severity !== "error") {
      add("error", message("check.sameRelationInTable"));
    } else if (users.length > 0) add(product.duplicateRelation.severity, product.duplicateRelation.text);
    names.set(sameName(r.name), [...users, r.child.table]);
    checkName(r.name, add, "name");
    checkRelation(model, r, product, add);
  }
  checkViews(model, issues, (context) => {
    const { view, add } = context;
    const other = seen.get(sameName(view.name));
    if (other === view.name) add("error", message("check.sameAsTable"));
    else if (other !== undefined) {
      add("warning", message("check.itemCase", { name: other }));
    }
    seen.set(sameName(view.name), view.name);
    checkName(view.name, add, "name");
    for (const [i, c] of view.columns.entries()) checkName(c.name, add, "columns", i, "name");
    checkUpdatable(context);
  });
  return issues.sort((a, b) => compare(a.severity, b.severity));
}

function checkName(name: string, add: Add, ...spot: Path): void {
  const put = placing(add);
  const length = [...name].length;
  if (length > MAX_IDENTIFIER)
    put("error", message("check.longName", { name, max: MAX_IDENTIFIER }), ...spot);
  if (/[\u{10000}-\u{10ffff}]/u.test(name)) put("error", message("check.badCharacter", { name }), ...spot);
}

function checkTable(model: Model, t: Table, product: Product, add: Add): void {
  checkName(t.name, add, "name");
  if ([...t.name].length <= MAX_IDENTIFIER && fileNameLength(t.name) > MAX_FILE_NAME) {
    add("error", message("check.longTableName"));
  }
  if (t.columns.length === 0) add("error", message("check.noColumnsRefused", { product: product.label }));
  else if (!t.primaryKey) add("warning", message("check.noPrimaryKey"));
  if (t.columns.length > MAX_COLUMNS) add("error", message("check.tooManyColumns", { max: MAX_COLUMNS }));
  if ([...(commentText(t) ?? "")].length > MAX_COMMENT.table) {
    add("error", message("check.longComment", { max: MAX_COMMENT.table }));
  }

  const columns = new Set<string>();
  for (const [i, c] of t.columns.entries()) {
    const spot = ["columns", i, "name"];
    if (columns.has(sameName(c.name)))
      placing(add)("error", message("check.columnCase", { column: c.name }), ...spot);
    columns.add(sameName(c.name));
    checkName(c.name, add, ...spot);
    checkColumn(resolveType(model, c), c, product, within(add, c.name));
  }
  const row = t.columns.reduce((sum, c) => sum + byteSize(resolveType(model, c)), 0);
  if (row > MAX_ROW) add("error", message("check.longRow", { max: MAX_ROW }));

  checkKeys(model, t, product, add);
}

function checkColumn(type: string, c: Column, product: Product, add: Add): void {
  const mistake = typeError(type, product);
  if (mistake) add("error", mistake);
  const { base, modifier } = parseType(type);
  const recent = product.recentTypes.get(base);
  if (recent) add("warning", recent);
  if (c.identity !== undefined && !isInteger(type)) add("error", message("check.identityAnyInteger"));
  if (c.default !== undefined) {
    if (c.identity !== undefined) add("error", message("check.identityWithDefault"));
    if (isSerial(type)) add("error", message("check.serialWithDefault", { type }));
    const { onUpdate } = parseDefault(c.default);
    if (onUpdate !== undefined) {
      if (!/^(datetime|timestamp)$/.test(base)) add("error", message("check.onUpdateType"));
      else if (product.strictNowDigits && nowPrecision(onUpdate) !== Number(modifier ?? 0)) {
        add("error", message("check.onUpdateDigits"));
      }
    }
  }
  if ([...(commentText(c) ?? "")].length > MAX_COMMENT.column) {
    add("error", message("check.longComment", { max: MAX_COMMENT.column }));
  }
}

function checkKeys(model: Model, t: Table, product: Product, add: Add): void {
  const put = placing(add);
  const keys: Key[] = [
    ...(t.primaryKey
      ? [
          {
            kind: "primary" as const,
            name: message("check.key.primary"),
            columns: t.primaryKey.columns,
            spot: ["primaryKey"],
          },
        ]
      : []),
    ...(t.uniques ?? []).map((u, at) => ({
      kind: "unique" as const,
      name: message("check.key.unique", { name: u.name }),
      id: u.name,
      columns: u.columns,
      spot: ["uniques", at],
    })),
    ...(t.indexes ?? []).map((i, at) => ({
      kind: i.unique ? ("unique" as const) : ("index" as const),
      name: message("check.key.index", { name: i.name }),
      id: i.name,
      columns: i.columns.map((c) => c.name),
      spot: ["indexes", at],
    })),
  ];
  const names = new Set<string>();
  for (const key of keys) {
    if (key.id !== undefined) {
      const spot = [...key.spot, "name"];
      checkName(key.id, add, ...spot);
      if (sameName(key.id) === "primary")
        put("error", message("check.keyNamedPrimary", { key: key.name }), ...spot);
      if (names.has(sameName(key.id)))
        put("error", message("check.duplicateKeyName", { name: key.id }), ...spot);
      names.add(sameName(key.id));
    }
    const types = key.columns.map((n) => {
      const column = t.columns.find((c) => c.name === n);
      return column ? resolveType(model, column) : "";
    });
    const large = types.findIndex(isLarge);
    if (product.allowsLongKeys && key.kind !== "primary") checkLongKey(key, types, add);
    else if (large >= 0 && !(product.allowsLongKeys && parseType(types[large] ?? "").base === "vector"))
      put(
        "error",
        message("check.keyColumnType", {
          key: key.name,
          type: types[large] ?? "",
          column: key.columns[large] ?? "",
        }),
        ...[...key.spot, "columns", large],
      );
    else if (types.reduce((sum, type) => sum + keySize(type), 0) > MAX_KEY) {
      put("error", message("check.longKey", { key: key.name, max: MAX_KEY }), ...key.spot, "columns");
    }
    if (key.columns.length > product.maxKeyColumns)
      put(
        "error",
        message("check.keyColumns", { key: key.name, max: product.maxKeyColumns }),
        ...[...key.spot, "columns"],
      );
  }

  const numbered = t.columns.filter((c) => c.identity !== undefined || isSerial(resolveType(model, c)));
  const [, second] = numbered;
  if (second) put("error", message("check.identityOnce"), "columns", t.columns.indexOf(second));
  for (const c of numbered) {
    if (!isSerial(resolveType(model, c)) && !keys.some((key) => key.columns[0] === c.name)) {
      within(add, c.name)("error", message("check.identityNeedsKey"));
    }
  }
}

interface Key {
  kind: "primary" | "unique" | "index";
  /** 画面に出す名前 */
  name: Message;
  /** 制約とインデックスの名前。主キーにはない */
  id?: string;
  columns: string[];
  /** テーブルから見た場所 */
  spot: Path;
}

/**
 * MariaDB の、上限を超えるユニーク制約とインデックス。
 * ユニーク制約は、値の要約(ハッシュ)を使って作られるので、長さに上限がない。
 * インデックスは、1 つのカラムなら、先頭だけのものになる。合わせて上限を超えると失敗する。
 */
function checkLongKey(key: Key, types: string[], add: Add): void {
  if (key.kind === "unique") return;
  const put = placing(add);
  if (types.reduce((sum, type) => sum + Math.min(partSize(type), MAX_KEY), 0) > MAX_KEY) {
    put("error", message("check.longKey", { key: key.name, max: MAX_KEY }), ...key.spot, "columns");
    return;
  }
  types.forEach((type, i) => {
    if (isShortened(type)) {
      const text = message("check.prefixIndex", { key: key.name, type, column: key.columns[i] ?? "" });
      put("warning", text, ...key.spot, "columns", i);
    }
  });
}

const isShortened = (type: string): boolean =>
  (isLarge(type) && parseType(type).base !== "vector") || keySize(type) > MAX_KEY;

/** 長い型も含めた、キーの中での大きさ */
function partSize(type: string): number {
  const { base, modifier } = parseType(type);
  if (base === "vector") return Number(modifier) * 4;
  if (base === "point") return 25;
  if (base === "tinyblob") return 255;
  if (base === "tinytext") return 255 * 4;
  return isLarge(type) ? MAX_KEY : keySize(type);
}

/** キーの中での大きさ。可変長の長さの分は数えない */
function keySize(type: string): number {
  const { base, modifier } = parseType(type);
  if (base === "varchar") return Number(modifier ?? 0) * 4;
  if (base === "varbinary") return Number(modifier ?? 0);
  return byteSize(type);
}

/**
 * どのカラムも自分自身を参照しているか。一部だけが同じなら、参照できる。
 * MySQL は、子の側に使うインデックスを参照先に数えないので、同じ並びのユニークが 2 つあるときだけは作れる。
 */
function pointsToItself(parent: Table, child: Table, r: Relation): boolean {
  if (parent !== child || r.child.columns.some((c, i) => c !== r.parent.columns[i])) return false;
  const wanted = r.parent.columns.join("\n");
  return uniqueKeys(parent).filter((k) => k.join("\n") === wanted).length < 2;
}

/** MariaDB で、キーをそのままの値では作れない長さか */
function isTooLong(model: Model, t: Table, names: readonly string[]): boolean {
  const types = names
    .map((n) => t.columns.find((c) => c.name === n))
    .map((c) => (c ? resolveType(model, c) : ""));
  return types.some(isShortened) || types.reduce((sum, type) => sum + partSize(type), 0) > MAX_KEY;
}

const startsWith = (columns: readonly string[], head: readonly string[]): boolean =>
  head.every((c, i) => c === columns[i]);

/**
 * 参照先のカラムと同じ並びのキーがあるか。
 * MariaDB は、ユニークでないインデックスの先頭の部分でもよく、外部キーのために自動で作るインデックスも使う。
 */
function hasSameOrder(model: Model, parent: Table, r: Relation, product: Product): boolean {
  const wanted = r.parent.columns;
  const isSame = (k: readonly string[]) => k.length === wanted.length && startsWith(k, wanted);
  if (parentKeys(model, parent).some(isSame)) return true;
  if (!product.referencesAnyIndex) return false;

  // 値の要約で作ったユニーク制約は、参照先に使えない
  const uniques = uniqueKeys(parent).filter((k) => !isTooLong(model, parent, k));
  // serial のカラムは、書かなくても必須でユニークになる
  const serials = parent.columns.filter((c) => isSerial(resolveType(model, c))).map((c) => c.name);
  const required = new Set([
    ...serials,
    ...parent.columns.filter((c) => c.notNull || c.identity !== undefined).map((c) => c.name),
  ]);
  const candidates = [...serials.map((c) => [c]), ...uniques];
  // どのインデックスにも、主キーか、なければ初めの必須のユニークのカラムが、後ろに付く
  const main = parent.primaryKey?.columns ?? candidates.find((k) => k.every((c) => required.has(c))) ?? [];
  const isUsable = (k: readonly string[]) =>
    startsWith([...k, ...main.filter((c) => !k.includes(c))], wanted);
  const keys = [...candidates, ...(parent.indexes ?? []).map((i) => i.columns.map((c) => c.name))];
  if (keys.some(isUsable)) return true;

  // 自動のインデックスは、DDL の順に増え、あとから長いものができると、短いものは消える。
  // このリレーションを付けるときから最後まで、使えるものが残っていなければならない
  let automatic: string[][] = [];
  let made = false;
  for (const other of relationsInOrder(model)) {
    made ||= other === r;
    if (made && !automatic.some(isUsable)) return false;
    const { table, columns } = other.child;
    if (table === parent.name && ![...keys, ...automatic].some((k) => startsWith(k, columns)))
      automatic = [...automatic.filter((k) => !startsWith(columns, k)), columns];
  }
  return automatic.some(isUsable);
}

/** 参照先のカラムの組はキーになっているのに、並びが違うので作れないか */
export function isOutOfOrder(model: Model, r: Relation, product: Product): boolean {
  const { parent, child } = relationTables(model, r);
  if (!parent || !child || !hasParentKey(model, parent, r.parent.columns)) return false;
  if (product.refusesSelfReference && pointsToItself(parent, child, r)) return false;
  return !hasSameOrder(model, parent, r, product);
}

/** 画面で作るリレーションは、主キーかユニーク制約の並びになる。ユニークなインデックスは選べないので、並びを変えてもらう */
function wrongOrder(parent: Table, r: Relation, product: Product): Message {
  const wanted = r.parent.columns;
  const isSameSet = (k: readonly string[]) =>
    k.length === wanted.length && k.every((c) => wanted.includes(c));
  const key = [parent.primaryKey?.columns, ...(parent.uniques ?? []).map((u) => u.columns)].find(
    (k) => k !== undefined && isSameSet(k),
  );
  const index = parent.indexes?.find((i) => i.unique && isSameSet(i.columns.map((c) => c.name)));
  const order = (key ?? index?.columns.map((c) => c.name) ?? []).join(", ");
  const fix = key
    ? message("check.keyOrder.recreate")
    : message("check.keyOrder.index", { index: index?.name ?? "", columns: wanted.join(", ") });
  return message("check.keyOrder", {
    table: parent.name,
    columns: wanted.join(", "),
    order,
    product: product.label,
    fix,
  });
}

function checkRelation(model: Model, r: Relation, product: Product, add: Add): void {
  const { parent, child } = relationTables(model, r);
  if (!parent || !child) return;
  const put = placing(add);
  const pointsHere = product.refusesSelfReference && pointsToItself(parent, child, r);
  if (!hasParentKey(model, parent, r.parent.columns)) {
    add("error", message("check.notKey", { table: parent.name, columns: r.parent.columns.join(", ") }));
  } else if (isOutOfOrder(model, r, product)) {
    add("error", wrongOrder(parent, r, product));
  }
  if (pointsHere) {
    add(
      "error",
      message("check.selfReference", {
        table: child.name,
        columns: r.child.columns.join(", "),
        product: product.label,
      }),
    );
  }
  if (product.allowsLongKeys) {
    // 値の要約で作ったユニーク制約は参照できず、子の側にも、先頭だけの索引は使えない
    for (const [side, t] of [
      ["parent", parent],
      ["child", child],
    ] as const) {
      const names = r[side].columns;
      if (isTooLong(model, t, names)) {
        const text = message("check.longForeignKey", { table: t.name, columns: names.join(", ") });
        put("error", text, side, "columns");
      }
    }
  }
  r.parent.columns.forEach((name, i) => {
    const from = parent.columns.find((c) => c.name === name);
    const to = child.columns.find((c) => c.name === r.child.columns[i]);
    if (!from || !to) return;
    const [a, b] = [referenceType(resolveType(model, from)), referenceType(resolveType(model, to))];
    if (typeError(a, product) || typeError(b, product) || isLarge(a) || isLarge(b)) return;
    const both = {
      ...{ parent: `${parent.name}.${name}`, parentType: a },
      ...{ child: `${child.name}.${to.name}`, childType: b },
    };
    const result = comparable(a, b);
    if (result === "differs") {
      const same = parseType(a).base === parseType(b).base;
      put("warning", message(same ? "check.sizeDiffers" : "check.typeDiffers", both), "child", "columns", i);
    }
    if (result !== "impossible") return;
    put("error", message("check.typesDoNotFitMysql", both), "child", "columns", i);
  });

  const actions = [r.onDelete, r.onUpdate];
  if (actions.includes("setNull") && hasRequired(child, r))
    put("error", message("check.setNullRequiredMysql"), actionField(r, "setNull"));
  if (actions.includes("setDefault")) {
    const text = message("check.setDefaultIgnored", { product: product.label });
    put("warning", text, actionField(r, "setDefault"));
  }
}
