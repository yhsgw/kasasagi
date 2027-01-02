// 2 つのモデルを比べ、違いを一覧にする。モデルどうしにも、DB から取り込んだものとの比較にも使う。
// 同じと証明できないものと、相手から読めないものは、「違う」とも「同じ」とも言わない。
import { message, TextError } from "../../i18n/message.ts";
import { commentText } from "../dialects/comment.ts";
import type { Skipped } from "../dialects/dialect.ts";
import { dialectOf } from "../dialects/index.ts";
import { type Detail, type NoteCode, TOLD_ONLY } from "../dialects/notes.ts";
import { defaultPrimaryKeyName } from "../dialects/postgresql/check.ts";
import {
  type Column,
  type Database,
  freeName,
  type Index,
  type Item,
  isView,
  itemsOf,
  type Model,
  own,
  type Relation,
  resolveType,
  type Table,
  type Unique,
  type View,
} from "../model.ts";
import { scan } from "../sql/lexer.ts";
import { compareDefaults, sameWords, type Verdict } from "./expression.ts";
import { comparedType } from "./types.ts";

export type ObjectKind =
  "model" | "domain" | "table" | "column" | "primaryKey" | "unique" | "index" | "relation" | "view";

export interface Difference {
  /** 対象と項目から決まる名前。同じ違いなら、いつも同じ */
  id: string;
  /** add は相手だけにあるもの、remove は手元だけにあるもの */
  op: "add" | "remove" | "change" | "rename";
  object: ObjectKind;
  /** 属するテーブルかビュー。両方にあれば、手元の名前 */
  table?: string;
  name: string;
  /** 変わった項目。全体の違いなら省く */
  field?: string;
  mine?: unknown;
  theirs?: unknown;
  /** review は、同じとも違うとも言い切れないもの。unreadable は、相手から読めないので比べられないもの */
  certainty: "sure" | "review" | "unreadable";
  /** 書き方だけの違いに見える。確かではない */
  likelySame?: true;
  /** 比べられない理由になった、取り込みの知らせ */
  because?: Note;
  /** 権限が足りず、相手にあっても見えていないかもしれない */
  hidden?: true;
  /** definition は DB の動きに関わるもの。modelOnly は、DB には残らないもの */
  group: "definition" | "description" | "order" | "modelOnly";
}

/** 取り込みで図にできなかったもの */
export interface Note {
  id: string;
  code: NoteCode;
  name: string;
  /** 同じ対象のものが複数あれば、まとめて並べる */
  details: readonly Detail[];
  /** 人の確認が要るか。版の注意などは、知らせるだけにする */
  review: boolean;
}

export interface Comparison {
  differences: Difference[];
  /** 図にできないので、比べていないもの */
  notes: Note[];
  /** 図の位置だけが違うものの数 */
  moved: number;
  names: Names;
}

/** 相手での名前から、手元の名前を引く表。同じ名前のものは入っていないことがある */
export interface Names {
  /** テーブルとビュー */
  tables: ReadonlyMap<string, string>;
  /** 手元のテーブルかビューの名前ごとの、カラム */
  columns: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

/** 手元の名前と、相手での名前 */
export interface Renames {
  /** テーブルとビュー */
  tables: ReadonlyMap<string, string>;
  /** 手元のテーブルの名前ごとの、カラム */
  columns: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

export interface CompareOptions {
  /** 相手が、DB の定義から作ったモデルか、編集したモデルか */
  from: "model" | "database";
  /** 取り込みで図にできなかったものの一覧 */
  skipped?: readonly Skipped[];
  /** 相手の全部は見えていないかもしれない */
  partial?: boolean;
  renames?: Renames;
  /** 相手が、手元の前の内容か。改名の向きが、ほかの相手とは逆になる */
  history?: boolean;
}

/**
 * 手元では、改名したほかのものが同じ名前を使っている、相手だけのもの。名前の後ろにこの印を付けて区別する。
 * 名前に制御文字は使えないので、ほかの名前とは重ならない
 */
const REUSED = "\u0000";
const plainName = (name: string): string => name.replace(REUSED, "");

/** 決めた改名と、相手の名前の一覧から、使い回された名前を探す */
function reusedNames(renames: ReadonlyMap<string, string> | undefined, theirs: Iterable<string>): string[] {
  if (!renames || renames.size === 0) return [];
  const targets = new Set(renames.values());
  return [...theirs].filter((name) => renames.has(name) && !targets.has(name));
}

/** 名前を id に入れる形。点などを含む名前は引用符で囲み、別のものと重ならないようにする */
export const idName = (name: string): string =>
  /^[\p{L}\p{N}_$-]+$/u.test(name) ? name : JSON.stringify(name);
const idOf = (object: string, path: readonly string[], field?: string): string =>
  [object, ...(path.length > 0 ? [path.map(idName).join(".")] : []), ...(field ? [field] : [])].join(":");

/** 違いの id。対象と項目だけで決まる */
export function idFor(d: Pick<Difference, "object" | "table" | "name" | "field">): string {
  const path = d.object === "model" || d.object === "primaryKey" ? [] : [d.name];
  return idOf(d.object, d.table === undefined ? path : [d.table, ...path], d.field);
}

/** 知らせるだけのもの。作成者は接続した人の名前と同じことがあるので、名前を持たない */
const INFORMATION: readonly NoteCode[] = [
  "databaseVersion",
  "definer",
  "partition",
  "notChecked",
  ...TOLD_ONLY,
];

/** 確認済みの記録に入るので、変えない */
const WAL_ID = "note:wal:反映前の変更";

export function notesFrom(skipped: readonly Skipped[]): Note[] {
  // 名前には「テーブル.カラム」のように、はじめから点が入る
  const plain = (name: string) => (/^[\p{L}\p{N}_$.-]+$/u.test(name) ? name : JSON.stringify(name));
  const groups = Map.groupBy(skipped, ({ code, name }) => {
    if (code === "wal") return WAL_ID;
    return code === "definer" ? `note:${code}` : `note:${code}:${plain(name)}`;
  });
  return [...groups].map(([id, same]) => {
    const { code, name } = same[0] as Skipped;
    return {
      id,
      code,
      name: code === "definer" ? "" : name,
      details: code === "definer" ? [] : same.map((s) => s.detail).filter((d) => d !== ""),
      review: !INFORMATION.includes(code),
    };
  });
}

/** 図にできなかったために、相手に「ない」ように見えるもの */
const REASONS = {
  table: [
    "table",
    "virtualTable",
    "externalTable",
    "notTable",
    "snapshot",
    "partition",
    "statement",
    "sequence",
  ],
  view: ["view", "materializedView", "temporaryView", "statement"],
  sql: ["viewDefinition", "legacyView"],
  viewColumns: ["viewColumns", "viewError"],
  key: ["index", "constraint", "primaryKey"],
  relation: ["foreignKey"],
  action: ["foreignKeyAction"],
  default: ["default", "generated"],
} as const satisfies Record<string, readonly NoteCode[]>;

/** 名前の大文字と小文字を区別しない DB か */
export const foldsNames = (database: Database, object: "table" | "column"): boolean =>
  database === "mysql" ||
  database === "mariadb" ||
  database === "sqlite" ||
  (database === "bigquery" && object === "column");

interface Paired<T> {
  pairs: [mine: T, theirs: T][];
  gone: T[];
  came: T[];
}

/** 同じ名前のものを組にする。区別しない DB では、大文字と小文字だけが違うものも組にする */
function pair<T>(
  mine: readonly T[],
  theirs: readonly T[],
  nameOf: (item: T, side: "mine" | "theirs") => string,
  folds: boolean,
): Paired<T> {
  const left = new Map(theirs.map((t) => [nameOf(t, "theirs"), t]));
  const pairs = new Map<T, T>();
  const match = (key: (name: string) => string) => {
    const byKey = Map.groupBy(left.keys(), key);
    for (const m of mine) {
      const names = pairs.has(m) ? undefined : byKey.get(key(nameOf(m, "mine")));
      const [name] = names ?? [];
      const found = name === undefined || names?.length !== 1 ? undefined : left.get(name);
      if (name === undefined || found === undefined) continue;
      pairs.set(m, found);
      left.delete(name);
    }
  };
  match((name) => name);
  if (folds) match((name) => name.toLowerCase());
  return {
    pairs: mine.flatMap((m): [T, T][] => {
      const t = pairs.get(m);
      return t === undefined ? [] : [[m, t]];
    }),
    gone: mine.filter((m) => !pairs.has(m)),
    came: [...left.values()],
  };
}

/** ユニーク制約かインデックス */
interface Key {
  name: string;
  object: "unique" | "index";
  /** 名前を除いた中身 */
  text: string;
  value: Unique | Index;
}

export function compareModels(mine: Model, theirs: Model, options: CompareOptions): Comparison {
  if (mine.database !== theirs.database) throw new TextError(message("compare.differentDatabases"));
  return new Comparer(mine, theirs, options).run();
}

type Found = Pick<Difference, "op" | "object" | "name"> & Partial<Difference>;

class Comparer {
  private readonly found: Difference[] = [];
  private readonly notes: Note[];
  private readonly byName: Map<string, Note[]>;
  private readonly used = new Set<Note>();
  private readonly mine: Model;
  private readonly theirs: Model;
  private readonly options: CompareOptions;
  private readonly database: Database;
  private readonly exact: boolean;
  private readonly mysql: boolean;
  private readonly schemas: readonly string[];
  /** 相手のテーブルの名前から、手元の名前を引く */
  private readonly tableNames = new Map<string, string>();
  /** 手元のテーブルの名前ごとに、相手のカラムの名前から、手元の名前を引く */
  private readonly columnNames = new Map<string, Map<string, string>>();

  constructor(mine: Model, theirs: Model, options: CompareOptions) {
    this.database = mine.database;
    this.mysql = mine.database === "mysql" || mine.database === "mariadb";
    this.schemas = [mine.schema ?? "public", theirs.schema ?? "public"];
    this.exact = options.from === "model";
    this.mine = this.exact ? mine : withoutSerial(mine);
    this.theirs = this.exact ? theirs : withoutSerial(theirs);
    this.options = options;
    this.notes = notesFrom(options.skipped ?? []);
    this.byName = Map.groupBy(this.notes, (n) => n.name);
  }

  run(): Comparison {
    const { mine, theirs, options } = this;
    const theirNames = itemsOf(theirs).map((t) => t.name);
    for (const name of reusedNames(options.renames?.tables, theirNames))
      this.tableNames.set(name, `${name}${REUSED}`);
    for (const [from, to] of options.renames?.tables ?? []) this.tableNames.set(to, from);
    if (this.exact) this.settings();

    const nameOf = (t: Item, side: "mine" | "theirs") => (side === "mine" ? t.name : this.tableOf(t.name));
    const folds = foldsNames(this.database, "table");
    const tables = pair<Table>(mine.tables, theirs.tables, nameOf, folds);
    const views = pair<View>(mine.views, theirs.views, nameOf, folds);
    for (const [m, t] of [...tables.pairs, ...views.pairs]) this.tableNames.set(t.name, m.name);

    for (const t of tables.came) this.add({ op: "add", object: "table", name: t.name, theirs: t });
    for (const t of tables.gone)
      this.add({ op: "remove", object: "table", name: t.name, mine: t, ...this.lost("table", t.name) });
    // 編集は変えたところだけを作り直すので、開いている間の比較では、ほとんどが同じオブジェクトのまま
    const alike = this.exact && mine.domains === theirs.domains && mine.schema === theirs.schema;
    const changed = tables.pairs.filter(([m, t]) => !(alike && m === t));
    for (const [m, t] of changed) this.columns(m, t);
    for (const [m, t] of changed) this.table(m, t);
    this.relations();
    for (const v of views.came) this.add({ op: "add", object: "view", name: v.name, theirs: v });
    for (const v of views.gone)
      this.add({ op: "remove", object: "view", name: v.name, mine: v, ...this.lost("view", v.name) });
    for (const [m, t] of views.pairs) if (!(alike && m === t)) this.view(m, t);

    return {
      differences: this.found,
      notes: this.notes.filter((n) => !this.used.has(n)),
      moved: this.exact ? this.moved() : 0,
      names: { tables: this.tableNames, columns: this.columnNames },
    };
  }

  private add(d: Found): void {
    const { name, field, object, ...rest } = d;
    const table = d.table === undefined ? undefined : plainName(d.table);
    const id = idFor({
      object,
      name,
      ...(table === undefined ? {} : { table }),
      ...(field === undefined ? {} : { field }),
    });
    // 使い回された名前のテーブルでは、消したリレーションと今のリレーションの id が重なる
    this.found.push({
      id: table === d.table ? id : `${id}:reused`,
      op: rest.op,
      object,
      ...(table === undefined ? {} : { table }),
      name,
      ...(field === undefined ? {} : { field }),
      ...("mine" in rest ? { mine: rest.mine } : {}),
      ...("theirs" in rest ? { theirs: rest.theirs } : {}),
      certainty: rest.certainty ?? "sure",
      ...(rest.likelySame ? { likelySame: true } : {}),
      ...(rest.because ? { because: rest.because } : {}),
      ...(rest.hidden ? { hidden: true } : {}),
      group: rest.group ?? "definition",
    });
  }

  /** 相手での名前を、手元の名前にする */
  private tableOf(name: string): string {
    return this.tableNames.get(name) ?? name;
  }
  private columnOf(table: string, name: string): string {
    return this.columnNames.get(table)?.get(name) ?? name;
  }

  /** 図にできなかったものの中に、同じ名前のものがあれば、比べられないとする */
  private lost(reason: keyof typeof REASONS, ...names: string[]): Partial<Difference> {
    const codes: readonly NoteCode[] = REASONS[reason];
    const because = names.flatMap((n) => this.byName.get(n) ?? []).find((n) => codes.includes(n.code));
    if (because) {
      this.used.add(because);
      return { certainty: "unreadable", because };
    }
    return this.options.partial ? { certainty: "unreadable", hidden: true } : {};
  }

  private settings(): void {
    const { mine, theirs } = this;
    const model = (field: "name" | "schema", group: Difference["group"]) => {
      if (mine[field] === theirs[field]) return;
      this.add({
        op: "change",
        object: "model",
        name: "",
        field,
        mine: mine[field],
        theirs: theirs[field],
        group,
      });
    };
    model("name", "modelOnly");
    model("schema", "definition");
    const group = "modelOnly" as const;
    const { pairs, gone, came } = pair(mine.domains, theirs.domains, (d) => d.name, false);
    for (const d of came) this.add({ op: "add", object: "domain", name: d.name, theirs: d, group });
    for (const d of gone) this.add({ op: "remove", object: "domain", name: d.name, mine: d, group });
    for (const [m, t] of pairs) {
      const change = (field: string, a: unknown, b: unknown, more: Partial<Difference> = {}) =>
        this.add({ op: "change", object: "domain", name: m.name, field, mine: a, theirs: b, group, ...more });
      if (this.typeOf(mine, m.type) !== this.typeOf(theirs, t.type))
        change("type", m.type, t.type, { group: "definition" });
      if (m.comment !== t.comment) change("description", m.comment, t.comment, { group: "description" });
    }
  }

  private moved(): number {
    const { mine, theirs } = this;
    return itemsOf(theirs).filter((t) => {
      const [a, b] = [own(mine.layout, this.tableOf(t.name)), own(theirs.layout, t.name)];
      return a !== undefined && b !== undefined && (a.x !== b.x || a.y !== b.y);
    }).length;
  }

  private typeOf(model: Model, type: string): string {
    return comparedType(this.database, type, [model.schema ?? "public"]);
  }

  private description(
    m: Item | Column,
    t: Item | Column,
    where: Pick<Found, "object" | "name" | "table">,
  ): void {
    const [a, b] = [commentText(m), commentText(t)];
    if (a !== b)
      this.add({ op: "change", ...where, field: "description", mine: a, theirs: b, group: "description" });
  }

  /** 決めた改名は確かな違い。大文字と小文字だけの違いは、DB が書き換えたのかもしれない */
  private renamed(
    object: "table" | "column" | "view",
    m: string,
    t: string,
    decided: string | undefined,
    table?: string,
  ): void {
    if (m === t) return;
    this.add({
      op: "rename",
      object,
      ...(table === undefined ? {} : { table }),
      name: m,
      field: "name",
      mine: m,
      theirs: t,
      certainty: decided === t ? "sure" : "review",
    });
  }

  /** 相手のカラムの名前から、手元の名前を引けるようにする */
  private nameColumns(table: string, t: Item, decided: ReadonlyMap<string, string> | undefined): void {
    const names = new Map<string, string>();
    const theirs = t.columns.map((c) => c.name);
    for (const name of reusedNames(decided, theirs)) names.set(name, `${name}${REUSED}`);
    for (const [from, to] of decided ?? []) names.set(to, from);
    this.columnNames.set(table, names);
  }

  private columns(m: Table, t: Table): void {
    const { mine, theirs, options } = this;
    const table = m.name;
    this.renamed("table", m.name, t.name, options.renames?.tables.get(m.name));
    this.description(m, t, { object: "table", name: m.name });
    const decided = options.renames?.columns.get(m.name);
    this.nameColumns(table, t, decided);
    const nameOf = (c: Column, side: "mine" | "theirs") =>
      side === "mine" ? c.name : this.columnOf(table, c.name);
    const { pairs, gone, came } = pair(m.columns, t.columns, nameOf, foldsNames(this.database, "column"));
    for (const [a, b] of pairs) this.columnNames.get(table)?.set(b.name, a.name);

    for (const c of came) this.add({ op: "add", object: "column", table, name: c.name, theirs: c });
    for (const c of gone)
      this.add({ op: "remove", object: "column", table, name: c.name, mine: c, ...this.lost("table") });
    for (const [a, b] of pairs) {
      const change = (field: string, x: unknown, y: unknown, more: Partial<Difference> = {}) =>
        this.add({ op: "change", object: "column", table, name: a.name, field, mine: x, theirs: y, ...more });
      this.renamed("column", a.name, b.name, decided?.get(a.name), table);
      const [x, y] = [resolveType(mine, a), resolveType(theirs, b)];
      const [type, other] = [this.typeOf(mine, x), this.typeOf(theirs, y)];
      if (this.exact && a.domain !== b.domain) {
        const group = type === other ? "modelOnly" : "definition";
        change("type", a.domain ?? x, b.domain ?? y, { group });
      } else if (type !== other && !(this.exact && a.domain !== undefined)) change("type", x, y);
      if (this.required(m, a) !== this.required(t, b))
        change("notNull", this.required(m, a), this.required(t, b));
      if (a.identity !== b.identity) change("identity", a.identity, b.identity);
      const defaults = (as: string) => compareDefaults(this.database, as, a.default, b.default, this.schemas);
      const first = defaults(type);
      // 型も違うなら、どちらの型で見ても同じときだけ、同じとする
      const verdict = first === "same" && type !== other ? defaults(other) : first;
      if (verdict !== "same") {
        const missing = b.default === undefined ? this.lost("default", `${t.name}.${b.name}`) : {};
        // カラムが見えていれば、デフォルトも見えている。権限のせいにはしない
        change("default", a.default, b.default, missing.because ? missing : judged(verdict));
      }
      this.description(a, b, { object: "column", table, name: a.name });
    }

    const known = new Set(pairs.map(([a]) => a.name));
    const [order, other] = [
      m.columns.map((c) => c.name).filter((n) => known.has(n)),
      t.columns.map((c) => this.columnOf(table, c.name)).filter((n) => known.has(n)),
    ];
    if (order.join("\n") !== other.join("\n")) {
      this.add({
        op: "change",
        object: "table",
        name: table,
        field: "columnOrder",
        mine: order,
        theirs: other,
        group: "order",
      });
    }
  }

  private required(t: Table, c: Column): boolean {
    return c.notNull === true || impliedRequired(this.database, t, c);
  }

  private table(m: Table, t: Table): void {
    this.primaryKey(m, t);
    this.storage("table", m, t);
    this.keys(m, t);
  }

  private primaryKey(m: Table, t: Table): void {
    const [a, b] = [m.primaryKey, t.primaryKey];
    const key = { object: "primaryKey", table: m.name, name: "" } as const;
    if (!a || !b) {
      if (b) this.add({ op: "add", ...key, theirs: b });
      if (a) this.add({ op: "remove", ...key, mine: a, ...this.lost("key", `${t.name}.PRIMARY`) });
      return;
    }
    if (a.columns.join("\n") !== b.columns.map((c) => this.columnOf(m.name, c)).join("\n")) {
      this.add({ op: "change", ...key, mine: a, theirs: b, ...this.unseen() });
      return;
    }
    // MySQL、MariaDB、BigQuery には、主キーの名前がない
    if (!this.exact && this.database !== "postgresql" && this.database !== "sqlite") return;
    // 既定の名前かどうかは、両側とも、改名したあとのテーブルの名前で見る。書いてある名前は、改名しても変わらない
    const renamed = this.options.history ? m.name : t.name;
    const nameOf = (x: Table) =>
      x.primaryKey?.name === defaultPrimaryKeyName(renamed) && this.database === "postgresql"
        ? undefined
        : x.primaryKey?.name;
    if (nameOf(m) !== nameOf(t)) {
      this.add({ op: "change", ...key, field: "name", mine: nameOf(m), theirs: nameOf(t) });
    }
  }

  /** 一部のカラムしか見えていないと、キーの中身も違って見える */
  private unseen(): Partial<Difference> {
    return this.options.partial ? { certainty: "unreadable", hidden: true } : {};
  }

  /** パーティションとクラスタリング */
  private storage(object: "table" | "view", m: Item, t: Item): void {
    if (!dialectOf(this.mine).storage) return;
    const theirs = partitionWith(this.database, t.partitionBy, t.columns, (c) => this.columnOf(m.name, c));
    const verdict = compareDefaults(this.database, "", m.partitionBy, theirs);
    const change = (field: string, mine: unknown, theirs: unknown, more: Partial<Difference> = {}) =>
      this.add({ op: "change", object, name: m.name, field, mine, theirs, ...more });
    if (verdict !== "same") change("partitionBy", m.partitionBy, t.partitionBy, judged(verdict));
    const [a, b] = [m.clusterBy, t.clusterBy?.map((c) => this.columnOf(m.name, c))].map((c) =>
      c?.join("\n").toLowerCase(),
    );
    if (a !== b) change("clusterBy", m.clusterBy, t.clusterBy);
  }

  private keysOf(item: Item, table: string, side: "mine" | "theirs"): Key[] {
    const name = (c: string) => (side === "mine" ? c : this.columnOf(table, c));
    const columns = (list: { name: string; order?: string | undefined }[]) =>
      list.map((c) => `${name(c.name)}${c.order === "desc" ? " desc" : ""}`).join("\n");
    const uniques = isView(item) ? [] : (item.uniques ?? []);
    return [
      ...uniques.map(
        (u): Key => ({
          name: u.name,
          object: "unique",
          text: columns(u.columns.map((c) => ({ name: c }))),
          value: u,
        }),
      ),
      ...(item.indexes ?? []).map(
        (i): Key => ({
          name: i.name,
          // MySQL と MariaDB では、ユニーク制約とユニークなインデックスは同じもの
          object: this.mysql && i.unique ? "unique" : "index",
          text: `${i.unique && !this.mysql ? "unique " : ""}${columns(i.columns)}`,
          value: i,
        }),
      ),
    ];
  }

  private keys(m: Item, t: Item): void {
    const [mine, theirs] = [this.keysOf(m, m.name, "mine"), this.keysOf(t, m.name, "theirs")];
    // MySQL と MariaDB は、外部キーのカラムに必ずインデックスを作る。名前も、あるかどうかも、DB が決める
    const automatic = this.mysql && !this.exact ? this.foreignKeyColumns(m.name) : new Set<string>();
    const written = (k: Key) => !(k.object === "index" && automatic.has(k.text));
    const folds = foldsNames(this.database, "table");
    const fold = (k: Key) => (folds ? k.name.toLowerCase() : k.name);
    // 相手に同じ名前の別のキーがあれば、自動のものも出す。隠すと、名前が重なって取り入れられない理由が分からない
    const listed = (keys: readonly Key[], others: readonly Key[]) => {
      const names = new Set(others.filter(written).map(fold));
      return keys.filter((k) => written(k) || names.has(fold(k)));
    };
    const textOf = (k: Key) => `${k.object} ${k.text}`;
    const table = m.name;
    const { pairs, gone, came } = pair(listed(mine, theirs), listed(theirs, mine), (k) => k.name, folds);
    const twins = onlyTwins(gone, came, textOf);
    for (const k of came) {
      if (![...twins.values()].includes(k))
        this.add({ op: "add", object: k.object, table, name: k.name, theirs: k.value });
    }
    for (const [a, b] of pairs) {
      if (textOf(a) !== textOf(b))
        this.add({
          op: "change",
          object: a.object,
          table,
          name: a.name,
          mine: a.value,
          theirs: b.value,
          ...this.unseen(),
        });
    }
    for (const k of gone) {
      const twin = twins.get(k);
      if (twin)
        this.add({
          op: "rename",
          object: k.object,
          table,
          name: k.name,
          field: "name",
          mine: k.name,
          theirs: twin.name,
        });
      else
        this.add({
          op: "remove",
          object: k.object,
          table,
          name: k.name,
          mine: k.value,
          ...this.lost("key", k.name, `${t.name}.${k.name}`),
        });
    }
  }

  /** 両方で外部キーになっている、カラムの組 */
  private foreignKeyColumns(table: string): Set<string> {
    const of = (model: Model, name: (r: Relation) => string, column: (c: string) => string) =>
      new Set(
        model.relations.filter((r) => name(r) === table).map((r) => r.child.columns.map(column).join("\n")),
      );
    const mine = of(
      this.mine,
      (r) => r.child.table,
      (c) => c,
    );
    return shared(
      mine,
      of(
        this.theirs,
        (r) => this.tableOf(r.child.table),
        (c) => this.columnOf(table, c),
      ),
    );
  }

  private relations(): void {
    const child = (r: Relation, side: "mine" | "theirs") =>
      side === "mine" ? r.child.table : this.tableOf(r.child.table);
    // 制約の名前は、子のテーブルの中で一意
    const nameOf = (r: Relation, side: "mine" | "theirs") => JSON.stringify([child(r, side), r.name]);
    const { pairs, gone, came } = pair(
      this.mine.relations,
      this.theirs.relations,
      nameOf,
      foldsNames(this.database, "table"),
    );
    const ends = (r: Relation, side: "mine" | "theirs") => {
      const [p, c] = [side === "mine" ? r.parent.table : this.tableOf(r.parent.table), child(r, side)];
      const column = (t: string, n: string) => (side === "mine" ? n : this.columnOf(t, n));
      const columns = r.child.columns.map(
        (n, i) => `${column(c, n)}\n${column(p, r.parent.columns[i] ?? "")}`,
      );
      return JSON.stringify([c, p, columns.sort()]);
    };
    const actions = (r: Relation) =>
      [r.onDelete, r.onUpdate].map((a) => (this.isDefaultAction(a) ? "" : a)).join();
    const textOf = (r: Relation, side: "mine" | "theirs") => `${ends(r, side)} ${actions(r)}`;
    const twins = onlyTwins(gone, came, textOf);
    const taken = new Set(twins.values());
    for (const r of came) {
      if (!taken.has(r))
        this.add({ op: "add", object: "relation", table: child(r, "theirs"), name: r.name, theirs: r });
    }
    const cardinality = (m: Relation, t: Relation) => {
      if (!this.exact || m.childCardinality === t.childCardinality) return;
      const [mine, theirs] = [m.childCardinality, t.childCardinality];
      this.add({
        op: "change",
        object: "relation",
        table: m.child.table,
        name: m.name,
        field: "childCardinality",
        mine,
        theirs,
        group: "modelOnly",
      });
    };
    for (const [m, t] of pairs) {
      const relation = {
        object: "relation",
        table: m.child.table,
        name: m.name,
        mine: m,
        theirs: t,
      } as const;
      if (textOf(m, "mine") !== textOf(t, "theirs")) {
        const unread =
          ends(m, "mine") === ends(t, "theirs")
            ? this.lost("action", `${t.child.table}.${t.name}`)
            : this.unseen();
        this.add({ op: "change", ...relation, ...unread });
      }
      cardinality(m, t);
    }
    for (const r of gone) {
      const relation = { object: "relation", table: r.child.table, name: r.name } as const;
      const twin = twins.get(r);
      if (twin) {
        this.add({ op: "rename", ...relation, field: "name", mine: r.name, theirs: twin.name });
        cardinality(r, twin);
      } else
        this.add({
          op: "remove",
          ...relation,
          mine: r,
          ...this.lost("relation", `${r.child.table}.${r.name}`),
        });
    }
  }

  /** 書かないのと同じ動作か */
  private isDefaultAction(action: string | undefined): boolean {
    if (action === undefined || action === "noAction") return true;
    // MySQL と MariaDB の InnoDB では、RESTRICT と NO ACTION は同じ働き
    return action === "restrict" && this.mysql && !this.exact;
  }

  private view(m: View, t: View): void {
    const { database } = this;
    this.renamed("view", m.name, t.name, this.options.renames?.tables.get(m.name));
    const change = (field: string, mine: unknown, theirs: unknown, more: Partial<Difference> = {}) =>
      this.add({ op: "change", object: "view", name: m.name, field, mine, theirs, ...more });
    for (const field of [
      "materialized",
      "security",
      "checkOption",
      "autoRefresh",
      "refreshMinutes",
      "stalenessMinutes",
      "nonIncremental",
    ] as const) {
      const value = (v: View) => (field === "refreshMinutes" && v[field] === 30 ? undefined : v[field]);
      if (value(m) !== value(t)) change(field, m[field], t[field]);
    }
    // 中身が入っているかは、作ったあとの更新で変わる
    if (this.exact && m.noData !== t.noData) change("noData", m.noData, t.noData);
    const decided = this.options.renames?.columns.get(m.name);
    this.nameColumns(m.name, t, decided);
    this.storage("view", m, t);
    for (const [from, to] of decided ?? []) this.renamed("column", from, to, to, m.name);
    const names = (list: readonly string[]) =>
      foldsNames(database, "column") ? list.join("\n").toLowerCase() : list.join("\n");
    const [mine, theirs] = [
      m.columns.map((c) => c.name),
      t.columns.map((c) => this.columnOf(m.name, c.name)),
    ];
    if (m.columns.length > 0 && names(mine) !== names(theirs)) {
      change(
        "columns",
        m.columns,
        t.columns,
        t.columns.length === 0 ? { certainty: "unreadable", ...this.lost("viewColumns", t.name) } : {},
      );
    }
    if (this.exact || !this.mysql) {
      this.description(m, t, { object: "view", name: m.name });
      // BigQuery のマテリアライズドビューは、カラムの説明を持てない
      if (this.exact || !(database === "bigquery" && t.materialized)) {
        const known = new Map(t.columns.map((c, i) => [theirs[i], c]));
        for (const c of m.columns) {
          const other = known.get(c.name);
          if (other) this.description(c, other, { object: "column", table: m.name, name: c.name });
        }
      }
    }
    const [a, b] = [m.sql.join("\n").trim(), t.sql.join("\n").trim()];
    if (a !== b) {
      if (b === "" && !this.exact)
        change("sql", m.sql, t.sql, { certainty: "unreadable", ...this.lost("sql", t.name) });
      else {
        const verdict = compareQueries(database, a, b, this.exact);
        if (verdict !== "same") change("sql", m.sql, t.sql, judged(verdict));
      }
    }
    this.keys(m, t);
  }
}

/** 必須と書いていなくても、DB で必須になるカラムか */
export function impliedRequired(database: Database, t: Table, c: Column): boolean {
  if (database === "bigquery") return false;
  return (
    t.primaryKey?.columns.includes(c.name) === true ||
    c.identity !== undefined ||
    /^(small|big)?serial$/.test(comparedType(database, c.type ?? ""))
  );
}

/** パーティションの式で使うカラムを、別の名前にする。同じ名前なら、式をそのまま返す */
export function partitionWith(
  database: Database,
  expression: string | undefined,
  columns: readonly { name: string }[],
  nameOf: (column: string) => string,
): string | undefined {
  const { storage } = dialectOf({ database });
  const used = expression === undefined ? undefined : storage?.columnOf(expression);
  // BigQuery のカラムの名前は、大文字と小文字を区別しない
  const column = columns.find((c) => c.name.toLowerCase() === used?.toLowerCase())?.name;
  if (!storage || expression === undefined || column === undefined) return expression;
  const name = nameOf(column);
  return name === column ? expression : storage.withColumn(expression, name);
}

/** 両方にあるもの */
export const shared = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>): Set<T> =>
  new Set([...a].filter((x) => b.has(x)));

const judged = (verdict: Verdict): Partial<Difference> =>
  verdict === "different"
    ? {}
    : { certainty: "review", ...(verdict === "likely" ? { likelySame: true as const } : {}) };

/** 名前のほかが同じ組のうち、お互いに 1 つに決まるもの。text は、名前を除いた中身 */
function onlyTwins<T>(
  gone: readonly T[],
  came: readonly T[],
  text: (item: T, side: "mine" | "theirs") => string,
): Map<T, T> {
  const [left, right] = [
    Map.groupBy(gone, (g) => text(g, "mine")),
    Map.groupBy(came, (c) => text(c, "theirs")),
  ];
  const twins = new Map<T, T>();
  for (const [key, [mine, ...others]] of left) {
    const [theirs, ...rest] = right.get(key) ?? [];
    if (mine && theirs && others.length + rest.length === 0) twins.set(mine, theirs);
  }
  return twins;
}

/** SELECT 文を比べる。空白とコメントのほかが同じなら、同じとする */
export function compareQueries(database: Database, a: string, b: string, exact: boolean): Verdict {
  const { syntax, names, rewrites } = dialectOf({ database }).views;
  const words = (sql: string, fold: boolean) =>
    [...scan(sql, syntax)]
      .filter((t) => t.kind !== "comment")
      .map((t) => `${t.kind} ${fold && t.kind === "word" ? t.value : t.text}`)
      .join("\n");
  if (words(a, names !== "exact") === words(b, names !== "exact")) return "same";
  if (a === "" || b === "") return "review";
  if (words(a, true) === words(b, true)) return "likely";
  if (!rewrites || exact) return "different";
  return sameWords(database, a, b) ? "likely" : "review";
}

/** MySQL と MariaDB の serial を、DB に入ったときの形にする */
export function withoutSerial(model: Model): Model {
  if (model.database !== "mysql" && model.database !== "mariadb") return model;
  const isSerial = (c: Column) => /^serial$/i.test(resolveType(model, c).trim());
  if (!model.tables.some((t) => t.columns.some(isSerial))) return model;
  return {
    ...model,
    tables: model.tables.map((t) => {
      const uniques = [...(t.uniques ?? [])];
      const columns = t.columns.map((c): Column => {
        if (!isSerial(c)) return c;
        const { domain: _, ...rest } = c;
        const taken = [...uniques, ...(t.indexes ?? [])].map((k) => k.name);
        uniques.push({ name: freeName(c.name, taken), columns: [c.name] });
        return { ...rest, type: "bigint unsigned", notNull: true, identity: "byDefault" };
      });
      return columns.some((c, i) => c !== t.columns[i]) ? { ...t, columns, uniques } : t;
    }),
  };
}
