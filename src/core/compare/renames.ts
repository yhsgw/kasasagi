// 改名かもしれない組を探す。誤ることがあるので、決めずに、根拠と一緒に候補として返す。
import { type Column, itemsOf, type Model, resolveType, type Table } from "../model.ts";
import { type Comparison, type Renames, shared } from "./diff.ts";
import { comparedType } from "./types.ts";

export type RenameReason = "sameColumns" | "sameType" | "samePosition" | "sameLogicalName" | "similarName";

export interface RenameCandidate {
  object: "table" | "column";
  /** カラムなら、手元のテーブルの名前 */
  table?: string;
  mine: string;
  theirs: string;
  reasons: RenameReason[];
}

/** 利用者が、改名と決めた組 */
export interface Pairing {
  object: "table" | "view" | "column";
  /** カラムなら、手元のテーブルの名前 */
  table?: string;
  mine: string;
  theirs: string;
}

export const pairingsOf = ({ tables, columns }: Renames): Pairing[] => [
  ...[...tables].map(([mine, theirs]): Pairing => ({ object: "table", mine, theirs })),
  ...[...columns].flatMap(([table, map]) =>
    [...map].map(([mine, theirs]): Pairing => ({ object: "column", table, mine, theirs })),
  ),
];

/** 決めた組を、比べるときに使う形にする。決めたあとの編集や読み直しで、合わなくなったものは使わない */
export function renamesFrom(pairings: readonly Pairing[], mine: Model, theirs: Model): Renames {
  const [left, right] = [mine, theirs].map((m) => new Map(itemsOf(m).map((t) => [t.name, t])));
  const tables = new Map<string, string>();
  const columns = new Map<string, Map<string, string>>();
  /** 相手にも同じ名前があるなら、改名ではない */
  const add = (map: Map<string, string>, p: Pairing, a: ReadonlySet<string>, b: ReadonlySet<string>) => {
    if (!a.has(p.mine) || !b.has(p.theirs) || b.has(p.mine) || a.has(p.theirs)) return;
    if (map.has(p.mine) || [...map.values()].includes(p.theirs)) return;
    map.set(p.mine, p.theirs);
  };
  const namesOf = (items: Iterable<{ name: string }> | undefined) =>
    new Set([...(items ?? [])].map((x) => x.name));
  for (const p of pairings) {
    if (p.object !== "column") add(tables, p, namesOf(left?.values()), namesOf(right?.values()));
  }
  for (const p of pairings) {
    if (p.object !== "column" || p.table === undefined) continue;
    const other = right?.get(tables.get(p.table) ?? p.table);
    const map = columns.get(p.table) ?? new Map<string, string>();
    add(map, p, namesOf(left?.get(p.table)?.columns), namesOf(other?.columns));
    if (map.size > 0) columns.set(p.table, map);
  }
  return { tables, columns };
}

/** これより多くのテーブルにあるカラムは、id や created_at のように、手がかりにならない */
const COMMON = 50;
/** 1 つにつき出す候補の数 */
const MAX_CANDIDATES = 3;

/** 名前の近さ。0 から 1 まで。続いた 2 文字がどれだけ共通かで決める */
export function similarity(a: string, b: string): number {
  const pairs = (s: string) => {
    const text = `^${s.toLowerCase()}$`;
    return new Set(Array.from({ length: text.length - 1 }, (_, i) => text.slice(i, i + 2)));
  };
  const [x, y] = [pairs(a), pairs(b)];
  return (2 * shared(x, y).size) / (x.size + y.size);
}

type Scored = RenameCandidate & { score: number };

const best = (found: Scored[]): RenameCandidate[] =>
  found
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATES)
    .map(({ score: _, ...c }) => c);

/** found は、mine と theirs を比べた結果。renames は、そのときに決めていた改名 */
export function renameCandidates(
  mine: Model,
  theirs: Model,
  found: Comparison,
  renames?: Renames,
): RenameCandidate[] {
  // 読めないだけのものは、改名の候補にしない
  const sure = found.differences.filter((d) => d.certainty === "sure");
  const pick = <T>(object: "table" | "column", op: "add" | "remove") =>
    sure
      .filter((d) => d.object === object && d.op === op)
      .map((d) => ({ table: d.table, item: (op === "add" ? d.theirs : d.mine) as T }));
  const tables = tableCandidates(mine, theirs, pick<Table>("table", "remove"), pick<Table>("table", "add"));

  const came = Map.groupBy(pick<Column>("column", "add"), (d) => d.table);
  const gone = Map.groupBy(pick<Column>("column", "remove"), (d) => d.table);
  const theirTables = new Map(theirs.tables.map((t) => [t.name, t]));
  const columns = [...gone].flatMap(([table, items]) => {
    const others = came.get(table);
    const m = mine.tables.find((t) => t.name === table);
    const t = theirTables.get(renames?.tables.get(table ?? "") ?? table ?? "");
    if (!others || !m || !t) return [];
    return columnCandidates([mine, m, items.map((d) => d.item)], [theirs, t, others.map((d) => d.item)]);
  });
  return [...tables, ...columns];
}

function tableCandidates(
  mine: Model,
  theirs: Model,
  gone: { item: Table }[],
  came: { item: Table }[],
): RenameCandidate[] {
  const signature = (model: Model, t: Table) =>
    new Set(
      t.columns.map(
        (c) =>
          `${c.name}\n${comparedType(model.database, resolveType(model, c), [model.schema ?? "public"])}`,
      ),
    );
  const signatures = new Map(came.map(({ item }) => [item, signature(theirs, item)]));
  // 総当たりにならないように、カラムからテーブルを引く
  const having = new Map<string, Table[]>();
  for (const [t, columns] of signatures) {
    for (const c of columns) {
      const list = having.get(c);
      if (list) list.push(t);
      else having.set(c, [t]);
    }
  }
  return gone.flatMap(({ item: a }) => {
    const columns = signature(mine, a);
    const counts = new Map<Table, number>();
    for (const c of columns) {
      const list = having.get(c) ?? [];
      if (list.length > COMMON) continue;
      for (const t of list) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    const near = [...counts].sort(([, x], [, y]) => y - x).slice(0, 20);
    return best(
      near.flatMap(([b]): Scored[] => {
        const other = signatures.get(b) as Set<string>;
        const same = (2 * shared(columns, other).size) / (columns.size + other.size);
        const label = a.logicalName !== undefined && a.logicalName === b.logicalName;
        const name = similarity(a.name, b.name);
        const score = same * 0.7 + name * 0.2 + (label ? 0.3 : 0);
        if (score < 0.55) return [];
        const reasons: RenameReason[] = ["sameColumns"];
        if (label) reasons.push("sameLogicalName");
        if (name >= 0.5) reasons.push("similarName");
        return [{ object: "table", mine: a.name, theirs: b.name, reasons, score }];
      }),
    );
  });
}

type Side = [model: Model, table: Table, unpaired: Column[]];

function columnCandidates([mine, m, gone]: Side, [theirs, t, came]: Side): RenameCandidate[] {
  /** 組になっている直前のカラムからの、離れ方。続けて改名しても、位置が分かる */
  const places = (table: Table, unpaired: readonly Column[]) => {
    const names = new Set(unpaired.map((c) => c.name));
    const place = new Map<string, string>();
    let [anchor, offset] = [0, 0];
    for (const c of table.columns) {
      if (names.has(c.name)) place.set(c.name, `${anchor} ${++offset}`);
      else [anchor, offset] = [anchor + 1, 0];
    }
    return place;
  };
  const [before, after] = [places(m, gone), places(t, came)];
  const type = (model: Model, c: Column) =>
    comparedType(model.database, resolveType(model, c), [model.schema ?? "public"]);
  return gone.flatMap((a) =>
    best(
      came.flatMap((b): Scored[] => {
        const reasons: RenameReason[] = [];
        if (type(mine, a) === type(theirs, b)) reasons.push("sameType");
        if (before.get(a.name) === after.get(b.name)) reasons.push("samePosition");
        if (a.logicalName !== undefined && a.logicalName === b.logicalName) reasons.push("sameLogicalName");
        const name = similarity(a.name, b.name);
        if (name >= 0.5) reasons.push("similarName");
        const score =
          (reasons.includes("sameType") ? 0.3 : 0) +
          (reasons.includes("samePosition") ? 0.3 : 0) +
          (reasons.includes("sameLogicalName") ? 0.4 : 0) +
          name * 0.3;
        return score < 0.5
          ? []
          : [{ object: "column", table: m.name, mine: a.name, theirs: b.name, reasons, score }];
      }),
    ),
  );
}
