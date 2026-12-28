// 決めた改名を、先に DB の側へ当てはめる。残りの違いは、改名のない比較と同じように扱える。
import { type Message, message, type Text } from "../../i18n/message.ts";
import { type Difference, idFor, idName, type Renames } from "../compare/diff.ts";
import { byteLength, defaultPrimaryKeyName } from "../dialects/postgresql/check.ts";
import type { Model, Table } from "../model.ts";
import { type Facts, type Link, renameFacts } from "./facts.ts";

export const linkedReason = (link: Link): Message => message(`hold.${link}`);

/** 名前を、DB で使えない理由。どこから使っても、同じ文にする */
export const longName = (name: string): Message => message("hold.longName", { name: idName(name) });
export const nameTaken = (name: string): Message => message("hold.nameTaken", { name: idName(name) });
export const systemName = (name: string): Message => message("hold.systemName", { name });

/** 名前を変えること 1 つ。slot は、名前が重なれない範囲 */
export interface Move {
  /** もとの違いの id */
  id: string;
  object: "table" | "column" | "primaryKey" | "unique" | "index" | "relation";
  /** 改名したあとのテーブルの名前 */
  table: string;
  from: string;
  to: string;
  slots: readonly string[];
}

export const relationSlot = (name: string): string => JSON.stringify(["relation", name]);
export const constraintSlot = (table: string, name: string): string =>
  JSON.stringify(["constraint", table, name]);
const columnSlot = (table: string): string => JSON.stringify(["column", table]);

export interface Renamed {
  /** 改名したあとの DB */
  now: Model;
  facts: Facts;
  /** 流す順番の改名。仮の名前を通るものは 2 つに分かれる */
  moves: Move[];
  differences: Difference[];
  /** 改名したテーブルとカラムの、DB での今の名前。新しい名前で引く */
  oldTable(name: string): string;
  oldColumn(table: string, name: string): string;
  /** 改名できない理由 */
  problems: { id: string; reason: Text }[];
}

/** PostgreSQL がどのテーブルにも付けるカラム */
export const SYSTEM_COLUMNS = /^(tableoid|xmin|cmin|xmax|cmax|ctid)$/;
export const MAX_NAME = 63;

export function applyRenames(mine: Model, now: Model, facts: Facts, renames: Renames): Renamed {
  const newTables = new Map([...renames.tables].filter(([a, b]) => a !== b).map(([a, b]) => [b, a] as const));
  const oldTables = new Map([...newTables].map(([old, name]) => [name, old] as const));
  const table = (old: string) => newTables.get(old) ?? old;
  const oldTable = (name: string) => oldTables.get(name) ?? name;
  const byTable = new Map(
    [...renames.columns].map(([t, map]) => [oldTable(t), new Map([...map].map(([a, b]) => [b, a]))] as const),
  );
  const column = (t: string, old: string) => byTable.get(t)?.get(old) ?? old;
  const oldColumn = (t: string, name: string) => renames.columns.get(t)?.get(name) ?? name;

  const problems: Renamed["problems"] = [];
  const differences: Difference[] = [];
  const problem = (d: Difference, reason: Text) => problems.push({ id: d.id, reason });
  const found = (object: "table" | "column", name: string, theirs: string, owner?: string): Difference => {
    const base = { object, ...(owner === undefined ? {} : { table: owner }), name, field: "name" };
    const d: Difference = {
      ...base,
      id: idFor(base),
      op: "rename",
      mine: name,
      theirs,
      certainty: "sure",
      group: "definition",
    };
    differences.push(d);
    return d;
  };
  const long = (name: string) => (byteLength(name) > MAX_NAME ? longName(name) : undefined);

  const moves: Move[] = [];
  const freed = new Set(newTables.keys());
  for (const [old, name] of newTables) {
    const d = found("table", name, old);
    if (now.views.some((v) => v.name === old)) problem(d, message("hold.renameView"));
    const taken = facts.names.has(name) && !freed.has(name);
    const reason = long(name) ?? (taken ? nameTaken(name) : undefined);
    if (reason !== undefined) problem(d, reason);
    moves.push({ id: d.id, object: "table", table: name, from: old, to: name, slots: [relationSlot("")] });
  }
  for (const [t, map] of renames.columns)
    for (const [name, old] of map) {
      if (name === old) continue;
      const d = found("column", name, old, t);
      const linked = facts.linked.get(oldTable(t));
      const reason =
        long(name) ??
        (SYSTEM_COLUMNS.test(name) ? systemName(name) : undefined) ??
        (linked === undefined ? undefined : linkedReason(linked));
      if (reason !== undefined) problem(d, reason);
      moves.push({ id: d.id, object: "column", table: t, from: old, to: name, slots: [columnSlot(t)] });
    }

  // 書いていない主キーの名前は、テーブルの名前で決まる。DB では前の名前のまま残るので、一緒に変える
  const wanted = new Map(mine.tables.map((t) => [t.name, t]));
  const keys = new Map<string, Move>();
  for (const t of now.tables) {
    const [name, key] = [table(t.name), wanted.get(table(t.name))?.primaryKey];
    if (name === t.name || !t.primaryKey || t.primaryKey.name !== undefined || !key) continue;
    const to = defaultPrimaryKeyName(name);
    const same = key.columns.join("\n") === t.primaryKey.columns.map((c) => column(t.name, c)).join("\n");
    const from = defaultPrimaryKeyName(t.name);
    if (!same || (key.name !== undefined && key.name !== to) || from === to) continue;
    const slots = [relationSlot(""), constraintSlot(name, "")];
    keys.set(t.name, {
      id: idFor({ object: "table", name, field: "name" }),
      object: "primaryKey",
      table: name,
      from,
      to,
      slots,
    });
  }
  // ほかで使われている名前には変えられない。1 つをやめると、空くはずの名前も空かない
  for (let changed = true; changed; ) {
    changed = false;
    const leaving = new Set([...freed, ...[...keys.values()].map((m) => m.from)]);
    for (const [old, m] of keys) {
      const others = facts.constraints.get(old);
      const taken = facts.names.has(m.to) && !leaving.has(m.to);
      if (!taken && !others?.has(m.to) && ![...newTables.values()].includes(m.to)) continue;
      keys.delete(old);
      changed = true;
    }
  }
  moves.push(...keys.values());

  const convert = (t: Table): Table => {
    const name = table(t.name);
    const col = (c: string) => column(t.name, c);
    const key = t.primaryKey;
    const old = key?.name ?? defaultPrimaryKeyName(t.name);
    const keyName = keys.has(t.name) || old === defaultPrimaryKeyName(name) ? undefined : old;
    return {
      ...t,
      name,
      columns: t.columns.map((c) => ({ ...c, name: col(c.name) })),
      ...(key
        ? {
            primaryKey: {
              ...(keyName === undefined ? {} : { name: keyName }),
              columns: key.columns.map(col),
            },
          }
        : {}),
      ...(t.uniques ? { uniques: t.uniques.map((u) => ({ ...u, columns: u.columns.map(col) })) } : {}),
      ...(t.indexes
        ? {
            indexes: t.indexes.map((i) => ({
              ...i,
              columns: i.columns.map((c) => ({ ...c, name: col(c.name) })),
            })),
          }
        : {}),
    };
  };
  const end = (e: { table: string; columns: string[] }) => ({
    table: table(e.table),
    columns: e.columns.map((c) => column(e.table, c)),
  });
  const renamedFacts = renameFacts(facts, { table, column });
  const names = new Set([...facts.names].filter((n) => !freed.has(n)));
  for (const m of keys.values()) names.delete(m.from);
  for (const m of [...newTables.values(), ...[...keys.values()].map((k) => k.to)]) names.add(m);
  const owners = new Map(renamedFacts.owners);
  const constraints = new Map([...renamedFacts.constraints].map(([t, s]) => [t, new Set(s)] as const));
  // 名前を入れ替えることがあるので、すべて外してから付ける
  for (const m of keys.values()) {
    owners.delete(m.from);
    constraints.get(m.table)?.delete(m.from);
  }
  for (const m of keys.values()) {
    owners.set(m.to, { table: m.table });
    constraints.get(m.table)?.add(m.to);
  }
  const keyName = (t: string, name: string) => {
    const m = keys.get(oldTable(t));
    return m?.from === name ? m.to : name;
  };
  return {
    now: {
      ...now,
      layout: {},
      tables: now.tables.map(convert),
      relations: now.relations.map((r) => ({ ...r, parent: end(r.parent), child: end(r.child) })),
    },
    facts: {
      ...renamedFacts,
      names,
      owners,
      constraints,
      unusableKeys: new Map(
        [...renamedFacts.unusableKeys].map(([t, s]) => [t, new Set([...s].map((n) => keyName(t, n)))]),
      ),
      references: renamedFacts.references.map((r) => ({ ...r, key: keyName(r.parent, r.key) })),
      fallout: renamedFacts.fallout.map((f) =>
        f.key === undefined ? f : { ...f, key: keyName(f.table, f.key) },
      ),
    },
    moves: ["table", "column", "primaryKey"].flatMap((o) =>
      inOrder(
        moves.filter((m) => m.object === o),
        (name) =>
          names.has(name) ||
          facts.names.has(name) ||
          now.tables.some((t) => t.columns.some((c) => c.name === name)),
      ),
    ),
    differences,
    oldTable,
    oldColumn,
    problems,
  };
}

/**
 * 名前が空いてから使うように並べる。a と b の入れ替えのように輪になるものは、仮の名前を通る。
 * isUsed は、仮の名前に使えない名前か
 */
export function inOrder(moves: readonly Move[], isUsed: (name: string) => boolean): Move[] {
  const left = [...moves];
  const out: Move[] = [];
  let serial = 1;
  const shares = (a: Move, b: Move) => a.slots.some((s) => b.slots.includes(s));
  while (left.length > 0) {
    const ready = left.findIndex((m) => !left.some((o) => o !== m && o.from === m.to && shares(o, m)));
    if (ready >= 0) {
      out.push(...left.splice(ready, 1));
      continue;
    }
    const [first] = left as [Move];
    let temporary = `kasasagi_tmp_${serial++}`;
    while (isUsed(temporary) || moves.some((m) => m.to === temporary)) temporary = `kasasagi_tmp_${serial++}`;
    out.push({ ...first, to: temporary });
    left[0] = { ...first, from: temporary };
  }
  return out;
}
