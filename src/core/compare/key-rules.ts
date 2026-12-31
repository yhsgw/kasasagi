// 外部キーは、参照先のカラムの組が主キーかユニークでないと作れない。違いの一部だけを取り入れたときに、
// 参照先のキーがないリレーションが新しくできないよう、一緒に取り入れるものを決める。
// 同じカラムの組のキーは 2 つ以上あることがあり、最後の 1 つがなくなるときだけ困る。1 つの違いに要るものとしては
// 書けないので、「これが全部選ばれたら、このうちのどれかが要る」という決まりにする。
import { isUniqueType, writtenKeys } from "../dialects/keys.ts";
import { type Column, type Relation, relationKey, resolveType, type Table } from "../model.ts";
import { columnsIn, type Sides } from "./choose.ts";
import type { Difference } from "./diff.ts";

/** when が全部選ばれたら、any のどれか 1 つも選ばれていなければならない。any は、先のものほど優先する */
export interface KeyRule {
  when: readonly string[];
  any: readonly string[];
}

export const isBroken = ({ when, any }: KeyRule, chosen: ReadonlySet<string>): boolean =>
  when.every((id) => chosen.has(id)) && !any.some((id) => chosen.has(id));

/** 参照先になれるかは、カラムの並びによらない */
const setOf = (columns: readonly string[]): string => JSON.stringify([...columns].sort());

const RANK = ["primaryKey", "unique", "index"];

/** あるカラムの組について、取り入れると、なくなるキーと、できるキー。どちらも、残したい順に並べる */
interface Keys {
  lost: string[];
  gained: string[];
  /** DB が型に自動で付けるユニーク制約が、ない場合。when が全部選ばれ、any が 1 つも選ばれないときに、ない */
  absent: readonly KeyRule[];
}
/** 型に付くユニーク制約が、何を取り入れてもない */
const NEVER: readonly KeyRule[] = [{ when: [], any: [] }];

export function keyRules(sides: Sides, differences: readonly Difference[]): KeyRule[] {
  // DB と比べるときは、serial に付くユニーク制約も、書いてある形になっている
  const { mine } = sides;
  const whole = differences.filter((d) => d.field === undefined);
  const changes = Map.groupBy(
    // BigQuery では、主キーだけが参照先になれる
    whole.filter((d) => (mine.database === "bigquery" ? RANK.slice(0, 1) : RANK).includes(d.object)),
    (d) => d.table as string,
  );
  const tables = new Map(mine.tables.map((t) => [t.name, t]));
  const changed = new Map(
    whole
      .filter((d) => d.object === "relation" && d.op !== "add")
      .map((d) => [relationKey(d.mine as Relation), d]),
  );
  const rules: KeyRule[] = [];

  /** 違いの、どちらかの側のカラムの組。参照先になれないものなら undefined */
  const columnsOf = (table: string, d: Difference, side: "mine" | "theirs"): string | undefined => {
    const key = d[side] as { columns: readonly unknown[]; unique?: boolean } | undefined;
    if (!key) return undefined;
    // ユニーク制約が、同じ名前のインデックスに変わることがあるので、違いの種類ではなく、中身で見る
    const isPlain = key.columns.some((c) => typeof c !== "string") && !key.unique;
    return isPlain ? undefined : setOf(columnsIn(sides.keyIn(table, d, side)));
  };
  const isUnique = (type: string) => isUniqueType(mine.database, type);
  const hasUnique = [mine, sides.theirs].some((m) =>
    [...m.domains, ...m.tables.flatMap((t) => t.columns)].some((x) => isUnique(x.type ?? "")),
  );
  const placeOf = (object: string, table: string | undefined, name: string) =>
    JSON.stringify([object, table ?? "", name]);
  /** 型の違い。DB が型にユニーク制約を付けることがあるときだけ見る */
  const types = new Map(
    differences
      .filter((d) => hasUnique && d.op === "change" && d.field === "type")
      .map((d) => [placeOf(d.object, d.table, d.name), d]),
  );
  /** 型に付くユニーク制約が、ない場合。空なら、いつもある。型は、カラムと型ドメインの違いで決まる */
  const absences = (table: string, name: string, now: Column | undefined): readonly KeyRule[] => {
    const theirs = sides.theirColumn(table, name);
    const own = now && theirs && types.get(placeOf("column", table, name));
    const start = (now ?? theirs) as Column;
    const domainOf = (c: Column) => types.get(placeOf("domain", undefined, c.domain ?? ""));
    const related = [...new Set([own, domainOf(start), own && domainOf(theirs as Column)])].filter(
      (d) => d !== undefined,
    );
    const isThere = (chosen: readonly Difference[]): boolean => {
      const c = own && chosen.includes(own) ? (theirs as Column) : start;
      const d = domainOf(c);
      if (d && chosen.includes(d)) return isUnique(String(d.theirs));
      return isUnique(resolveType(mine.domains.some((x) => x.name === c.domain) ? mine : sides.theirs, c));
    };
    const picks: Difference[][] = [[]];
    for (const d of related) picks.push(...picks.map((x) => [...x, d]));
    const good = picks.filter(isThere);
    if (good.length === 0) return NEVER;
    return picks
      .filter((x) => !good.includes(x))
      .map((chosen) => ({
        when: chosen.map((d) => d.id),
        // 選び足すと、ユニーク制約が付くようになるもの
        any: related
          .filter((d) => !chosen.includes(d))
          .filter((d) => good.some((x) => [...chosen, d].every((y) => x.includes(y))))
          .map((d) => d.id),
      }));
  };

  const known = new Map<string, Map<string, Keys> & { kept: Set<string> }>();
  /** テーブルのキーが、カラムの組ごとに、どう変わるか。kept は、何を取り入れても残るもの */
  const keysOf = (t: Table) => {
    const found = known.get(t.name);
    if (found) return found;
    const rank = (d: Difference) => RANK.indexOf(d.object);
    const ds = (changes.get(t.name) ?? []).toSorted((a, b) => rank(a) - rank(b));
    const isChanged = (name: string) => ds.some((d) => d.op !== "add" && d.name === name);
    const kept = new Set(
      writtenKeys(mine.database, {
        ...t,
        primaryKey: isChanged("") ? undefined : t.primaryKey,
        uniques: t.uniques?.filter((k) => !isChanged(k.name)),
        indexes: t.indexes?.filter((k) => !isChanged(k.name)),
      }).map(setOf),
    );
    const keys = Object.assign(new Map<string, Keys>(), { kept });
    const at = (columns: string): Keys => {
      const entry = keys.get(columns) ?? { lost: [], gained: [], absent: NEVER };
      keys.set(columns, entry);
      return entry;
    };
    for (const d of ds) {
      const now = columnsOf(t.name, d, "mine");
      const then = columnsOf(t.name, d, "theirs");
      if (now !== undefined && now === then) kept.add(now);
      else {
        if (now !== undefined) at(now).lost.push(d.id);
        if (then !== undefined) at(then).gained.push(d.id);
      }
    }
    if (hasUnique) {
      const here = new Map(t.columns.map((c) => [c.name, c]));
      const there = sides.theirTable(t.name)?.columns.map((c) => sides.columnOf(t.name, c.name)) ?? [];
      for (const name of new Set([...here.keys(), ...there])) {
        const absent = absences(t.name, name, here.get(name));
        if (absent.length === 0) kept.add(setOf([name]));
        else if (absent.some(({ when, any }) => when.length + any.length > 0))
          at(setOf([name])).absent = absent;
      }
    }
    known.set(t.name, keys);
    return keys;
  };
  /** 取り入れると変わる、カラムの組のキー。いつもあるなら undefined */
  const changing = (parent: Relation["parent"]): Keys | undefined => {
    const t = tables.get(parent.table);
    if (!t || !(changes.has(t.name) || types.size > 0)) return undefined;
    const [keys, columns] = [keysOf(t), setOf(parent.columns)];
    return keys.kept.has(columns) ? undefined : keys.get(columns);
  };
  /** when を取り入れると、parent を参照するものができる。キーが相手にもなければ、相手と同じになるだけなので、何もしない */
  const arrive = (when: readonly string[], parent: Relation["parent"]) => {
    const keys = changing(parent);
    for (const absent of keys?.absent ?? []) {
      const { lost, gained } = keys as Keys;
      const any = [...gained, ...absent.any];
      if (any.length > 0) rules.push({ when: [...lost, ...absent.when, ...when], any });
    }
  };

  const done = new Set<string>();
  for (const r of mine.relations) {
    const d = changed.get(relationKey(r));
    const next = d?.theirs === undefined ? undefined : sides.endsOf(d.theirs as Relation).parent;
    const isSame = (parent: Relation["parent"]) =>
      parent.table === r.parent.table && setOf(parent.columns) === setOf(r.parent.columns);
    const stays = !d || (next !== undefined && isSame(next));
    const keys = changing(r.parent);
    const place = JSON.stringify([r.parent.table, setOf(r.parent.columns)]);
    const isDone = done.has(place);
    if (stays) done.add(place);
    // 今もキーがないなら、取り入れてなくなるのではない
    const isMissing = keys?.lost.length === 0 && keys.absent.some((x) => x.when.length === 0);
    for (const absent of isMissing ? [] : (keys?.absent ?? [])) {
      const { lost, gained } = keys as Keys;
      const [when, any] = [
        [...lost, ...absent.when],
        [...gained, ...absent.any],
      ];
      if (!stays) rules.push({ when, any: [...any, d.id] });
      else if (any.length > 0) {
        if (!isDone) rules.push({ when, any });
      } else if (d) {
        // 参照先は人が変えたもので、そのキーが相手にない。確認したときの参照先に戻す
        const before = sides.earlierParent(d);
        if (before && !isSame(before)) {
          rules.push({ when, any: [d.id] });
          arrive([...when, d.id], before);
        }
      }
    }
    if (d && next && !stays) arrive([d.id], next);
  }
  for (const d of whole)
    if (d.object === "relation" && d.op === "add") arrive([d.id], sides.endsOf(d.theirs as Relation).parent);
  return rules;
}
