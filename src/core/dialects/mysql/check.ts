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
import { commentText } from "../comment.ts";
import type { DesignIssue } from "../dialect.ts";
import { hasRequired, isReferable, relationTables, uniqueKeys } from "../keys.ts";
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

type Add = (severity: DesignIssue["severity"], message: string) => void;

export function checkDesign(model: Model, product: Product): DesignIssue[] {
  const issues: DesignIssue[] = [];
  if (model.schema !== undefined)
    checkName(model.schema, (severity, message) => issues.push({ severity, message }));
  const tables = [...model.tables].sort((a, b) => compare(a.name, b.name));
  const seen = new Map<string, string>();
  for (const t of tables) {
    const add: Add = (severity, message) =>
      issues.push({ severity, table: t.name, message: `${t.name}: ${message}` });
    const other = seen.get(sameName(t.name));
    if (other !== undefined) {
      add(
        "warning",
        `テーブル ${other} と、大文字と小文字だけが違います。DB の設定によっては、同じ名前とみなされます`,
      );
    }
    seen.set(sameName(t.name), t.name);
    checkTable(model, t, product, add);
  }
  const names = new Map<string, string[]>();
  for (const r of model.relations) {
    const add: Add = (severity, message) =>
      issues.push({ severity, relation: relationKey(r), message: `${r.name}: ${message}` });
    const users = names.get(sameName(r.name)) ?? [];
    if (users.includes(r.child.table) && product.duplicateRelation.severity !== "error") {
      add("error", "外部キーの名前が、テーブルの中で重複しています");
    } else if (users.length > 0) add(product.duplicateRelation.severity, product.duplicateRelation.message);
    names.set(sameName(r.name), [...users, r.child.table]);
    checkName(r.name, add);
    checkRelation(model, r, product, add);
  }
  checkViews(model, issues, (context) => {
    const { view, add } = context;
    const other = seen.get(sameName(view.name));
    if (other === view.name) add("error", "同じ名前のテーブルがあります");
    else if (other !== undefined) {
      add(
        "warning",
        `${other} と、大文字と小文字だけが違います。DB の設定によっては、同じ名前とみなされます`,
      );
    }
    seen.set(sameName(view.name), view.name);
    for (const name of [view.name, ...view.columns.map((c) => c.name)]) checkName(name, add);
    checkUpdatable(context);
  });
  return issues.sort((a, b) => compare(a.severity, b.severity));
}

function checkName(name: string, add: Add): void {
  const length = [...name].length;
  if (length > MAX_IDENTIFIER) add("error", `名前「${name}」は ${MAX_IDENTIFIER} 文字を超えるので使えません`);
  if (/[\u{10000}-\u{10ffff}]/u.test(name))
    add("error", `名前「${name}」に、絵文字などの使えない文字があります`);
}

function checkTable(model: Model, t: Table, product: Product, add: Add): void {
  checkName(t.name, add);
  if ([...t.name].length <= MAX_IDENTIFIER && fileNameLength(t.name) > MAX_FILE_NAME) {
    add("error", "テーブル名が長すぎます。日本語だけの名前は 50 文字までです");
  }
  if (t.columns.length === 0)
    add("error", `カラムがありません。${product.label} では、カラムのないテーブルを作れません`);
  else if (!t.primaryKey) add("warning", "主キーがありません");
  if (t.columns.length > MAX_COLUMNS) add("error", `カラムが ${MAX_COLUMNS} 個を超えています`);
  if ([...(commentText(t) ?? "")].length > MAX_COMMENT.table) {
    add("error", `論理名とコメントが、合わせて ${MAX_COMMENT.table} 文字を超えています`);
  }

  const columns = new Set<string>();
  for (const c of t.columns) {
    if (columns.has(sameName(c.name)))
      add("error", `カラム ${c.name} の名前が、大文字と小文字だけの違いで重複しています`);
    columns.add(sameName(c.name));
    checkName(c.name, add);
    checkColumn(resolveType(model, c), c, product, (s, m) => add(s, `${c.name}: ${m}`));
  }
  const row = t.columns.reduce((sum, c) => sum + byteSize(resolveType(model, c)), 0);
  if (row > MAX_ROW)
    add("error", `1 行の大きさが ${MAX_ROW} バイトを超えます。長い文字列は text にしてください`);

  checkKeys(model, t, product, add);
}

function checkColumn(type: string, c: Column, product: Product, add: Add): void {
  const mistake = typeError(type, product);
  if (mistake) add("error", mistake);
  const { base, modifier } = parseType(type);
  const recent = product.recentTypes.get(base);
  if (recent) add("warning", recent);
  if (c.identity !== undefined && !isInteger(type)) add("error", "自動採番にできるのは整数の型だけです");
  if (c.default !== undefined) {
    if (c.identity !== undefined) add("error", "自動採番とデフォルトは一緒に使えません");
    if (isSerial(type)) add("error", `${type} とデフォルトは一緒に使えません`);
    const { onUpdate } = parseDefault(c.default);
    if (onUpdate !== undefined) {
      if (!/^(datetime|timestamp)$/.test(base))
        add("error", "ON UPDATE を使えるのは datetime と timestamp だけです");
      else if (product.strictNowDigits && nowPrecision(onUpdate) !== Number(modifier ?? 0)) {
        add("error", "ON UPDATE の現在時刻の桁数を、型の桁数と同じにしてください");
      }
    }
  }
  if ([...(commentText(c) ?? "")].length > MAX_COMMENT.column) {
    add("error", `論理名とコメントが、合わせて ${MAX_COMMENT.column} 文字を超えています`);
  }
}

function checkKeys(model: Model, t: Table, product: Product, add: Add): void {
  const keys: Key[] = [
    ...(t.primaryKey ? [{ kind: "primary" as const, name: "主キー", columns: t.primaryKey.columns }] : []),
    ...(t.uniques ?? []).map((u) => ({
      kind: "unique" as const,
      name: `ユニーク制約 ${u.name}`,
      id: u.name,
      columns: u.columns,
    })),
    ...(t.indexes ?? []).map((i) => ({
      kind: i.unique ? ("unique" as const) : ("index" as const),
      name: `インデックス ${i.name}`,
      id: i.name,
      columns: i.columns.map((c) => c.name),
    })),
  ];
  const names = new Set<string>();
  for (const key of keys) {
    if (key.id !== undefined) {
      checkName(key.id, add);
      if (sameName(key.id) === "primary")
        add("error", `${key.name} の名前 PRIMARY は、主キーのために予約されています`);
      if (names.has(sameName(key.id))) add("error", `制約とインデックスの名前「${key.id}」が重複しています`);
      names.add(sameName(key.id));
    }
    const types = key.columns.map((n) => {
      const column = t.columns.find((c) => c.name === n);
      return column ? resolveType(model, column) : "";
    });
    const large = types.findIndex(isLarge);
    if (product.allowsLongKeys && key.kind !== "primary") checkLongKey(key, types, add);
    else if (large >= 0 && !(product.allowsLongKeys && parseType(types[large] ?? "").base === "vector"))
      add("error", `${key.name}に、${types[large]} 型のカラム ${key.columns[large]} は使えません`);
    else if (types.reduce((sum, type) => sum + keySize(type), 0) > MAX_KEY) {
      add("error", `${key.name} の大きさが、上限の ${MAX_KEY} バイトを超えます(1 文字を 4 バイトで計算)`);
    }
    if (key.columns.length > product.maxKeyColumns)
      add("error", `${key.name} のカラムは ${product.maxKeyColumns} 個までです`);
  }

  const numbered = t.columns.filter((c) => c.identity !== undefined || isSerial(resolveType(model, c)));
  if (numbered.length > 1) add("error", "自動採番のカラムは、テーブルに 1 つだけ作れます");
  for (const c of numbered) {
    if (!isSerial(resolveType(model, c)) && !keys.some((key) => key.columns[0] === c.name)) {
      add("error", `${c.name}: 自動採番のカラムは、主キーかインデックスの先頭に置いてください`);
    }
  }
}

interface Key {
  kind: "primary" | "unique" | "index";
  /** 画面に出す名前 */
  name: string;
  /** 制約とインデックスの名前。主キーにはない */
  id?: string;
  columns: string[];
}

/**
 * MariaDB の、上限を超えるユニーク制約とインデックス。
 * ユニーク制約は、値の要約(ハッシュ)を使って作られるので、長さに上限がない。
 * インデックスは、1 つのカラムなら、先頭だけのものになる。合わせて上限を超えると失敗する。
 */
function checkLongKey(key: Key, types: string[], add: Add): void {
  if (key.kind === "unique") return;
  if (types.reduce((sum, type) => sum + Math.min(partSize(type), MAX_KEY), 0) > MAX_KEY) {
    add("error", `${key.name} の大きさが、上限の ${MAX_KEY} バイトを超えます(1 文字を 4 バイトで計算)`);
    return;
  }
  types.forEach((type, i) => {
    if (isShortened(type)) {
      add(
        "warning",
        `${key.name} は、${type} 型のカラム ${key.columns[i]} の、先頭の部分だけのものになります`,
      );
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
  if (uniqueKeys(parent).some(isSame)) return true;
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

/** 画面で作るリレーションは、主キーかユニーク制約の並びになる。ユニークなインデックスは選べないので、並びを変えてもらう */
function wrongOrder(parent: Table, r: Relation, product: Product): string {
  const wanted = r.parent.columns;
  const isSameSet = (k: readonly string[]) =>
    k.length === wanted.length && k.every((c) => wanted.includes(c));
  const key = [parent.primaryKey?.columns, ...(parent.uniques ?? []).map((u) => u.columns)].find(
    (k) => k !== undefined && isSameSet(k),
  );
  const index = parent.indexes?.find((i) => i.unique && isSameSet(i.columns.map((c) => c.name)));
  const order = (key ?? index?.columns.map((c) => c.name) ?? []).join(", ");
  const fix = key
    ? "このリレーションを削除して作り直すと、キーと同じ並びになります。名前、子の件数、親を変えたときの動作は、決め直してください"
    : `インデックス ${index?.name} のカラムを外して足し直し、(${wanted.join(", ")}) の並びにしてください`;
  return `参照先の ${parent.name}(${wanted.join(", ")}) は、カラムの並びがキーの (${order}) と違います。${product.label} では外部キーを作るときに失敗します。${fix}`;
}

function checkRelation(model: Model, r: Relation, product: Product, add: Add): void {
  const { parent, child } = relationTables(model, r);
  if (!parent || !child) return;
  const pointsHere = product.refusesSelfReference && pointsToItself(parent, child, r);
  if (!isReferable(parent, r.parent.columns)) {
    add(
      "error",
      `参照先の ${parent.name}(${r.parent.columns.join(", ")}) が、主キーでもユニークでもありません`,
    );
  } else if (!pointsHere && !hasSameOrder(model, parent, r, product)) {
    add("error", wrongOrder(parent, r, product));
  }
  if (pointsHere) {
    add(
      "error",
      `${child.name}(${r.child.columns.join(", ")}) が、自分自身を参照しています。いつも成り立つので意味がなく、${product.label} では外部キーを作るときに失敗します。参照する側に別のカラムを選ぶか、このリレーションを削除してください`,
    );
  }
  if (product.allowsLongKeys) {
    // 値の要約で作ったユニーク制約は参照できず、子の側にも、先頭だけの索引は使えない
    for (const [t, names] of [
      [parent, r.parent.columns],
      [child, r.child.columns],
    ] as const) {
      if (isTooLong(model, t, names)) {
        add("error", `${t.name}(${names.join(", ")}) が長すぎて、外部キーに使えません`);
      }
    }
  }
  r.parent.columns.forEach((name, i) => {
    const from = parent.columns.find((c) => c.name === name);
    const to = child.columns.find((c) => c.name === r.child.columns[i]);
    if (!from || !to) return;
    const [a, b] = [referenceType(resolveType(model, from)), referenceType(resolveType(model, to))];
    if (typeError(a, product) || typeError(b, product) || isLarge(a) || isLarge(b)) return;
    const result = comparable(a, b);
    if (result === "differs") {
      const what = parseType(a).base === parseType(b).base ? "桁数か符号" : "型";
      add("warning", `${parent.name}.${name}(${a})と ${child.name}.${to.name}(${b})は、${what}が違います`);
    }
    if (result !== "impossible") return;
    add(
      "error",
      `${parent.name}.${name}(${a})と ${child.name}.${to.name}(${b})は型が合わず、参照できません。数値は、大きさと符号も同じにしてください`,
    );
  });

  const actions = [r.onDelete, r.onUpdate];
  if (actions.includes("setNull") && hasRequired(child, r))
    add("error", "SET NULL ですが、子のカラムが必須です");
  if (actions.includes("setDefault")) {
    add(
      "warning",
      `SET DEFAULT は、${product.label} では働きません。親を変えると、外部キーの違反で失敗します`,
    );
  }
}
