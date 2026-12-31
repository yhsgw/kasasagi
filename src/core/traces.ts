// 比べた違いを、名前が変わっても同じところだと分かる場所で表す。
// ほかで変わった場所を覚えておき、今の違いと照らして、まだ残っているかを調べるのに使う。
// 違いは一覧と同じ部品で求めるので、一覧に出ないものが残っているとみなすことはない。
import { compareModels, type Difference } from "./compare/diff.ts";
import { type Entry, numbersOf, renamesBetween, type Same, sameBetween } from "./compare/lineage.ts";
import { type Part, partsBetween } from "./compare/parts.ts";
import { type Item, itemsOf, type Model, type Relation, relationKey } from "./model.ts";

/**
 * 変わった場所。外側から順に、改行で区切って書く(名前に改行は使えない)。
 * テーブルとカラムは、名前ではなく、開いている間に付けた番号で書く
 */
type Place = string;
const inside = (outer: Place, ...inner: string[]): Place => [outer, ...inner].join("\n");

export interface Trace {
  /** 前と後で番号や名前が違うものは、両方で挙げる */
  places: readonly Place[];
  item?: { how: "added" | "changed" | "removed"; item: Item };
  /** 変わったリレーションの relationKey の値 */
  relation?: string;
  /**
   * 番号のないものが増えたときの、入れ物の場所と、前か後にある名前。覚えた名前がどちらにもなければ、
   * それが改名されたのか、消えて別のものが増えたのか、分からない
   */
  added?: { under: readonly Place[]; known: ReadonlySet<string> };
  /** 1 つの違いに入っている、別々の項目。places は、すべての項目の場所を合わせたもの */
  parts?: readonly (Pick<Part, "keep"> & { places: readonly Place[] })[];
}

const defined = <T>(...values: (T | undefined)[]): T[] => values.filter((v) => v !== undefined);

/** 前と後の違い。並びだけの違いと、図の位置は含めない */
export function tracesOf(before: Model, after: Model, renames = renamesBetween(after, before)): Trace[] {
  if (before === after) return [];
  const { differences, names } = compareModels(after, before, { from: "model", history: true, renames });
  const [old, now] = [numbersOf(before), numbersOf(after)];
  const [was, is] = [before, after].map((m) => new Map(itemsOf(m).map((t) => [t.name, t])));
  const earlier = new Map([...names.tables].map(([from, to]) => [to, from]));

  interface Owner {
    before?: string | undefined;
    after?: string | undefined;
  }
  const ownerNow = (name: string): Owner => ({ after: name, before: earlier.get(name) });
  const ownerBefore = (name: string): Owner => ({ before: name, after: names.tables.get(name) });
  const entriesOf = (owner: Owner): Entry[] => [
    ...new Set(defined(now.get(owner.after ?? ""), old.get(owner.before ?? ""))),
  ];
  const placesOf = (kind: "item" | "relation", owner: Owner): Place[] => [
    ...new Set(entriesOf(owner).map(({ id }) => inside(kind, String(id)))),
  ];

  const trace = (d: Difference): Trace => {
    const field = d.field === undefined ? [] : [d.field];
    // 名前の変わったものは、前の名前でも引けるようにする
    const both = d.op === "rename" ? [d.name, d.theirs as string] : [d.name];
    const named = (
      under: readonly Place[],
      known: () => Iterable<string>,
    ): Pick<Trace, "places" | "added"> => ({
      places: under.flatMap((place) => both.map((name) => inside(place, name, ...field))),
      ...(d.op === "remove" ? { added: { under, known: new Set(known()) } } : {}),
    });
    switch (d.object) {
      case "model":
        return { places: [inside("setting", ...field)] };
      case "domain":
        return named(["domain"], () => [...before.domains, ...after.domains].map((x) => x.name));
      case "table":
      case "view": {
        if (d.op === "add") {
          const item = d.theirs as Item;
          return { places: placesOf("item", { before: item.name }), item: { how: "removed", item } };
        }
        const item = is?.get(d.name) as Item;
        if (d.op === "remove")
          return { places: placesOf("item", { after: item.name }), item: { how: "added", item } };
        const places = placesOf("item", ownerNow(d.name)).map((place) => inside(place, ...field));
        return { places, item: { how: "changed", item } };
      }
      case "relation": {
        const { child } = (d.op === "add" ? d.theirs : (d.mine ?? {})) as Partial<Relation>;
        const owner = d.op === "add" && child ? ownerBefore(child.table) : ownerNow(d.table as string);
        const known = () =>
          [
            ...before.relations.filter((r) => r.child.table === owner.before),
            ...after.relations.filter((r) => r.child.table === owner.after),
          ].map((r) => r.name);
        const table = owner.after ?? (owner.before as string);
        return {
          ...named(placesOf("relation", owner), known),
          relation: relationKey({ name: d.name, child: { table, columns: [] } }),
        };
      }
    }
    // ここからは、両方にあるテーブルかビューの中のもの
    const owner = ownerNow(d.table as string);
    const item = { how: "changed", item: is?.get(d.table as string) as Item } as const;
    const under = placesOf("item", owner);
    if (d.object === "column") {
      const [x, y] = [now.get(owner.after ?? "")?.columns, old.get(owner.before ?? "")?.columns];
      const [from] = [...(names.columns.get(d.table as string) ?? [])].find(([, to]) => to === d.name) ?? [];
      const ids = defined(
        d.op === "add" ? undefined : x?.get(d.name),
        d.op === "remove" ? undefined : y?.get(d.op === "add" ? d.name : (from ?? d.name)),
      );
      const places = under.flatMap((p) => ids.map((id) => inside(p, "column", String(id), ...field)));
      return { places, item };
    }
    const keys = [was?.get(owner.before ?? ""), item.item].flatMap((t) => [
      ...((t && "uniques" in t && t.uniques) || []),
      ...(t?.indexes ?? []),
    ]);
    return {
      ...named(
        under.map((place) => inside(place, d.object === "primaryKey" ? "primaryKey" : "key")),
        () => keys.map((key) => key.name),
      ),
      item,
    };
  };
  const partsOf = partsBetween(before, after, renames, names);
  return differences.map((d) => {
    const found = trace(d);
    const parts = partsOf(d).map(({ field, keep }) => ({
      keep,
      places: found.places.map((place) => inside(place, field)),
    }));
    return parts.length === 0 ? found : { ...found, places: parts.flatMap((p) => p.places), parts };
  });
}

/** 覚えた場所。同じところか、その内側か外側が変わっていれば、関係があるとみなす */
class Places {
  readonly all: ReadonlySet<Place>;
  private readonly outer = new Set<Place>();
  constructor(all: Iterable<Place>) {
    this.all = new Set(all);
    for (const place of this.all) for (const outer of outward(place)) this.outer.add(outer);
  }
  relatesTo(place: Place): boolean {
    return this.outer.has(place) || outward(place).some((p) => this.all.has(p));
  }
}
/** その場所と、それを含む場所 */
function outward(place: Place): Place[] {
  const parts = place.split("\n");
  return parts.map((_, i) => parts.slice(0, i + 1).join("\n"));
}

/** ほかで変わった場所と、その場所が最後にほかで変わったときの内容。古い順に並べる */
export type Touched = ReadonlyMap<Place, Model>;

/** 番号を、同じものとみなす前の番号にする */
function alike(place: Place, same: Same): Place {
  const parts = place.split("\n");
  const change = (i: number) => {
    const was = same.get(Number(parts[i]));
    if (was !== undefined) parts[i] = String(was);
  };
  if (parts[0] !== "item" && parts[0] !== "relation") return place;
  change(1);
  if (parts[0] === "item" && parts[2] === "column") change(3);
  return parts.join("\n");
}

/** ほかで変わった場所を足す。丸ごと消えたり増えたりしたら、その中の前の記録は使わない */
export function touch(earlier: Touched, base: Model, before: Model, after: Model): Touched {
  // 組になっているものは、前の番号でも覚える。消えたあとは、組にできない
  const same = sameBetween(before, base, []);
  const places = tracesOf(before, after).flatMap((t) => t.places);
  const added = new Set(places.flatMap((place) => [place, alike(place, same)]));
  const kept = [...earlier].filter(([place]) => !outward(place).some((p) => added.has(p)));
  return new Map([...kept, ...[...added].map((place) => [place, after] as const)]);
}

const settledAt = new WeakMap<Model, { base: Model; key: string; traces: Trace[] }>();
/** 確認したときから、ほかの変更を反映したときまでの違い */
function tracesAt(base: Model, model: Model, same: Same, key: string): Trace[] {
  const known = settledAt.get(model);
  if (known?.base === base && known.key === key) return known.traces;
  const traces = tracesOf(base, model, renamesBetween(model, base, same));
  settledAt.set(model, { base, key, traces });
  return traces;
}

/**
 * 消えて増えたものとして丸ごと覚えた場所を、前のものと組になっていれば、その中の変わったところに分ける。
 * 組になっていなければ、そのまま残す。paired は、今の内容で組になっているもの
 */
export function settle(touched: Touched, base: Model, paired: Same): Touched {
  const models = [...new Set(touched.values())];
  const order = new Map(models.map((model, i) => [model, i]));
  const same = models.reduce((known, model) => sameBetween(model, base, [], known), paired);
  const key = JSON.stringify([...same]);
  // 組になったものは、消えたときの記録と増えたときの記録が、同じ場所になる。あとのものを使う
  const found = new Map<Place, { at: number; model: Model; raw: Place[] }>();
  for (const [place, model] of touched) {
    const canon = alike(place, same);
    const old = found.get(canon);
    const at = order.get(model) ?? 0;
    found.set(canon, { at, model, raw: old?.at === at ? [...old.raw, place] : [place] });
  }
  const changed = new Map(
    models.map((model) => {
      const traces = tracesAt(base, model, same, key).map(({ places }) => ({
        places,
        canon: places.map((p) => alike(p, same)),
      }));
      return [model, { traces, all: new Set(traces.flatMap((t) => t.canon)) }];
    }),
  );
  const settled: { place: Place; at: number; model: Model }[] = [];
  for (const [place, { at, model, raw }] of found) {
    if (outward(place).some((outer) => (found.get(outer)?.at ?? at) > at)) continue;
    const { traces = [], all } = changed.get(model) ?? {};
    const places = outward(place).some((p) => all?.has(p))
      ? [place, ...raw]
      : traces.filter((t) => t.canon.some((p) => p.startsWith(`${place}\n`))).flatMap((t) => t.places);
    settled.push(...places.map((p) => ({ place: p, at, model })));
  }
  return new Map(settled.sort((a, b) => a.at - b.at).map(({ place, model }) => [place, model]));
}

/** 違いのうち、覚えた場所のもの。left は、覚えた場所のうち、まだ違いがあるもの */
export function stillThere(
  traces: readonly Trace[],
  touched: ReadonlySet<Place>,
): { traces: Trace[]; left: ReadonlySet<Place> } {
  const places = new Places(touched);
  const left: Place[] = [];
  const found = traces.filter(({ places: at, added }) => {
    if (at.some((place) => places.relatesTo(place))) {
      left.push(...at);
      return true;
    }
    // 改名したのかもしれないので、残っているとみなす
    const lost = (added?.under ?? []).flatMap((under) =>
      [...touched].filter((place) => {
        if (!place.startsWith(`${under}\n`)) return false;
        const [name = ""] = place.slice(under.length + 1).split("\n");
        return !added?.known.has(name);
      }),
    );
    left.push(...lost);
    return lost.length > 0;
  });
  const remaining = new Places(left);
  return { traces: found, left: new Set([...touched].filter((place) => remaining.relatesTo(place))) };
}

/**
 * 1 つの違いに、覚えた場所の項目と、そうでない項目(人があとで変えたもの)が入っていれば、
 * あとのほうを今の値にした、前のモデル。そのような違いがなければ、before をそのまま返す
 */
export function keepingEdits(before: Model, traces: readonly Trace[], touched: ReadonlySet<Place>): Model {
  const places = new Places(touched);
  return traces.reduce((model, { parts = [] }) => {
    const mine = parts.filter((part) => !part.places.some((place) => places.relatesTo(place)));
    return mine.length === parts.length ? model : mine.reduce((m, part) => part.keep(m), model);
  }, before);
}
