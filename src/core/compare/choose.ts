// どの違いを取り入れられるか、1 つを選ぶとほかに何が要るかを決める。
// 要るものも必ず違いの 1 件として選ぶので、選んだ件数と、実際に変わるものが一致する。
import { message, TextError } from "../../i18n/message.ts";
import { parseComment } from "../dialects/comment.ts";
import { dialectOf } from "../dialects/index.ts";
import { isReferable, uniqueKeys } from "../dialects/keys.ts";
import {
  type Column,
  type Index,
  type Item,
  isIndex,
  isView,
  itemsOf,
  MATERIALIZED_ONLY,
  type Model,
  PLAIN_ONLY,
  type PrimaryKey,
  type Relation,
  relationKey,
  type Table,
  type Unique,
  type View,
} from "../model.ts";
import {
  type Comparison,
  type Difference,
  foldsNames,
  impliedRequired,
  type Names,
  type ObjectKind,
  type Renames,
  withoutSerial,
} from "./diff.ts";
import { compareWith, contentOf, type Other, type Report, type Target } from "./evaluate.ts";
import { orderNeeds } from "./key-order.ts";
import { isBroken, type KeyRule, keyRules } from "./key-rules.ts";

/**
 * 取り入れる操作を付けられる相手か。開いている間の自分と、衝突した相手には付けない。
 * checked から取り入れるのは、ほかの変更を戻すこと
 */
export const canAdopt = ({ kind }: Pick<Target, "kind">): boolean =>
  kind === "database" || kind === "file" || kind === "model" || kind === "checked";

/**
 * 取り入れられない理由。
 * hidden は権限が足りず見えないだけかもしれないもの、unreadable は相手から読めないもの、undecided は改名の候補、
 * reviewed は確認済み、unlisted は一覧に出していないもの、taken は名前がほかのもので使われているもの、
 * inUse は手元に残るものが使っているもの
 */
export type Refusal = "hidden" | "unreadable" | "undecided" | "reviewed" | "unlisted" | "taken" | "inUse";
export interface Blocked {
  reason: Refusal;
  /** 理由が、一緒に取り入れるはずの別の違いにあれば、その違い */
  because?: Difference;
}

/** 比べた結果から作る、取り入れるための表。作ったときのモデルにだけ使える */
export interface Plan {
  readonly mine: Model;
  readonly other: Other;
  readonly renames: Renames;
  readonly found: Comparison;
  /** 一覧に出ていないものも含む、すべての違い */
  readonly differences: ReadonlyMap<string, Difference>;
  /** 一緒に取り入れるもの */
  readonly needs: ReadonlyMap<string, readonly string[]>;
  /** これがないと取り入れられないもの。needs の逆 */
  readonly dependents: ReadonlyMap<string, readonly string[]>;
  /** リレーションと、参照先のキーを、一緒に取り入れる決まり */
  readonly rules: readonly KeyRule[];
  readonly blocked: ReadonlyMap<string, Blocked>;
  /** 初めから選んでおくもの */
  readonly initial: ReadonlySet<string>;
}

/** 一緒に取り入れるものを、すべてたどる */
function reach(from: Iterable<string>, next: ReadonlyMap<string, readonly string[]>): Set<string> {
  const seen = new Set(from);
  for (const id of seen) for (const n of next.get(id) ?? []) seen.add(n);
  return seen;
}

/** 選ぶ。要るものも一緒に選び、取り入れられないものは選ばない */
export function choose(plan: Plan, chosen: ReadonlySet<string>, ids: Iterable<string>): Set<string> {
  const wanted = [...ids].filter((id) => plan.differences.has(id) && !plan.blocked.has(id));
  const next = new Set([...chosen, ...reach(wanted, plan.needs)]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const rule of plan.rules) {
      if (!isBroken(rule, next)) continue;
      const more = rule.any.find((id) => !plan.blocked.has(id));
      if (more === undefined) continue;
      for (const id of reach([more], plan.needs)) next.add(id);
      changed = true;
    }
  }
  return next;
}

/** ids と、それがないと取り入れられないものを、すべて外す */
function without(
  { dependents, rules }: Pick<Plan, "dependents" | "rules">,
  chosen: Iterable<string>,
  ids: Iterable<string>,
): Set<string> {
  const left = new Set(chosen);
  const drop = (gone: Iterable<string>) => {
    for (const id of reach(gone, dependents)) left.delete(id);
  };
  drop(ids);
  for (let changed = true; changed; ) {
    changed = false;
    for (const rule of rules) {
      if (!isBroken(rule, left)) continue;
      drop(rule.when);
      changed = true;
    }
  }
  return left;
}

/** 外す。それがないと取り入れられないものも、一緒に外す */
export function unchoose(plan: Plan, chosen: ReadonlySet<string>, ids: Iterable<string>): Set<string> {
  return without(plan, chosen, ids);
}

export const everything = (plan: Plan): Set<string> => choose(plan, new Set(), plan.differences.keys());

/** 利用者が選んだか外したもの。content は、そのときの両側の内容 */
export interface Choice {
  content: string;
  on: boolean;
}

/**
 * 利用者が決めたものはそのまま、ほかは初めの選択にする。
 * 決めたあとで内容の変わったものは、選ばない。outdated は、そうして外したもの
 */
export function settle(
  plan: Plan,
  choices: ReadonlyMap<string, Choice>,
): { chosen: Set<string>; outdated: string[] } {
  const outdated: string[] = [];
  const off: string[] = [];
  const on: string[] = [];
  for (const [id, d] of plan.differences) {
    const choice = choices.get(id);
    if (choice === undefined) {
      if (plan.initial.has(id)) on.push(id);
    } else if (choice.content !== contentOf(d)) {
      if (choice.on && !plan.blocked.has(id)) outdated.push(id);
      off.push(id);
    } else (choice.on ? on : off).push(id);
  }
  const open = on.filter((id) => !plan.blocked.has(id));
  // 外したものが要るものは選ばない。外したことのほうを優先する
  const chosen = unchoose(plan, choose(plan, new Set(), open), off);
  return { chosen, outdated };
}

/** report は一覧に出しているもの。そこにない違いは、取り入れない */
export function planOf(mine: Model, other: Other, renames: Renames, found: Comparison, report: Report): Plan {
  if (!canAdopt(other.theirs)) throw new TextError(message("adopt.notAllowed"));
  return new Planner(mine, other, renames, found, report).run(true);
}

/**
 * 絞り込みも、確認済みの記録も使わずに比べたときの表。テストと、SQL を作る操作で使う。
 * keys が false なら、参照先のキーの決まりを入れない。SQL を作る操作は、DB の事実から、自分で決める
 */
export function planAll(mine: Model, other: Other, renames: Renames, keys = true): Plan {
  const found = compareWith(mine, other, renames);
  const report = { differences: found.differences, renameCandidates: [], reviewed: [] };
  return new Planner(mine, other, renames, found, report as unknown as Report).run(keys);
}

/** 論理名かコメントの、どちらかが消えるか */
function losesDescription(d: Difference): boolean {
  const [mine, theirs] = [d.mine, d.theirs].map((text) => parseComment((text as string | undefined) ?? null));
  return (["logicalName", "comment"] as const).some(
    (k) => mine?.[k] !== undefined && theirs?.[k] === undefined,
  );
}

const keyOf = (object: ObjectKind, table: string | undefined, name: string, field = ""): string =>
  JSON.stringify([object, table ?? "", name, field]);

/** 制約とインデックスのカラムの名前 */
export const columnsIn = (key: Unique | Index): string[] =>
  key.columns.map((c: string | Index["columns"][number]) => (typeof c === "string" ? c : c.name));

/** 取り込んだものが、DB の返す形か */
export const isFromDatabase = ({ theirs }: Other): boolean =>
  theirs.kind === "database" || theirs.kind === "file";

/** 両側のモデルを、比べたときと同じ形と対応で引く */
export class Sides {
  readonly mine: Model;
  /** 比べる形に直す前の、手元のモデル。取り入れても、触らないものは、この形のまま残る */
  readonly original: Model;
  readonly theirs: Model;
  private readonly checked: Model | undefined;
  private readonly names: Names;
  private readonly tables: Map<string, Table>;
  private readonly views: Map<string, View>;

  constructor(mine: Model, other: Other, names: Names) {
    const fromDatabase = isFromDatabase(other);
    this.original = mine;
    this.mine = fromDatabase ? withoutSerial(mine) : mine;
    this.theirs = fromDatabase ? withoutSerial(other.model) : other.model;
    this.checked = other.checked === other.model ? undefined : other.checked;
    this.names = names;
    this.tables = new Map(this.theirs.tables.map((t) => [this.itemOf(t.name), t]));
    this.views = new Map(this.theirs.views.map((v) => [this.itemOf(v.name), v]));
  }

  /** 相手での名前を、手元の名前にする */
  itemOf(name: string): string {
    return this.names.tables.get(name) ?? name;
  }
  columnOf(table: string, name: string): string {
    return this.names.columns.get(table)?.get(name) ?? name;
  }
  /** 手元の名前で引いた、相手のもの */
  theirTable(name: string): Table | undefined {
    return this.tables.get(name);
  }
  theirView(name: string): View | undefined {
    return this.views.get(name);
  }
  theirColumn(table: string, name: string): Column | undefined {
    return this.tables.get(table)?.columns.find((c) => this.columnOf(table, c.name) === name);
  }
  /** 相手のリレーションの両端を、手元の名前にする */
  endsOf(r: Relation): Pick<Relation, "parent" | "child"> {
    const end = ({ table, columns }: Relation["child"]) => {
      const name = this.itemOf(table);
      return { table: name, columns: columns.map((c) => this.columnOf(name, c)) };
    };
    return { parent: end(r.parent), child: end(r.child) };
  }
  mapped(r: Relation): Relation {
    return { ...r, ...this.endsOf(r) };
  }
  /** カラムの組が同じか。並びは問わない */
  isTwin(a: Relation, b: Relation): boolean {
    return pairsOf(a) === pairsOf(b);
  }
  /** 並びまで同じか */
  isSameEnds(a: Relation, b: Relation): boolean {
    return JSON.stringify([a.parent, a.child]) === JSON.stringify([b.parent, b.child]);
  }
  /** 相手にある、カラムの組が同じリレーションの両端 */
  twinOf(r: Relation): Pick<Relation, "parent" | "child"> | undefined {
    const wanted = pairsOf(r);
    return this.theirs.relations.map((x) => this.endsOf(x)).find((x) => pairsOf(x) === wanted);
  }
  /** 相手の主キーを、手元の名前にする */
  primaryKeyOf(table: string): PrimaryKey | undefined {
    const key = this.theirTable(table)?.primaryKey;
    return key && { ...key, columns: key.columns.map((c) => this.columnOf(table, c)) };
  }
  /** 人の編集を残して戻すリレーションの、確認したときの参照先 */
  earlierParent(d: Difference): Relation["parent"] | undefined {
    const before = this.checked && d.theirs ? (this.checkedOf(d) as Relation | undefined) : undefined;
    return before && this.endsOf(before).parent;
  }
  /** 違いの、どちらかの側のキー。名前は手元のもの。主キーは、ユニーク制約の形にする */
  keyIn(table: string, d: Difference, side: "mine" | "theirs"): Unique | Index {
    const key = d[side] as Unique | Index;
    const nameOf = (c: string) => (side === "mine" ? c : this.columnOf(table, c));
    if (isIndex(key))
      return { ...key, name: d.name, columns: key.columns.map((c) => ({ ...c, name: nameOf(c.name) })) };
    return { name: d.name, columns: key.columns.map(nameOf) };
  }
  /**
   * 人の編集を残して戻す所の、確認したときの内容。人が足したものも一緒に戻すと、残す編集は成り立たなくなるので、
   * こちらを使う。ほかの相手では、違いの相手側と同じ
   */
  checkedOf(d: Difference): unknown {
    if (!this.checked) return d.theirs;
    if (d.object === "relation") {
      const key = relationKey(d.theirs as Relation);
      return this.checked.relations.find((r) => relationKey(r) === key);
    }
    const name = (this.theirTable(d.table as string) ?? this.theirView(d.table as string))?.name;
    const item = itemsOf(this.checked).find((t) => t.name === name);
    if (d.object === "primaryKey") return item && !isView(item) ? item.primaryKey : undefined;
    return item && keysIn(item).find((k) => k.name === (d.theirs as Unique | Index).name);
  }
}

class Planner {
  private readonly sides: Sides;
  private readonly needs = new Map<string, string[]>();
  private readonly blocked = new Map<string, Blocked>();
  /** 手元にあるものの違いと、相手だけにあるものの違い */
  private readonly here = new Map<string, Difference>();
  private readonly there = new Map<string, Difference>();
  private readonly mine: Model;
  private readonly tables: Map<string, Table>;
  private readonly views: Map<string, View>;
  private readonly relationsOf: Map<string, Relation[]>;
  private readonly domainUsers = new Map<string, [table: string, column: string][]>();
  /** 使われている名前と、空けるときに取り入れる違い */
  private readonly holders = new Map<string, { self: string; free: Difference | undefined }>();
  private readonly folds: boolean;
  private readonly schemaWide: boolean;
  private readonly original: Model;
  private readonly other: Other;
  private readonly renames: Renames;
  private readonly found: Comparison;
  private readonly report: Report;

  constructor(mine: Model, other: Other, renames: Renames, found: Comparison, report: Report) {
    this.original = mine;
    this.other = other;
    this.renames = renames;
    this.found = found;
    this.report = report;
    this.sides = new Sides(mine, other, found.names);
    this.mine = this.sides.mine;
    this.tables = new Map(this.mine.tables.map((t) => [t.name, t]));
    this.views = new Map(this.mine.views.map((v) => [v.name, v]));
    this.relationsOf = new Map();
    for (const r of this.mine.relations) {
      for (const name of new Set([r.child.table, r.parent.table])) {
        const list = this.relationsOf.get(name);
        if (list) list.push(r);
        else this.relationsOf.set(name, [r]);
      }
    }
    this.folds = foldsNames(mine.database, "table");
    this.schemaWide = dialectOf(mine).indexScope === "schema";
  }

  run(withKeys: boolean): Plan {
    const { differences } = this.found;
    for (const d of differences) {
      const side = d.op === "add" ? this.there : this.here;
      side.set(keyOf(d.object, d.table, d.name, d.field), d);
      this.needs.set(d.id, []);
    }
    for (const t of this.mine.tables)
      for (const c of t.columns)
        if (c.domain !== undefined) {
          const users = this.domainUsers.get(c.domain) ?? [];
          users.push([t.name, c.name]);
          this.domainUsers.set(c.domain, users);
        }
    this.holdNames();
    this.refuse();
    for (const d of differences) this.require(d);
    this.requireOrder();

    const dependents = new Map<string, string[]>();
    for (const [id, needs] of this.needs)
      for (const n of needs) {
        const list = dependents.get(n);
        if (list) list.push(id);
        else dependents.set(n, [id]);
      }
    const byId = new Map(differences.map((d) => [d.id, d]));
    const rules = withKeys ? keyRules(this.sides, differences) : [];
    this.spread(byId, dependents, rules);
    const ids = differences.map((d) => d.id);
    const unwanted = differences.filter((d) => this.blocked.has(d.id) || !this.isInitial(d)).map((d) => d.id);
    return {
      mine: this.original,
      other: this.other,
      renames: this.renames,
      found: this.found,
      differences: byId,
      needs: this.needs,
      dependents,
      rules,
      blocked: this.blocked,
      initial: without({ dependents, rules }, ids, unwanted),
    };
  }

  /** 取り入れられないものが要るものも、取り入れられない */
  private spread(
    byId: ReadonlyMap<string, Difference>,
    dependents: ReadonlyMap<string, readonly string[]>,
    rules: readonly KeyRule[],
  ): void {
    const { blocked } = this;
    const pass = (from: string, to: string) => {
      const { reason, because } = blocked.get(from) as Blocked;
      const cause = because ?? byId.get(from);
      if (!blocked.has(to)) blocked.set(to, { reason, ...(cause ? { because: cause } : {}) });
    };
    for (let count = -1; count !== blocked.size; ) {
      count = blocked.size;
      for (const id of blocked.keys()) for (const n of dependents.get(id) ?? []) pass(id, n);
      // 全部を一緒には取り入れられないだけなので、1 つを残せばよい
      for (const { when, any } of rules) {
        const [first, cause] = [when[0], any[0]];
        if (first === undefined || cause === undefined) continue;
        if (any.every((id) => blocked.has(id)) && !when.some((id) => blocked.has(id))) pass(cause, first);
      }
    }
  }

  /** 相手だけにあるものと、値の違い。手元の設計や説明が消えるものは、利用者が選んだときだけにする */
  private isInitial(d: Difference): boolean {
    // 戻すものは、いつも利用者が選ぶ
    if (this.other.theirs.kind === "checked") return false;
    if (d.certainty !== "sure" || d.op === "remove") return false;
    // 主キーの名前だけは、指定がなければ既定の名前という値になる
    if (d.field !== undefined && d.theirs === undefined && d.object !== "primaryKey") return false;
    if (d.field === "description" && d.object !== "domain") return !losesDescription(d);
    if (d.object === "view" && isFromDatabase(this.other)) {
      // SELECT 文は、手元のものを残すのを既定にする。カラムの一覧は、SELECT 文と一緒に変える
      if (d.field === "sql") return false;
      if (d.field === "columns") return !this.here.has(keyOf("view", undefined, d.name, "sql"));
    }
    return true;
  }

  /** ほかの違いとは関係なく、取り入れられないもの */
  private refuse(): void {
    const { report } = this;
    const listed = new Set(report.differences.map((d) => d.id));
    const reviewed = new Set(report.reviewed.map((i) => i.id));
    const undecided = new Set<string>();
    for (const c of report.renameCandidates) {
      undecided.add(this.here.get(keyOf(c.object, c.table, c.mine))?.id ?? "");
      undecided.add(this.there.get(keyOf(c.object, c.table, c.theirs))?.id ?? "");
    }
    for (const d of this.found.differences) {
      const reason: Refusal | undefined = d.hidden
        ? "hidden"
        : d.certainty === "unreadable"
          ? "unreadable"
          : reviewed.has(d.id)
            ? "reviewed"
            : !listed.has(d.id)
              ? "unlisted"
              : undecided.has(d.id)
                ? "undecided"
                : undefined;
      if (reason) this.blocked.set(d.id, { reason });
    }
  }

  // ---- 名前 ----

  /** 重複できない範囲と名前を、1 つの文字列にする。テーブルごとに別の名前なら、table を渡す */
  private slot(name: string, table = ""): string {
    return JSON.stringify([table, this.folds ? name.toLowerCase() : name]);
  }
  private holdNames(): void {
    const items: Item[] = [...this.tables.values(), ...this.views.values()];
    for (const t of items) {
      const object = isView(t) ? "view" : "table";
      const gone = this.here.get(keyOf(object, undefined, t.name));
      const free = gone ?? this.here.get(keyOf(object, undefined, t.name, "name"));
      this.holders.set(this.slot(t.name), { self: t.name, free });
      for (const k of keysIn(t)) {
        const place = this.slot(k.name, this.schemaWide ? "" : t.name);
        if (this.holders.has(place)) continue;
        const found = gone ?? this.keyHere(t.name, k.name);
        const frees = found?.op === "change" ? undefined : found;
        this.holders.set(place, { self: `${t.name}\n${k.name}`, free: frees });
      }
    }
  }
  /** 手元の制約かインデックスの違い */
  private keyHere(table: string, name: string): Difference | undefined {
    for (const object of ["unique", "index"] as const)
      for (const field of ["", "name"]) {
        const found = this.here.get(keyOf(object, table, name, field));
        if (found) return found;
      }
    return undefined;
  }
  /** 新しい名前を使うには、今その名前を使っているものが、なくなるか改名されなければならない */
  private takes(d: Difference, place: string, self: string): void {
    const holder = this.holders.get(place);
    if (!holder || holder.self === self) return;
    if (holder.free) this.need(d, holder.free);
    else if (!this.blocked.has(d.id)) this.blocked.set(d.id, { reason: "taken" });
  }
  private takesKeys(d: Difference, table: string, names: Iterable<string>, self = ""): void {
    for (const name of names) this.takes(d, this.slot(name, this.schemaWide ? "" : table), self);
  }

  // ---- 要るもの ----

  private need(d: Difference, other: Difference | undefined): void {
    if (!other || other === d) return;
    const list = this.needs.get(d.id) as string[];
    if (!list.includes(other.id)) list.push(other.id);
  }
  /** なくなるものを使っている違い。見つからなければ、残るものが使っているので取り入れられない */
  private mustGo(d: Difference, other: Difference | undefined): void {
    if (other) this.need(d, other);
    else if (!this.blocked.has(d.id)) this.blocked.set(d.id, { reason: "inUse" });
  }

  /** 相手の名前で書いたテーブルとカラムが、手元にあるようにする */
  private needColumns(d: Difference, owner: string, columns: readonly string[]): void {
    const t = this.tables.get(owner);
    if (!t) {
      this.need(d, this.there.get(keyOf("table", undefined, owner)));
      return;
    }
    const known = new Set(t.columns.map((c) => c.name));
    for (const name of columns) {
      const c = this.sides.columnOf(owner, name);
      if (!known.has(c)) this.need(d, this.there.get(keyOf("column", owner, c)));
    }
  }
  /** マテリアライズドビューだけの指定なら、種類も一緒に変える。カラムも、一覧にあるようにする */
  private needView(d: Difference, v: View, materialized: boolean, columns: readonly string[] = []): void {
    if ((v.materialized === true) !== materialized)
      this.need(d, this.here.get(keyOf("view", undefined, v.name, "materialized")));
    const known = new Set(v.columns.map((c) => c.name.toLowerCase()));
    if (columns.some((c) => !known.has(this.sides.columnOf(v.name, c).toLowerCase())))
      this.need(d, this.here.get(keyOf("view", undefined, v.name, "columns")));
  }

  private require(d: Difference): void {
    const table = d.table ?? d.name;
    switch (d.object) {
      case "model":
        return;
      case "domain":
        if (d.op === "remove") this.freeDomain(d);
        return;
      case "table":
        this.requireTable(d);
        return;
      case "column":
        this.requireColumn(d);
        return;
      case "primaryKey": {
        if (d.op !== "add" && !(d.op === "change" && d.field === undefined)) return;
        const { columns } = d.theirs as PrimaryKey;
        this.needColumns(d, table, columns);
        for (const c of columns) {
          const more = this.here.get(keyOf("column", table, this.sides.columnOf(table, c), "notNull"));
          if (more?.theirs === true) this.need(d, more);
        }
        return;
      }
      case "unique":
      case "index": {
        if (d.op === "remove") return;
        const view = this.views.get(table);
        if (d.op === "rename") this.takesKeys(d, table, [String(d.theirs)], `${table}\n${d.name}`);
        else {
          const columns = columnsIn(d.theirs as Unique | Index);
          if (view) this.needView(d, view, true, columns);
          else this.needColumns(d, table, columns);
          if (d.op === "add") this.takesKeys(d, table, [d.name]);
        }
        return;
      }
      case "relation": {
        if (d.field !== undefined || d.op === "remove") return;
        const { child, parent } = d.theirs as Relation;
        for (const end of [child, parent]) this.needColumns(d, this.sides.itemOf(end.table), end.columns);
        return;
      }
      case "view":
        this.requireView(d);
    }
  }

  private freeDomain(d: Difference): void {
    for (const [table, column] of this.domainUsers.get(d.name) ?? []) {
      this.mustGo(
        d,
        this.here.get(keyOf("table", undefined, table)) ??
          this.here.get(keyOf("column", table, column)) ??
          this.here.get(keyOf("column", table, column, "type")),
      );
    }
  }
  private needDomain(d: Difference, domain: string | undefined): void {
    if (domain === undefined || this.mine.domains.some((x) => x.name === domain)) return;
    this.need(d, this.there.get(keyOf("domain", undefined, domain)));
  }

  private requireTable(d: Difference): void {
    if (d.op === "add") {
      const t = d.theirs as Table;
      this.takes(d, this.slot(t.name), "");
      this.takesKeys(
        d,
        t.name,
        keysIn(t).map((k) => k.name),
      );
      for (const c of t.columns) this.needDomain(d, c.domain);
    } else if (d.op === "rename") this.takes(d, this.slot(String(d.theirs)), d.name);
    else if (d.op === "remove") {
      for (const r of this.relationsOf.get(d.name) ?? []) this.release(d, this.relationHere(r));
    } else if (d.field === "partitionBy" || d.field === "clusterBy") this.requireStorage(d);
  }
  private relationHere(r: Relation): Difference | undefined {
    return this.here.get(keyOf("relation", r.child.table, r.name));
  }

  /** パーティションとクラスタリングで使うカラム */
  private requireStorage(d: Difference): void {
    if (d.theirs === undefined) return;
    const used =
      d.field === "clusterBy"
        ? (d.theirs as string[])
        : [dialectOf(this.mine).storage?.columnOf(d.theirs as string) ?? ""].filter((c) => c !== "");
    const view = this.views.get(d.name);
    if (view) this.needView(d, view, true, used);
    else {
      // 式の中の名前は、大文字と小文字が違うことがある
      const columns = this.sides.theirTable(d.name)?.columns ?? [];
      const names = used.flatMap((u) => columns.filter((c) => c.name.toLowerCase() === u.toLowerCase()));
      this.needColumns(
        d,
        d.name,
        names.map((c) => c.name),
      );
    }
  }

  private requireColumn(d: Difference): void {
    const owner = d.table as string;
    const t = this.tables.get(owner);
    if (!t) return;
    if (d.op === "add") this.needDomain(d, (d.theirs as Column).domain);
    else if (d.op === "remove") this.freeColumn(d, t);
    else if (d.field === "type") {
      if (!isFromDatabase(this.other)) this.needDomain(d, this.sides.theirColumn(owner, d.name)?.domain);
      this.requireNotNull(d, t);
    } else if (d.field === "identity") this.requireNotNull(d, t);
    else if (d.field === "notNull" && d.theirs === false && this.mine.database !== "bigquery") {
      // 主キー、自動採番、serial のカラムは、いつも必須
      const c = t.columns.find((x) => x.name === d.name);
      if (!c) return;
      if (t.primaryKey?.columns.includes(c.name)) this.mustGo(d, this.primaryKeyHere(owner));
      if (c.identity !== undefined) this.mustGo(d, this.here.get(keyOf("column", owner, c.name, "identity")));
      const alone = { ...t, primaryKey: undefined };
      if (impliedRequired(this.mine.database, alone, { ...c, identity: undefined }))
        this.mustGo(d, this.here.get(keyOf("column", owner, c.name, "type")));
    }
  }
  /** 自動採番と serial にすると、必須にもなる */
  private requireNotNull(d: Difference, t: Table): void {
    const more = this.here.get(keyOf("column", t.name, d.name, "notNull"));
    if (more?.theirs !== true) return;
    const c = d.field === "identity" ? { identity: d.theirs } : { type: d.theirs };
    if (impliedRequired(this.mine.database, { name: "", columns: [] }, { name: "", ...c } as never))
      this.need(d, more);
  }
  private primaryKeyHere(table: string): Difference | undefined {
    return this.here.get(keyOf("primaryKey", table, ""));
  }
  /** なくなるものを使っている違いを、一緒に取り入れる。確認したときの内容に戻すことになれば、それに要るものも */
  private release(d: Difference, user: Difference | undefined): void {
    this.mustGo(d, user);
    if (user?.op !== "change" || !this.other.checked) return;
    const before = this.sides.checkedOf(user);
    if (user.object === "relation") {
      const { child, parent } = before as Relation;
      for (const end of [child, parent]) this.needColumns(d, this.sides.itemOf(end.table), end.columns);
    } else if (before) this.needColumns(d, user.table as string, columnsIn(before as Unique | Index));
  }

  /** カラムを消すには、それを使うものも、なくなるか変わらなければならない */
  private freeColumn(d: Difference, t: Table): void {
    const uses = (columns: readonly string[]) => columns.includes(d.name);
    if (t.primaryKey && uses(t.primaryKey.columns)) {
      // 主キーの名前だけがほかで変わり、カラムを人が変えていることがある
      const named = this.other.checked && this.here.get(keyOf("primaryKey", t.name, "", "name"));
      this.release(d, this.primaryKeyHere(t.name) ?? named);
    }
    this.freeKeys(d, t, uses);
    for (const r of this.relationsOf.get(t.name) ?? []) {
      const ends = [r.child, r.parent].filter((end) => end.table === t.name);
      if (ends.some((end) => uses(end.columns))) this.release(d, this.relationHere(r));
    }
  }
  private freeKeys(d: Difference, t: Item, uses: (columns: readonly string[]) => boolean): void {
    for (const k of keysIn(t)) if (uses(columnsIn(k))) this.release(d, this.keyHere(t.name, k.name));
    const object = isView(t) ? "view" : "table";
    if (t.clusterBy && uses(t.clusterBy))
      this.mustGo(d, this.here.get(keyOf(object, undefined, t.name, "clusterBy")));
    const used = t.partitionBy && dialectOf(this.mine).storage?.columnOf(t.partitionBy);
    const column = t.columns.find((c) => c.name.toLowerCase() === used?.toLowerCase());
    if (column && uses([column.name]))
      this.mustGo(d, this.here.get(keyOf(object, undefined, t.name, "partitionBy")));
  }

  /** 参照先のキーと並びが食い違って、外部キーを作れなくならないようにする */
  private requireOrder(): void {
    for (const { d, others, leaves } of orderNeeds(this.sides, this.found.differences)) {
      for (const other of others) this.need(d, other);
      if (leaves) this.mustGo(d, this.relationHere(leaves));
    }
  }

  private requireView(d: Difference): void {
    if (d.op === "add") {
      const v = d.theirs as View;
      this.takes(d, this.slot(v.name), "");
      this.takesKeys(
        d,
        v.name,
        keysIn(v).map((k) => k.name),
      );
      return;
    }
    if (d.op === "rename") this.takes(d, this.slot(String(d.theirs)), d.name);
    const v = this.views.get(d.name);
    if (d.op !== "change" || !v) return;
    const { field, theirs } = d;
    if (field === "materialized") {
      // 種類を変えると書けなくなる指定は、一緒に外す。違いとして出ないものは、既定と同じ値
      for (const other of theirs ? PLAIN_ONLY : MATERIALIZED_ONLY) {
        if (v[other] === undefined) continue;
        if (other === "indexes") for (const k of keysIn(v)) this.mustGo(d, this.keyHere(v.name, k.name));
        else this.need(d, this.here.get(keyOf("view", undefined, v.name, other)));
      }
    } else if (field === "columns") {
      const left = new Set(
        (theirs as View["columns"]).map((c) => this.sides.columnOf(v.name, c.name).toLowerCase()),
      );
      this.freeKeys(d, v, (columns) => columns.some((c) => !left.has(c.toLowerCase())));
    } else if (field === "partitionBy" || field === "clusterBy") this.requireStorage(d);
    else if (theirs !== undefined) {
      if (MATERIALIZED_ONLY.some((f) => f === field)) this.needView(d, v, true);
      if (PLAIN_ONLY.some((f) => f === field)) this.needView(d, v, false);
    }
  }
}

/** 親と子のカラムの組。並びが違っても、組が同じなら、同じ外部キーになる */
const pairsOf = ({ parent, child }: Pick<Relation, "parent" | "child">): string =>
  JSON.stringify([
    parent.table,
    child.table,
    parent.columns.map((name, i) => `${name}\n${child.columns[i]}`).sort(),
  ]);

/**
 * 参照先のキーの並びが変わって、同じ並びのキーがなくなったら、相手の並びにそろえる。
 * カラムの組は同じで意味は変わらないので、違いには出ていない。並びが違っても作れるかを、確かめていない DB で使う
 */
export function inTheirOrder(
  r: Relation,
  before: Table | undefined,
  after: Table | undefined,
  sides: Sides,
): Relation {
  const wanted = r.parent.columns.join("\n");
  const has = (t: Table) => uniqueKeys(t).some((k) => k.join("\n") === wanted);
  if (!before || !after || !has(before) || has(after) || !isReferable(after, r.parent.columns)) return r;
  const twin = sides.twinOf(r);
  return twin ? { ...r, ...twin } : r;
}

/** テーブルのユニーク制約とインデックス、マテリアライズドビューのインデックス */
export const keysIn = (t: Item): (Unique | Index)[] => [
  ...(isView(t) ? [] : (t.uniques ?? [])),
  ...(t.indexes ?? []),
];
