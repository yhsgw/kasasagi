// 複数のカラムを使う外部キーは、参照先に同じ並びのキーがないと、作れない DB がある。
// 違いの一部だけを取り入れたときに、支えるキーのないリレーションが残らないよう、一緒に取り入れるものを決める。
import { dialectOf } from "../dialects/index.ts";
import { isReferable } from "../dialects/keys.ts";
import { type Index, isIndex, type Relation, relationKey, type Table, type Unique } from "../model.ts";
import type { Sides } from "./choose.ts";
import type { Difference } from "./diff.ts";

export interface OrderNeed {
  d: Difference;
  /** 一緒に取り入れる違い */
  others: readonly Difference[];
  /** そのままでは残せないリレーション */
  leaves?: Relation;
}

/** 取り入れたあとに必ずあるもの。違いごとに、どちらの側のものがあるか。ない違いは、どちらになるか分からない */
type Certain = ReadonlyMap<Difference, "mine" | "theirs">;

const isKey = (d: Difference): boolean =>
  d.object === "primaryKey" || d.object === "unique" || d.object === "index";

export function orderNeeds(sides: Sides, differences: readonly Difference[]): OrderNeed[] {
  const { mine } = sides;
  const { isOutOfOrder } = dialectOf(mine);
  if (!isOutOfOrder) return [];
  const whole = differences.filter((d) => d.field === undefined);
  const incoming = whole
    .filter((d) => d.object === "relation" && d.op !== "remove")
    .map((d) => ({ d, r: sides.mapped(d.theirs as Relation) }));
  // 外部キーに自動で付くインデックスを、参照先に使える DB がある。テーブルから出るリレーションも、キーと同じに扱う
  const changes = Map.groupBy(
    whole.filter((d) => isKey(d) || d.object === "relation"),
    (d) => d.table as string,
  );
  const parents = Map.groupBy(mine.relations, (r) => r.parent.table);
  const children = Map.groupBy(mine.relations, (r) => r.child.table);
  const arriving = Map.groupBy(incoming, ({ r }) => r.parent.table);
  const needs: OrderNeed[] = [];

  for (const table of mine.tables) {
    const all = changes.get(table.name) ?? [];
    if (all.length === 0) continue;
    const changed = new Set(all.map((d) => `${d.object === "relation"}\n${d.name}`));
    const isChanged = (name: string, relation = false) => changed.has(`${relation}\n${name}`);
    const primary = all.find((d) => d.object === "primaryKey");

    /** そのリレーション自身の違いか */
    const isOwn = (d: Difference, r: Relation): boolean =>
      d.object === "relation" && r.child.table === table.name && d.name === r.name;

    /** 必ずあるものだけで、リレーションを作れるか */
    const isSupported = (r: Relation, certain: Certain): boolean => {
      const picked = all.flatMap((d) => {
        const side = certain.get(d);
        return side && d[side] !== undefined ? [{ d, side }] : [];
      });
      const keys = picked
        .filter(({ d }) => d.object === "unique" || d.object === "index")
        .map(({ d, side }) => sides.keyIn(table.name, d, side));
      const relations = picked
        .filter(({ d }) => d.object === "relation")
        .map(({ d, side }) => (side === "mine" ? (d.mine as Relation) : sides.mapped(d.theirs as Relation)));
      // 取り入れるときと同じに、入れ替えるものは元の場所に、足すものは後ろに置く
      const arranged = (list: readonly (Unique | Index)[] | undefined) => {
        const names = new Set(list?.map((k) => k.name));
        return [
          ...(list ?? []).flatMap((k) => (isChanged(k.name) ? keys.filter((x) => x.name === k.name) : [k])),
          ...keys.filter((k) => !names.has(k.name)),
        ];
      };
      const base: Table = {
        ...table,
        uniques: [
          ...arranged(table.uniques).filter((k): k is Unique => !isIndex(k)),
          // 並びのほかの条件は、ここでは見ない。参照先のカラムの組が、キーになっていることにする
          { name: "", columns: r.parent.columns.toReversed() },
        ],
        indexes: arranged(table.indexes).filter(isIndex),
      };
      const primaryOf = (side: "mine" | "theirs") =>
        side === "mine" ? table.primaryKey : sides.primaryKeyOf(table.name);
      // 主キーがどちらになるか分からなければ、どちらになっても作れることを確かめる
      const known = primary && certain.get(primary);
      const primaries = !primary
        ? [table.primaryKey]
        : known
          ? [primaryOf(known)]
          : [undefined, primaryOf("mine"), primaryOf("theirs")];
      const others = (children.get(table.name) ?? []).filter(
        (x) => !isChanged(x.name, true) && relationKey(x) !== relationKey(r),
      );
      const own = all.some((d) => isOwn(d, r)) ? 1 : 0;
      const isSettled = certain.size + own === all.length;
      return primaries.every((key) => {
        // 主キーがないと、DB がほかのキーを代わりに使い、並びに加わることがある。どれになるかは、すべてが
        // 決まるまで分からないので、当てにしない
        const primaryKey = key ?? (isSettled ? undefined : { columns: [""] });
        const parent = { ...base, primaryKey };
        const child = r.child.table === table.name ? [] : [{ name: r.child.table, columns: [] }];
        const relation = { ...r };
        return !isOutOfOrder(
          { ...mine, tables: [parent, ...child], relations: [...others, ...relations, relation] },
          relation,
        );
      });
    };

    const except = (r: Relation) => all.filter((d) => !isOwn(d, r));
    const sideOf = (list: Iterable<Difference>, side: "mine" | "theirs"): Certain =>
      new Map([...list].map((d) => [d, side]));
    /** その側で、リレーションを支えているもの。1 つでも欠けると作れなくなる。支えられなければ undefined */
    const supportOf = (r: Relation, pool: readonly Difference[], side: "mine" | "theirs") => {
      // 今のままで作れることは分かっている。キーの順番で決まることもあるので、組み立て直して確かめない
      const isWhole = side === "mine" && pool.length === except(r).length;
      if (!isWhole && !isSupported(r, sideOf(pool, side))) return undefined;
      const support = new Set(pool);
      for (const d of pool) {
        support.delete(d);
        if (!isSupported(r, sideOf(support, side))) support.add(d);
      }
      return [...support];
    };

    /** 違いを取り入れても、参照先のカラムの組は、キーのままのことがあるか */
    const staysReferable = (d: Difference, r: Relation): boolean => {
      const keys = all
        .filter(isKey)
        .flatMap((x) => [
          ...(x === d || x.mine === undefined ? [] : [sides.keyIn(table.name, x, "mine")]),
          ...(x.theirs === undefined ? [] : [sides.keyIn(table.name, x, "theirs")]),
        ]);
      const uniques = keys.filter((k): k is Unique => !isIndex(k));
      const kept = (list: readonly (Unique | Index)[] | undefined) =>
        (list ?? []).filter((k) => !isChanged(k.name));
      const parent = {
        ...table,
        primaryKey: primary ? undefined : table.primaryKey,
        uniques: [...(kept(table.uniques) as Unique[]), ...uniques],
        indexes: [...(kept(table.indexes) as Index[]), ...keys.filter(isIndex)],
      };
      return isReferable(parent, r.parent.columns);
    };

    /** 今のままで作れて、違いを取り入れても並びを選べるリレーション */
    const sound = new Set<string>();
    for (const r of parents.get(table.name) ?? []) {
      if (r.parent.columns.length < 2 || !isReferable(table, r.parent.columns) || isOutOfOrder(mine, r))
        continue;
      sound.add(relationKey(r));
      const pool = except(r);
      if (isSupported(r, new Map())) continue;
      const losers = new Set<Difference>();
      for (;;) {
        const support = supportOf(
          r,
          pool.filter((d) => !losers.has(d)),
          "mine",
        );
        if (!support || support.length === 0) break;
        for (const d of support) losers.add(d);
      }
      const twin = sides.twinOf(r);
      // 相手にもあるなら、少なくとも全部を取り入れれば作れる
      const others =
        (twin && supportOf({ ...r, ...twin }, pool, "theirs")) ??
        supportOf(r, pool, "theirs") ??
        (twin && pool);
      for (const d of losers) {
        if (others) needs.push({ d, others });
        else if (staysReferable(d, r)) needs.push({ d, others: [], leaves: r });
      }
    }
    for (const { d, r } of arriving.get(table.name) ?? []) {
      if (r.parent.columns.length < 2) continue;
      // カラムの組が今と同じなら、今の並びのまま取り入れられる
      const now = parents
        .get(table.name)
        ?.find((x) => relationKey(x) === relationKey({ ...r, name: d.name }));
      if (now && sides.isTwin(now, r) && sound.has(relationKey(now))) continue;
      // 相手で作れているなら、全部を取り入れれば作れる
      const all = isOutOfOrder(sides.theirs, d.theirs as Relation) ? undefined : except(r);
      const others = supportOf(r, except(r), "theirs") ?? all;
      if (others) needs.push({ d, others });
    }
  }
  return needs;
}
