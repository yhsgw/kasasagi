// 選んだ違いを手元のモデルに取り入れる。選んだもののほかは、何も変えない。

import { message } from "../../i18n/message.ts";
import { dialectOf } from "../dialects/index.ts";
import { atMostOne, hasParentKey } from "../dialects/keys.ts";
import { defaultPrimaryKeyName } from "../dialects/postgresql/check.ts";
import { EditError, renameColumn, renameTable, renameView, renameViewColumn } from "../edit.ts";
import { integrityIssues } from "../integrity.ts";
import {
  type Cardinality,
  type Column,
  type Domain,
  type Index,
  type Item,
  isIndex,
  isView,
  MATERIALIZED_ONLY,
  type Model,
  PLAIN_ONLY,
  type PrimaryKey,
  type Relation,
  relationKey,
  resolveType,
  type Table,
  type Unique,
  type View,
} from "../model.ts";
import { namesColumn, sourcesOf, targetFinder } from "../views.ts";
import { columnsIn, inTheirOrder, isFromDatabase, type Plan, Sides } from "./choose.ts";
import { type Difference, idName, impliedRequired, partitionWith } from "./diff.ts";
import { isBroken } from "./key-rules.ts";
import { comparedType } from "./types.ts";

/** 適用の前に知らせること。detail は、対象の名前と、変わる内容 */
export interface Effect {
  /**
   * removed は手元から消えるもの、dropped は種類を変えると使えなくなる指定、detached は型ドメインから外れる
   * カラム、domain は型の変わる型ドメイン、cardinality は上限の変わるリレーション、query は置き換える SELECT 文、
   * columnsOnly と queryOnly は、カラムの一覧と SELECT 文の片方だけを変えるビュー、
   * filled はカラムの一覧も入れるビュー、impact は古い名前を使ったまま残るビュー
   */
  kind:
    | "removed"
    | "dropped"
    | "detached"
    | "domain"
    | "cardinality"
    | "query"
    | "columnsOnly"
    | "queryOnly"
    | "filled"
    | "impact";
  name: string;
  detail?: string | readonly string[];
  /** removed のときの、もとの違い */
  difference?: Difference;
}

export interface Adopted {
  model: Model;
  effects: Effect[];
}

/**
 * 選んだ違いを取り入れたモデルを返す。mine は、比べたときの手元のモデルでなければならない。
 * 取り入れられないものや、要るものの足りない選択は断り、一部だけを取り入れることはしない。
 * place は、足したものを図に置く部品。画面では placeAdded を渡す。実行用のコマンドには、配置の部品がない
 */
export function adopt(
  plan: Plan,
  mine: Model,
  chosen: ReadonlySet<string>,
  place: (model: Model) => Model,
): Adopted {
  if (mine !== plan.mine) throw new EditError(message("adopt.outdated"));
  for (const id of chosen) {
    if (!plan.differences.has(id) || plan.blocked.has(id))
      throw new EditError(message("adopt.blocked", { id }));
    if (plan.needs.get(id)?.some((n) => !chosen.has(n)))
      throw new EditError(message("adopt.incomplete", { id }));
  }
  const missing = plan.rules.find((rule) => isBroken(rule, chosen));
  if (missing) throw new EditError(message("adopt.incomplete", { id: missing.when[0] ?? "" }));
  if (chosen.size === 0) return { model: mine, effects: [] };
  const adopted = new Adopter(plan, chosen).run(place);
  const [issue] = integrityIssues(adopted.model);
  if (issue) throw new EditError(message("adopt.broken", { path: issue.path, issue: issue.message }));
  return adopted;
}

type Owner = "table" | "view";
const without = <T extends object>(item: T, fields: readonly (keyof T)[]): T =>
  Object.fromEntries(Object.entries(item).filter(([k]) => !fields.includes(k as keyof T))) as T;
const nonEmpty = <T>(items: T[]): T[] | undefined => (items.length > 0 ? items : undefined);

class Adopter {
  private readonly plan: Plan;
  private readonly sides: Sides;
  private readonly fromDatabase: boolean;
  private readonly effects: Effect[] = [];
  private readonly chosen: Difference[];
  /** 手元のテーブルかビューごとの違い。リレーションは含まない */
  private readonly byOwner = new Map<string, Difference[]>();
  /** 比べたときの形にした、手元のテーブル */
  private readonly compared: ReadonlyMap<string, Table>;
  /** 消すテーブルと、消すカラム(テーブルの名前と、改行でつなぐ) */
  private readonly gone: ReadonlySet<string>;

  constructor(plan: Plan, chosen: ReadonlySet<string>) {
    this.plan = plan;
    this.sides = new Sides(plan.mine, plan.other, plan.found.names);
    this.fromDatabase = isFromDatabase(plan.other);
    this.compared = new Map(this.sides.mine.tables.map((t) => [t.name, t]));
    this.chosen = [...plan.differences.values()].filter((d) => chosen.has(d.id));
    this.gone = new Set(
      this.chosen
        .filter((d) => d.op === "remove" && (d.object === "table" || d.object === "column"))
        .map((d) => (d.object === "table" ? d.name : `${d.table}\n${d.name}`)),
    );
    for (const d of this.chosen) {
      if (d.object === "model" || d.object === "domain" || d.object === "relation") continue;
      const owner = d.table ?? d.name;
      const list = this.byOwner.get(owner);
      if (list) list.push(d);
      else this.byOwner.set(owner, [d]);
    }
  }

  run(place: (model: Model) => Model): Adopted {
    const { mine } = this.plan;
    for (const d of this.chosen) {
      if (d.op !== "remove") continue;
      const table = d.object === "table" || d.object === "view" ? undefined : d.table;
      this.tell("removed", table === undefined ? d.name : `${table}.${d.name}`, undefined, d);
    }
    const [domains, detached] = this.domains();
    const gone = new Set(
      this.chosen
        .filter((d) => (d.object === "table" || d.object === "view") && d.op === "remove")
        .map((d) => d.name),
    );
    const added = <T>(object: Owner) =>
      this.chosen.filter((d) => d.object === object && d.op === "add").map((d) => d.theirs as T);

    const tables = mine.tables
      .filter((t) => !gone.has(t.name))
      .map((t) => {
        const ds = this.byOwner.get(t.name);
        return ds ? this.table(t, ds, detached.get(t.name)) : t;
      });
    const views = mine.views
      .filter((v) => !gone.has(v.name))
      .map((v) => {
        const ds = this.byOwner.get(v.name);
        return ds ? this.view(v, ds) : v;
      });
    const next: Model = {
      ...mine,
      ...this.settings(),
      domains,
      tables: [...tables, ...added<Table>("table")],
      views: [...views, ...added<View>("view")],
    };
    if (gone.size > 0)
      next.layout = Object.fromEntries(Object.entries(mine.layout).filter(([n]) => !gone.has(n)));
    next.relations = this.relations(next);
    this.impact(next);
    return { model: this.rename(place(next)), effects: this.effects };
  }

  private tell(
    kind: Effect["kind"],
    name: string,
    detail?: string | readonly string[],
    difference?: Difference,
  ): void {
    this.effects.push({
      kind,
      name,
      ...(detail === undefined ? {} : { detail }),
      ...(difference ? { difference } : {}),
    });
  }

  // ---- モデルの設定と、型ドメイン ----

  private settings(): Partial<Model> {
    const found = this.chosen.filter((d) => d.object === "model");
    return Object.fromEntries(found.map((d) => [d.field, d.theirs]));
  }

  /**
   * 型ドメインの一覧と、型ドメインから外すカラム。DB には型ドメインがないので、使っている全部のカラムが
   * 同じ型に変わるなら、型ドメインの型を変える。一部だけなら、そのカラムを外す
   */
  private domains(): [Domain[], ReadonlyMap<string, ReadonlySet<string>>] {
    const { mine } = this.plan;
    const found = this.chosen.filter((d) => d.object === "domain");
    const types = this.chosen.filter((d) => d.object === "column" && d.op === "change" && d.field === "type");
    const byDomain = new Map<string, Difference[]>();
    const detached = new Map<string, Set<string>>();
    const detach = (d: Difference, domain: string) => {
      const table = d.table as string;
      detached.set(table, (detached.get(table) ?? new Set()).add(d.name));
      this.tell("detached", `${table}.${d.name}`, `${domain} → ${String(d.theirs)}`);
    };
    const columnsOf = new Map(mine.tables.map((t) => [t.name, new Map(t.columns.map((c) => [c.name, c]))]));
    for (const d of types) {
      const domain = columnsOf.get(d.table as string)?.get(d.name)?.domain;
      if (domain === undefined) continue;
      if (this.fromDatabase) byDomain.set(domain, [...(byDomain.get(domain) ?? []), d]);
      else if (this.sides.theirColumn(d.table as string, d.name)?.domain === undefined) detach(d, domain);
    }
    const updated = new Map<string, Partial<Domain>>();
    if (byDomain.size > 0) {
      const removed = new Set(
        this.chosen
          .filter((d) => d.op === "remove")
          .map((d) => JSON.stringify([d.table ?? d.name, d.table && d.name])),
      );
      const users = new Map<string, number>();
      for (const t of mine.tables) {
        if (removed.has(JSON.stringify([t.name, undefined]))) continue;
        for (const c of t.columns)
          if (c.domain !== undefined && !removed.has(JSON.stringify([t.name, c.name])))
            users.set(c.domain, (users.get(c.domain) ?? 0) + 1);
      }
      for (const [domain, ds] of byDomain) {
        const kinds = new Set(ds.map((d) => comparedType(mine.database, String(d.theirs), this.schemas)));
        const type = String(ds[0]?.theirs);
        if (kinds.size === 1 && users.get(domain) === ds.length) {
          updated.set(domain, { type });
          this.tell("domain", domain, `${mine.domains.find((d) => d.name === domain)?.type} → ${type}`);
        } else for (const d of ds) detach(d, domain);
      }
    }
    if (found.length + updated.size === 0) return [mine.domains, detached];
    const gone = new Set(found.filter((d) => d.op === "remove").map((d) => d.name));
    for (const d of found) {
      if (d.op !== "change") continue;
      const patch =
        d.field === "type" ? { type: d.theirs as string } : { comment: d.theirs as string | undefined };
      updated.set(d.name, { ...updated.get(d.name), ...patch });
    }
    return [
      [
        ...mine.domains
          .filter((d) => !gone.has(d.name))
          .map((d) => (updated.has(d.name) ? { ...d, ...updated.get(d.name) } : d)),
        ...found.filter((d) => d.op === "add").map((d) => d.theirs as Domain),
      ],
      detached,
    ];
  }
  private get schemas(): string[] {
    return [this.plan.mine.schema ?? "public"];
  }

  // ---- テーブル ----

  private table(
    original: Table,
    ds: readonly Difference[],
    detached: ReadonlySet<string> | undefined,
  ): Table {
    const { database } = this.plan.mine;
    const name = original.name;
    const theirs = this.sides.theirTable(name);
    if (!theirs) return original;
    const compared = this.compared.get(name) as Table;
    const gone = new Set(ds.filter((d) => d.object === "column" && d.op === "remove").map((d) => d.name));
    let t = original !== compared && this.touchesSerial(original, ds, gone) ? compared : original;

    const patches = Map.groupBy(
      ds.filter((d) => d.object === "column" && d.op === "change"),
      (d) => d.name,
    );
    const columns = t.columns
      .filter((c) => !gone.has(c.name))
      .map((c) => {
        const found = patches.get(c.name);
        return found ? this.column(name, c, found, detached?.has(c.name) === true) : c;
      });
    const added = ds.filter((d) => d.object === "column" && d.op === "add").map((d) => d.theirs as Column);
    const order = theirs.columns.map((c) => this.sides.columnOf(name, c.name));
    const ordered = ds.some((d) => d.field === "columnOrder");
    t = { ...t, columns: added.length > 0 || ordered ? inOrder(columns, added, order, ordered) : columns };
    if (ds.some((d) => d.object === "table" && d.field === "description")) t = describedBy(t, theirs);

    const key = ds.filter((d) => d.object === "primaryKey");
    for (const d of key) t = { ...t, primaryKey: this.primaryKey(original, theirs, d) };
    if (gone.size > 0 && t.primaryKey?.columns.some((c) => gone.has(c))) t = { ...t, primaryKey: undefined };

    // 必須かどうかは、主キーや自動採番からも決まる。選んでいないカラムでは、見た目の必須を変えない。
    // 足すカラムは、相手の主キーを取り入れなくても、相手と同じ必須にする
    const before = new Map(compared.columns.map((c) => [c.name, c]));
    const came = new Set(added.map((c) => c.name));
    const needy = key.length > 0;
    t = {
      ...t,
      columns: t.columns.map((c) => {
        const [old, found] = [before.get(c.name), patches.get(c.name)];
        const isNew = came.has(c.name);
        if (!isNew && (!old || (!needy && !found))) return c;
        const decided = found?.find((d) => d.field === "notNull");
        if (decided) return { ...c, notNull: decided.theirs === true ? true : undefined };
        const [source, from] = isNew ? [theirs, c] : [compared, old as Column];
        const was = from.notNull === true || impliedRequired(database, source, from);
        const implied = c.notNull === true || impliedRequired(database, t, c) || isSerial(this.plan.mine, c);
        return was && !implied ? { ...c, notNull: true } : c;
      }),
    };
    return this.withKeys(this.withStorage(t, ds, "table"), ds) as Table;
  }

  /** serial のカラムの、型、必須、自動採番、ユニーク制約を変えるか。変えるなら、DB に入ったときの形から変える */
  private touchesSerial(t: Table, ds: readonly Difference[], gone: ReadonlySet<string>): boolean {
    const serial = new Set(t.columns.filter((c) => isSerial(this.plan.mine, c)).map((c) => c.name));
    const known = new Set([...(t.uniques ?? []), ...(t.indexes ?? [])].map((k) => k.name));
    return ds.some((d) => {
      if (d.object === "column" && d.op === "change")
        return serial.has(d.name) && ["type", "notNull", "identity", "default"].includes(d.field ?? "");
      if (d.object !== "unique" && d.object !== "index") return false;
      if (d.op === "add" || known.has(d.name)) return false;
      // serial のカラムと一緒になくなるなら、何もしなくてよい
      return !(d.op === "remove" && columnsIn(d.mine as Unique | Index).some((c) => gone.has(c)));
    });
  }

  private column(table: string, c: Column, ds: readonly Difference[], detached: boolean): Column {
    const theirs = this.sides.theirColumn(table, c.name);
    if (!theirs) return c;
    let next = c;
    for (const { field, theirs: value } of ds) {
      if (field === "type") {
        if (!this.fromDatabase) next = { ...next, type: theirs.type, domain: theirs.domain };
        // 型ドメインの型を変えるときは、カラムはそのまま
        else if (c.domain === undefined || detached)
          next = { ...next, type: value as string, domain: undefined };
      } else if (field === "default") next = { ...next, default: value as string | undefined };
      else if (field === "identity") next = { ...next, identity: value as Column["identity"] };
      else if (field === "description") next = describedBy(next, theirs);
    }
    return next;
  }

  /** 主キーの既定の名前は、テーブルを改名すると変わるので、書かないでおく */
  private keyName(t: Table): string | undefined {
    const name = t.primaryKey?.name;
    return this.plan.mine.database === "postgresql" && name === defaultPrimaryKeyName(t.name)
      ? undefined
      : name;
  }
  private primaryKey(mine: Table, theirs: Table, d: Difference): PrimaryKey | undefined {
    if (d.op === "remove") return undefined;
    if (d.field === "name" && mine.primaryKey) {
      const isGone = mine.primaryKey.columns.some((c) => this.gone.has(`${mine.name}\n${c}`));
      const before = isGone ? (this.sides.checkedOf(d) as PrimaryKey | undefined) : undefined;
      const columns = before?.columns.map((c) => this.sides.columnOf(mine.name, c));
      return named(columns ? { columns } : mine.primaryKey, d.theirs as string | undefined);
    }
    const { columns } = (d.op === "change" ? this.theirsOf(d) : d.theirs) as PrimaryKey;
    const known = !this.fromDatabase || ["postgresql", "sqlite"].includes(this.plan.mine.database);
    // 名前のない DB から来たものでは、手元の名前を残す
    return named(
      { columns: columns.map((c) => this.sides.columnOf(mine.name, c)) },
      known ? this.keyName(theirs) : (mine.primaryKey?.name ?? theirs.primaryKey?.name),
    );
  }

  /** テーブルとマテリアライズドビューの、パーティションとクラスタリング */
  private withStorage<T extends Item>(t: T, ds: readonly Difference[], object: Owner): T {
    const { database } = this.plan.mine;
    const theirs = object === "table" ? this.sides.theirTable(t.name) : this.sides.theirView(t.name);
    const nameOf = (c: string) => this.sides.columnOf(t.name, c);
    let next = t;
    for (const d of ds) {
      if (d.object !== object) continue;
      if (d.field === "partitionBy")
        next = {
          ...next,
          partitionBy: partitionWith(database, theirs?.partitionBy, theirs?.columns ?? [], nameOf),
        };
      if (d.field === "clusterBy") next = { ...next, clusterBy: theirs?.clusterBy?.map(nameOf) };
    }
    return next;
  }

  private withKeys(t: Item, ds: readonly Difference[]): Item {
    const found = ds.filter((d) => d.object === "unique" || d.object === "index");
    if (found.length === 0) return t;
    let uniques = isView(t) ? [] : [...(t.uniques ?? [])];
    let indexes = [...(t.indexes ?? [])];
    const nameOf = (c: string) => this.sides.columnOf(t.name, c);
    const put = (key: Unique | Index) => {
      if (isIndex(key))
        indexes.push({ ...key, columns: key.columns.map((c) => ({ ...c, name: nameOf(c.name) })) });
      else uniques.push({ ...key, columns: key.columns.map(nameOf) });
    };
    for (const d of found) {
      if (d.op === "add") {
        put(d.theirs as Unique | Index);
        continue;
      }
      if (d.op === "rename") {
        const name = d.theirs as string;
        const same = (k: { name: string }) => k.name === d.name;
        if (d.object === "unique" && uniques.some(same))
          uniques = uniques.map((k) => (same(k) ? { ...k, name } : k));
        else indexes = indexes.map((k) => (same(k) ? { ...k, name } : k));
        continue;
      }
      const old = d.mine as Unique | Index;
      const at = isIndex(old) ? indexes : uniques;
      const place = at.findIndex((k) => k.name === old.name);
      if (place >= 0) at.splice(place, 1);
      if (d.op === "remove") continue;
      const theirs = this.theirsOf(d) as Unique | Index;
      // MySQL と MariaDB では、ユニーク制約とユニークなインデックスは同じものなので、手元と同じ形にする
      const isSame = isMysql(this.plan.mine) && isIndex(theirs) && theirs.unique;
      const next = isSame && !isIndex(old) ? asUnique(theirs) : theirs;
      const [list, from] = isIndex(next) ? [indexes, indexes.length] : [uniques, uniques.length];
      put({ ...next, name: old.name });
      // 並び順は変えない
      if (list === at && place >= 0) list.splice(place, 0, ...(list.splice(from, 1) as never[]));
    }
    const next = { ...t, indexes: nonEmpty(indexes) };
    return isView(t) ? next : { ...next, uniques: nonEmpty(uniques) };
  }

  // ---- ビュー ----

  private view(original: View, ds: readonly Difference[]): View {
    const { name } = original;
    const theirs = this.sides.theirView(name);
    if (!theirs) return original;
    const field = (f: string) => ds.find((d) => d.object === "view" && d.field === f);
    const nameOf = (c: string) => this.sides.columnOf(name, c);
    let v = original;
    const kind = field("materialized");
    if (kind) {
      const unusable: readonly (keyof View)[] = kind.theirs ? PLAIN_ONLY : MATERIALIZED_ONLY;
      const listed = new Set(ds.map((d) => (d.object === "index" ? "indexes" : d.field)));
      for (const f of unusable) if (v[f] !== undefined && !listed.has(f)) this.tell("dropped", name, f);
      v = { ...without(v, [...unusable, "materialized"]), ...(kind.theirs ? { materialized: true } : {}) };
    }
    for (const f of [...PLAIN_ONLY, ...MATERIALIZED_ONLY])
      if (f !== "indexes" && f !== "partitionBy" && f !== "clusterBy" && field(f))
        v = { ...v, [f]: theirs[f] };
    if (field("description")) v = describedBy(v, theirs);

    const [columns, sql] = [field("columns"), field("sql")];
    const uses = ds.some((d) => (d.object === "index" && d.op !== "remove") || d.field === "clusterBy");
    // カラムの一覧がないビューにインデックスを足すときは、一覧も要る
    if (v.columns.length === 0 && uses && !columns) this.tell("filled", name);
    if (columns || (v.columns.length === 0 && uses)) {
      const known = new Map(v.columns.map((c) => [c.name.toLowerCase(), c]));
      v = {
        ...v,
        columns: theirs.columns.map(
          (c) => known.get(nameOf(c.name).toLowerCase()) ?? { ...c, name: nameOf(c.name) },
        ),
      };
    }
    const described = new Set(
      ds.filter((d) => d.object === "column" && d.field === "description").map((d) => d.name),
    );
    if (described.size > 0) {
      const byName = new Map(theirs.columns.map((c) => [nameOf(c.name), c]));
      v = {
        ...v,
        columns: v.columns.map((c) => {
          const other = described.has(c.name) ? byName.get(c.name) : undefined;
          return other ? describedBy(c, other) : c;
        }),
      };
    }
    if (sql) {
      v = { ...v, sql: theirs.sql };
      if (this.fromDatabase && dialectOf(this.plan.mine).views.rewrites) this.tell("query", name);
    }
    const open = (f: string) => this.plan.differences.has(`view:${idName(name)}:${f}`);
    if (columns && !sql && open("sql")) this.tell("columnsOnly", name);
    if (sql && !columns && open("columns")) this.tell("queryOnly", name);
    return this.withKeys(this.withStorage(v, ds, "view"), ds) as View;
  }

  // ---- リレーション ----

  private relations(next: Model): Relation[] {
    const { mine } = this.plan;
    const found = Map.groupBy(
      this.chosen.filter((d) => d.object === "relation"),
      (d) => JSON.stringify([d.table, d.name]),
    );
    const touched = (name: string) =>
      this.byOwner.get(name)?.some((d) => ["unique", "index", "primaryKey", "table"].includes(d.object));
    if (found.size === 0 && ![...this.byOwner.keys()].some(touched)) return mine.relations;
    const [before, after] = [mine, next].map((m) => new Map(m.tables.map((t) => [t.name, t])));

    const { isOutOfOrder } = dialectOf(mine);
    const result: Relation[] = [];
    /** 取り入れる前の、手元のリレーション */
    const origins = new Map<Relation, Relation>();
    for (const r of mine.relations) {
      const ds = found.get(relationKey(r)) ?? [];
      if (ds.some((d) => d.op === "remove")) continue;
      let to = r;
      for (const d of ds) {
        if (d.op === "rename") to = { ...to, name: d.theirs as string };
        else if (d.field === "childCardinality") to = { ...to, childCardinality: d.theirs as Cardinality };
        else if (d.op === "change") {
          const theirs = this.relationOf(d, after);
          const { onDelete, onUpdate } = theirs;
          to = { ...to, ...this.sides.endsOf(theirs), onDelete, onUpdate };
        }
      }
      const [old, now] = [before?.get(r.child.table), after?.get(to.child.table)];
      // PostgreSQL と SQLite は、並びが違っても作れる。選んでいないリレーションは変えない
      if (mine.database === "bigquery" && touched(to.parent.table))
        to = inTheirOrder(to, before?.get(to.parent.table), after?.get(to.parent.table), this.sides);
      if (old && now) to = this.limited(to, atMostOne(old, r.child.columns), now, r.name);
      origins.set(to, r);
      result.push(to);
    }
    for (const d of this.chosen) {
      if (d.object !== "relation" || d.op !== "add") continue;
      const r = d.theirs as Relation;
      const to = { ...r, ...this.sides.endsOf(r) };
      const child = after?.get(to.child.table);
      result.push(child ? this.limited(to, !r.childCardinality.endsWith("n"), child) : to);
    }
    return isOutOfOrder ? this.inKeyOrder(next, result, origins) : result;
  }
  /**
   * 参照先のキーと並びが合わなければ外部キーを作れない DB で、合わなくなったものを、手元か相手の並びにする。
   * カラムの組は同じなので、意味は変わらない。初めから合っていなかったものは、そのままにする
   */
  private inKeyOrder(
    next: Model,
    relations: Relation[],
    origins: ReadonlyMap<Relation, Relation>,
  ): Relation[] {
    const { mine } = this.plan;
    const { isOutOfOrder } = dialectOf(mine);
    const list = [...relations];
    for (const [i, r] of relations.entries()) {
      const isWrong = (x: Relation) => isOutOfOrder?.({ ...next, relations: list.with(i, x) }, x) === true;
      if (r.parent.columns.length < 2 || !isWrong(r)) continue;
      const origin = origins.get(r);
      if (origin && this.sides.isSameEnds(origin, r) && isOutOfOrder?.(mine, origin)) continue;
      const ends = [...(origin && this.sides.isTwin(origin, r) ? [origin] : []), this.sides.twinOf(r)];
      for (const end of ends) {
        const to = end && { ...r, parent: end.parent, child: end.child };
        if (!to || isWrong(to)) continue;
        list[i] = to;
        break;
      }
    }
    return list;
  }
  /** リレーションの違いの相手側。人が変えた参照先のキーを一緒に消すなら、確認したときの内容にする */
  private relationOf(d: Difference, after: ReadonlyMap<string, Table> | undefined): Relation {
    const theirs = this.theirsOf(d) as Relation;
    const before = this.sides.earlierParent(d);
    if (!before) return theirs;
    const { mine } = this.plan;
    const hasKey = (parent: Table | undefined, columns: readonly string[]) =>
      parent !== undefined && hasParentKey(mine.database, parent, columns);
    const { table, columns } = this.sides.endsOf(theirs).parent;
    const old = mine.tables.find((t) => t.name === table);
    // 初めからキーでなかったのなら、人がまだ作っていないだけなので、そのまま残す
    const loses = hasKey(old, columns) && !hasKey(after?.get(table), columns);
    return loses && hasKey(after?.get(before.table), before.columns)
      ? (this.sides.checkedOf(d) as Relation)
      : theirs;
  }
  /** 違いの相手側。人の編集を残した所が、一緒に消すものを使っていれば、確認したときの内容にする */
  private theirsOf(d: Difference): unknown {
    const { theirs } = d;
    const isGone = (table: string, columns: readonly string[]) =>
      this.gone.has(table) || columns.some((c) => this.gone.has(`${table}\n${c}`));
    const nameOf = (c: string) => this.sides.columnOf(d.table as string, c);
    const uses =
      d.object === "relation"
        ? Object.values(this.sides.endsOf(theirs as Relation)).some((end) => isGone(end.table, end.columns))
        : isGone(d.table as string, columnsIn(theirs as Unique | Index).map(nameOf));
    return uses ? (this.sides.checkedOf(d) ?? theirs) : theirs;
  }
  /** 多重度の上限を、子のカラムが重複できるかに合わせる。下限と、重複できるかが変わらないものは、そのまま */
  private limited(r: Relation, was: boolean, child: Table, tell?: string): Relation {
    if (!this.fromDatabase) return r;
    const is = atMostOne(child, r.child.columns);
    if (was === is) return r;
    const least = r.childCardinality.startsWith("1") ? 1 : 0;
    const childCardinality: Cardinality = is ? (least ? "1" : "0..1") : least ? "1..n" : "0..n";
    if (childCardinality === r.childCardinality) return r;
    if (tell !== undefined)
      this.tell("cardinality", `${r.child.table}.${tell}`, `${r.childCardinality} → ${childCardinality}`);
    return { ...r, childCardinality };
  }

  // ---- ビューへの影響と、改名 ----

  /** なくなるか改名される名前を、SELECT 文に書いたまま残るビューを知らせる */
  private impact(next: Model): void {
    const { mine } = this.plan;
    if (mine.views.length === 0) return;
    const items = new Set<string>();
    const columns = new Map<string, string[]>();
    for (const d of this.chosen) {
      if (d.op !== "remove" && d.op !== "rename") continue;
      if (d.object === "table" || d.object === "view") items.add(d.name);
      else if (d.object === "column" && d.table !== undefined)
        columns.set(d.table, [...(columns.get(d.table) ?? []), d.name]);
    }
    if (items.size + columns.size === 0) return;
    const now = new Map(next.views.map((v) => [v.name, v]));
    const find = targetFinder(mine);
    for (const v of mine.views) {
      if (now.get(v.name)?.sql !== v.sql) continue;
      const used = sourcesOf(mine, v, find).flatMap((source) =>
        items.has(source)
          ? [source]
          : (columns.get(source) ?? [])
              .filter((c) => namesColumn(mine, v, source, c, find))
              .map((c) => `${source}.${c}`),
      );
      if (used.length > 0) this.tell("impact", v.name, used);
    }
  }

  /** 改名は最後に行う。リレーション、キー、インデックス、配置が付いてくる */
  private rename(model: Model): Model {
    let next = model;
    const renames = this.chosen.filter((d) => d.op === "rename");
    for (const d of renames) {
      if (d.object !== "column") continue;
      const [table, to] = [d.table as string, d.theirs as string];
      next = next.views.some((v) => v.name === table)
        ? renameViewColumn(next, table, d.name, to)
        : renameColumn(next, table, d.name, to);
    }
    for (const d of renames) {
      const to = d.theirs as string;
      if (d.object === "view") next = renameView(next, d.name, to);
      // 主キーの名前は変えない。DB で改名したときと同じで、書いてある名前は残る
      if (d.object === "table") next = renameTable(next, d.name, to);
    }
    return next;
  }
}

const asUnique = (i: Index): Unique | Index =>
  i.columns.some((c) => c.order === "desc") ? i : { name: i.name, columns: i.columns.map((c) => c.name) };
const named = (key: PrimaryKey, name: string | undefined): PrimaryKey => ({
  ...(name === undefined ? {} : { name }),
  columns: key.columns,
});
const isMysql = ({ database }: Model): boolean => database === "mysql" || database === "mariadb";
const isSerial = (model: Model, c: Column): boolean =>
  isMysql(model) && /^serial$/i.test(resolveType(model, c).trim());

/** 論理名とコメントを、相手と同じにする */
const describedBy = <T extends { logicalName?: string | undefined; comment?: string | undefined }>(
  item: T,
  { logicalName, comment }: { logicalName?: string | undefined; comment?: string | undefined },
): T => ({ ...item, logicalName, comment });

/**
 * カラムを足して並べる。足すカラムは、相手で直前にあるカラムの次に入れる。
 * ordered なら相手の順にそろえ、手元だけにあるカラムは、手元で直前にあったカラムの次に置く
 */
function inOrder(
  columns: readonly Column[],
  added: readonly Column[],
  order: readonly string[],
  ordered: boolean,
): Column[] {
  const byName = new Map([...columns, ...added].map((c) => [c.name, c]));
  const insert = (list: string[], names: readonly string[], like: readonly string[]) => {
    for (const name of names) {
      const before = like.slice(0, like.indexOf(name)).findLast((n) => list.includes(n));
      list.splice(before === undefined ? 0 : list.indexOf(before) + 1, 0, name);
    }
    return list;
  };
  const mine = columns.map((c) => c.name);
  const known = order.filter((n) => byName.has(n));
  const inTheirs = new Set(known);
  const names = ordered
    ? insert(
        [...known],
        mine.filter((n) => !inTheirs.has(n)),
        mine,
      )
    : insert(
        [...mine],
        added.map((c) => c.name),
        order,
      );
  return names.map((n) => byName.get(n) as Column);
}
