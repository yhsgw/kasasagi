// 1 つの変更に、ほかのどの変更が要るか。図の側の決まり(取り入れる操作と同じもの)に、PostgreSQL の決まりを足す。
import { columnsIn, type Plan } from "../compare/choose.ts";
import { type Difference, idFor } from "../compare/diff.ts";
import { defaultPrimaryKeyName } from "../dialects/postgresql/check.ts";
import { comparable, isInteger, isWiderNumber, referenceType } from "../dialects/postgresql/types.ts";
import {
  type Column,
  type Index,
  type Model,
  type Relation,
  resolveType,
  type Table,
  type Unique,
} from "../model.ts";
import { castPath } from "./convert.ts";
import type { Facts, Fallout } from "./facts.ts";
import { constraintSlot, relationSlot } from "./renames.ts";
import { isConstant, isKnownCall } from "./values.ts";

const keyOf = (object: string, table: string | undefined, name: string, field = ""): string =>
  JSON.stringify([object, table ?? "", name, field]);

/** 外部キーの両側の型を、作るときに DB が受け付けるか */
export function canRefer(parent: string, child: string): boolean {
  const [a, b] = [referenceType(parent), referenceType(child)];
  return !isWiderNumber(a, b) && comparable(a, b) !== "impossible";
}

const isKey = (d: Difference): boolean =>
  d.object === "primaryKey" || d.object === "unique" || d.object === "index";
/** 今あるキーを消す変更か。作り直すものも含む */
export const dropsKey = (d: Difference): boolean =>
  isKey(d) && (d.op === "add" || (d.op === "change" && d.field === undefined));

/** テーブルの、参照先になれるキー。主キーの名前も補う */
export function keysOf(
  t: Table,
): { object: "primaryKey" | "unique" | "index"; name: string; columns: string[] }[] {
  const key = t.primaryKey;
  return [
    ...(key
      ? [
          {
            object: "primaryKey" as const,
            name: key.name ?? defaultPrimaryKeyName(t.name),
            columns: key.columns,
          },
        ]
      : []),
    ...(t.uniques ?? []).map((u) => ({ object: "unique" as const, name: u.name, columns: u.columns })),
    ...(t.indexes ?? [])
      .filter((i) => i.unique)
      .map((i) => ({ object: "index" as const, name: i.name, columns: columnsIn(i) })),
  ];
}
const sorted = (columns: readonly string[]): string => [...columns].sort().join("\n");

/** 違いを、対象と名前から引く */
export class Lookup {
  readonly differences: ReadonlyMap<string, Difference>;
  private readonly byKey = new Map<string, Difference>();
  private readonly free = new Map<string, Difference>();

  constructor(differences: readonly Difference[], now: Model, facts: Facts) {
    this.differences = new Map(differences.map((d) => [d.id, d]));
    for (const d of differences) this.byKey.set(keyOf(d.object, d.table, d.name, d.field), d);
    this.release(now, facts);
  }

  find(
    object: Difference["object"],
    table: string | undefined,
    name: string,
    field?: string,
  ): Difference | undefined {
    return this.byKey.get(keyOf(object, table, name, field));
  }
  /** DB にあるキーの違い。名前だけの違いも含む */
  key(table: string, name: string, primary: boolean): Difference | undefined {
    if (primary) return this.find("primaryKey", table, "");
    return this.find("unique", table, name) ?? this.find("index", table, name);
  }
  /** その名前を空ける変更 */
  freeing(slot: string): Difference | undefined {
    return this.free.get(slot);
  }
  /** じゃまをしているものを、なくす変更 */
  releasing(f: Fallout): Difference | undefined {
    if (f.owner === undefined) return undefined;
    const gone = (d: Difference | undefined) => (d && (d.op === "add" || d.op === "change") ? d : undefined);
    if (f.kind === "foreignKey") return gone(this.find("relation", f.owner, f.name));
    if (f.kind === "generatedColumn")
      return gone(this.find("column", f.owner, f.name) ?? this.find("table", undefined, f.owner));
    return undefined;
  }

  private release(now: Model, facts: Facts): void {
    const put = (slot: string, d: Difference) => {
      if (!this.free.has(slot)) this.free.set(slot, d);
    };
    const tables = new Map(now.tables.map((t) => [t.name, t]));
    const ownedBy = Map.groupBy([...facts.owners], ([, o]) => o.table);
    for (const d of this.differences.values()) {
      const table = d.table ?? d.name;
      if (d.object === "table" && d.op === "add") {
        put(relationSlot(d.name), d);
        for (const [name] of ownedBy.get(d.name) ?? []) put(relationSlot(name), d);
      } else if (dropsKey(d) || (isKey(d) && d.field === "name")) {
        const key = tables.get(table)?.primaryKey;
        const name =
          d.object === "primaryKey"
            ? (key?.name ?? defaultPrimaryKeyName(table))
            : d.op === "rename"
              ? String(d.theirs)
              : d.name;
        put(relationSlot(name), d);
        if (d.object !== "index") put(constraintSlot(table, name), d);
      } else if (d.object === "relation" && d.op !== "remove") {
        put(constraintSlot(table, d.op === "rename" ? String(d.theirs) : d.name), d);
      } else if (d.object === "column" && (d.op === "add" || d.field === "identity")) {
        const column = d.name;
        for (const [name, o] of ownedBy.get(table) ?? []) if (o.column === column) put(relationSlot(name), d);
      }
    }
  }
}

export function needsOf(
  lookup: Lookup,
  reversed: Plan,
  mine: Model,
  now: Model,
  facts: Facts,
  takes: (d: Difference) => string[],
  include: ReadonlySet<string>,
  /** 自動採番や型のために付けられないデフォルトに、先に要る変更を調べるか */
  asksForDefault: (d: Difference) => boolean,
): Map<string, string[]> {
  const { differences } = lookup;
  const [mineTables, nowTables] = [mine, now].map((m) => new Map(m.tables.map((t) => [t.name, t]))) as [
    Map<string, Table>,
    Map<string, Table>,
  ];
  // 名前だけの違いは、向きを変えると、相手の名前で呼ばれる
  const reversedId = (d: Difference) => (d.op === "rename" ? idFor({ ...d, name: String(d.theirs) }) : d.id);
  const forward = new Map([...differences.values()].map((d) => [reversedId(d), d.id]));
  const needs = new Map<string, string[]>();
  for (const d of differences.values()) {
    const own = (reversed.needs.get(reversedId(d)) ?? []).map((id) => forward.get(id) ?? id);
    needs.set(d.id, own);
  }
  const need = (d: Difference, other: Difference | undefined) => {
    const list = needs.get(d.id) as string[];
    if (other && other.id !== d.id && !list.includes(other.id)) list.push(other.id);
  };
  const falloutOf = Map.groupBy(facts.fallout, (f) => f.table);
  const columnOf = (t: Table | undefined, name: string) => t?.columns.find((c) => c.name === name);
  const typeIn = (model: Model, c: Column) => resolveType(model, c);
  /** この変更のあとも残る、そのカラムのキーがあるか。消すと指定したキーは、当てにしない */
  const keepsKey = (t: Table, columns: string, except?: string) =>
    keysOf(t).some((k) => {
      if (k.name === except || sorted(k.columns) !== columns) return false;
      const d = lookup.key(t.name, k.name, k.object === "primaryKey");
      return !(d && dropsKey(d) && include.has(d.id));
    });

  for (const d of differences.values()) {
    const table = d.table ?? d.name;
    for (const slot of takes(d)) need(d, lookup.freeing(slot));

    // 残っていると消せないもの
    if (d.op === "add" && (d.object === "table" || d.object === "column" || isKey(d))) {
      for (const f of isKey(d) ? [] : (falloutOf.get(table) ?? []))
        if (f.fate === "blocks" && matches(f, d, undefined)) need(d, lookup.releasing(f));
    }
    if (dropsKey(d)) requireKey(d, table);
    if (d.object === "relation" && d.field === undefined && d.op !== "add")
      requireParent(d, d.mine as Relation);
    if (d.object === "column" && d.op === "change") requireColumn(d, table);
    if (isKey(d) && d.field === undefined && d.op !== "add") {
      // 新しく足すカラムが必須になるのは、主キーを付けたとき
      const t = nowTables.get(table);
      for (const c of columnsOfKey(d.mine))
        if (t && !columnOf(t, c)) need(d, lookup.find("column", table, c));
    }
  }

  /** このキーを使う外部キーが残るなら、代わりのキーが要る */
  function requireKey(d: Difference, table: string): void {
    const t = nowTables.get(table);
    if (!t) return;
    const name = d.object === "primaryKey" ? (t.primaryKey?.name ?? defaultPrimaryKeyName(table)) : d.name;
    for (const ref of facts.references) {
      if (ref.parent !== table || ref.key !== name) continue;
      const r = now.relations.find((x) => x.child.table === ref.child && x.name === ref.name);
      if (!r) continue;
      const wanted = sorted(r.parent.columns);
      if (keepsKey(t, wanted, name)) continue;
      const other =
        lookup.find("relation", ref.child, ref.name) ?? lookup.find("table", undefined, ref.child);
      if (other) need(d, other);
      else {
        const next = keysOf(mineTables.get(table) as Table).find((k) => sorted(k.columns) === wanted);
        if (next) need(d, lookup.find(next.object, table, next.object === "primaryKey" ? "" : next.name));
      }
    }
  }

  /** 参照先のキーと、両側の型 */
  function requireParent(d: Difference, r: Relation): void {
    const parent = nowTables.get(r.parent.table);
    if (parent) {
      const wanted = sorted(r.parent.columns);
      if (!keepsKey(parent, wanted)) {
        const next = keysOf(mineTables.get(parent.name) as Table).find((k) => sorted(k.columns) === wanted);
        if (next)
          need(d, lookup.find(next.object, parent.name, next.object === "primaryKey" ? "" : next.name));
      }
    }
    for (const pair of pairsOf(r)) {
      const types = pair.map(({ side, column }) => {
        const old = columnOf(nowTables.get(side), column);
        const c = old ?? columnOf(mineTables.get(side), column);
        return c && typeIn(old ? now : mine, c);
      });
      if (types[0] === undefined || types[1] === undefined || canRefer(types[0], types[1])) continue;
      for (const { side, column } of pair) need(d, lookup.find("column", side, column, "type"));
    }
  }

  function requireColumn(d: Difference, table: string): void {
    const old = columnOf(nowTables.get(table), d.name);
    const wanted = columnOf(mineTables.get(table), d.name);
    // 並びの違いには、カラムの名前がない
    if (!old || !wanted) return;
    const field = (name: string) => lookup.find("column", table, d.name, name);
    const [before, after] = [typeIn(now, old), typeIn(mine, wanted)];
    if (d.field === "type") {
      if (old.identity !== undefined && !isInteger(after)) need(d, field("identity"));
      if (old.default !== undefined && castPath(before, after, facts.casts) !== "assign")
        need(d, field("default"));
      for (const f of falloutOf.get(table) ?? [])
        if (f.column === d.name && f.fate === "blocks" && f.kind === "generatedColumn")
          need(d, lookup.releasing(f));
      for (const r of [...now.relations, ...mine.relations])
        for (const pair of pairsOf(r)) {
          const at = pair.findIndex((e) => e.side === table && e.column === d.name);
          const other = pair[1 - at];
          if (at < 0 || !other) continue;
          const partner = columnOf(nowTables.get(other.side), other.column);
          const type = partner && typeIn(now, partner);
          const both: [string, string] | undefined =
            type === undefined ? undefined : at === 0 ? [after, type] : [type, after];
          if (!both || canRefer(...both)) continue;
          // 相手の型が変わらないなら、外部キーのほうを先に変える
          const partnerType = lookup.find("column", other.side, other.column, "type");
          const relation =
            lookup.find("relation", r.child.table, r.name) ?? lookup.find("table", undefined, r.child.table);
          need(d, partnerType ?? relation);
        }
    } else if (d.field === "identity" && d.mine !== undefined && d.theirs === undefined) {
      if (old.default !== undefined) need(d, field("default"));
      if (!isInteger(before)) need(d, field("type"));
    } else if (d.field === "default" && d.mine !== undefined && asksForDefault(d)) {
      if (old.identity !== undefined) need(d, field("identity"));
      const usable = (type: string) => isConstant(String(d.mine), type) || isKnownCall(String(d.mine), type);
      if (usable(after) && !usable(before)) need(d, field("type"));
    }
  }
  return needs;
}

const pairsOf = (r: Relation) =>
  r.parent.columns.map((c, i) => [
    { side: r.parent.table, column: c },
    { side: r.child.table, column: r.child.columns[i] ?? "" },
  ]);
const columnsOfKey = (key: unknown): string[] => columnsIn(key as Unique | Index);

/** その違いで消すものに、かかわる事実か */
export function matches(f: Fallout, d: Difference, t: Table | undefined): boolean {
  if (d.object === "table") return f.table === d.name && f.column === undefined && f.key === undefined;
  if (f.table !== d.table) return false;
  if (d.object === "column") return f.column === d.name;
  const name = d.object === "primaryKey" ? (t?.primaryKey?.name ?? defaultPrimaryKeyName(f.table)) : d.name;
  return f.key === name;
}
