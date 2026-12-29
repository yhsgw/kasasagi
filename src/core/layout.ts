// 配置のないテーブルに、位置を割り当てる。
import dagre from "@dagrejs/dagre";
import { type Box, HEADER, ROW, tableSize } from "./geometry.ts";
import { type Item, itemsOf, type Model, own, type Position } from "./model.ts";
import { viewLinks } from "./views.ts";

const GAP_X = 80;
const GAP_Y = 50;
/** 新しいテーブルと、ほかのテーブルとの最小の間隔 */
const MARGIN = 40;
/** これからカラムが増えても重ならないように見込む大きさ(10 行分) */
const ROOM = { width: 320, height: HEADER + ROW * 10 + 4 };
/** これより低いまとまりは、縦に長くても折り返さない */
const WRAP_FROM = 1500;
/** 折り返すときに目指す、幅と高さの比 */
const RATIO = 1.6;
/**
 * つながったまとまりがこの件数以上なら、階層(左右の列)を簡単な方法で決める。
 * 既定の方法は、線を短くする計算を繰り返すので、まとまりが大きいと急に遅くなる(500 件で 2〜4 秒、1000 件で
 * 8〜17 秒)。簡単な方法は 1000 件でも 1〜7 秒で済むが、線の交差が平均で 5% ほど増える。増え方は件数で
 * 変わらないので、待てる時間で終わる 500 件未満では、交差の少ない既定の方法を使う。
 */
const QUICK_FROM = 500;

/** 横幅をそろえずに、左上から順に並べる。つながりのないテーブルの置き場所に使う */
export function placeInRows(
  model: Model,
  tables: readonly Item[],
  origin: Position,
  maxWidth: number,
): Record<string, Position> {
  const layout: Record<string, Position> = {};
  let { x, y } = origin;
  let rowHeight = 0;
  for (const t of tables) {
    const { width, height } = tableSize(model, t, "both");
    if (x > origin.x && x + width > origin.x + maxWidth) {
      x = origin.x;
      y += rowHeight + GAP_Y;
      rowHeight = 0;
    }
    layout[t.name] = { x: Math.round(x), y: Math.round(y) };
    x += width + GAP_X;
    rowHeight = Math.max(rowHeight, height);
  }
  return layout;
}

/**
 * 全体を自動で配置する。つながったまとまりごとに、親を左、子を右に、ビューは元になるものの右に並べ、
 * まとまりどうしは横幅を決めて順に並べる。つながりのないテーブルは最後に置く。
 */
export function autoLayout(model: Model): Record<string, Position> {
  const links = linksOf(model);
  const blocks = connectedGroups(model, links)
    .filter((g) => g.length > 1)
    .map((g) => layoutGroup(model, g, links))
    .sort((a, b) => b.height - a.height);
  const area = blocks.reduce((n, b) => n + (b.width + GAP_X) * (b.height + GAP_Y), 0);
  const maxWidth = Math.max(2400, Math.sqrt(area) * 1.4, ...blocks.map((b) => b.width));

  const layout: Record<string, Position> = {};
  let [x, y, rowHeight] = [0, 0, 0];
  for (const b of blocks) {
    if (x > 0 && x + b.width > maxWidth) {
      x = 0;
      y += rowHeight + GAP_Y * 2;
      rowHeight = 0;
    }
    for (const [name, p] of b.positions) layout[name] = { x: Math.round(x + p.x), y: Math.round(y + p.y) };
    x += b.width + GAP_X * 2;
    rowHeight = Math.max(rowHeight, b.height);
  }
  const alone = itemsOf(model).filter((t) => !Object.hasOwn(layout, t.name));
  const below = blocks.length > 0 ? y + rowHeight + GAP_Y * 2 : 0;
  return { ...layout, ...placeInRows(model, alone, { x: 0, y: below }, maxWidth) };
}

/** 左に置くものと、右に置くもの */
type Link = readonly [string, string];

const linksOf = (model: Model): Link[] => [
  ...model.relations.map((r): Link => [r.parent.table, r.child.table]),
  ...viewLinks(model).map((l): Link => [l.source, l.view]),
];

/** リレーションと、ビューの元でつながったまとまり */
function connectedGroups(model: Model, links: readonly Link[]): Item[][] {
  const items = itemsOf(model);
  const neighbors = new Map<string, string[]>(items.map((t) => [t.name, []]));
  for (const [left, right] of links) {
    neighbors.get(left)?.push(right);
    neighbors.get(right)?.push(left);
  }
  const byName = new Map(items.map((t) => [t.name, t]));
  const seen = new Set<string>();
  const groups: Item[][] = [];
  for (const start of items) {
    if (seen.has(start.name)) continue;
    seen.add(start.name);
    const queue = [start.name];
    for (const name of queue) {
      for (const next of neighbors.get(name) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    groups.push(queue.map((n) => byName.get(n) as Item));
  }
  return groups;
}

interface Block {
  width: number;
  height: number;
  positions: [string, Position][];
}

function layoutGroup(model: Model, tables: Item[], links: readonly Link[]): Block {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({
    rankdir: "LR",
    nodesep: GAP_Y,
    ranksep: GAP_X + 40,
    ranker: tables.length < QUICK_FROM ? "network-simplex" : "tight-tree",
  });
  graph.setDefaultEdgeLabel(() => ({}));
  const members = new Set(tables.map((t) => t.name));
  for (const t of tables) graph.setNode(t.name, { ...tableSize(model, t, "both") });
  for (const [left, right] of links) if (members.has(left) && left !== right) graph.setEdge(left, right);
  dagre.layout(graph);
  const boxes = tables.map((t) => {
    // dagre は中心の座標を返すので、左上に直す
    const { x, y, width, height } = graph.node(t.name) as Position & { width: number; height: number };
    return { name: t.name, x: x - width / 2, y: y - height / 2, width, height };
  });
  const { x: left, y: top, width, height } = boundsOf(boxes);
  if (height > WRAP_FROM && height > width) return wrapColumns(boxes);
  return { width, height, positions: boxes.map((b) => [b.name, { x: b.x - left, y: b.y - top }]) };
}

function boundsOf(boxes: readonly Box[]): Box {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    left = Math.min(left, b.x);
    top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.width);
    bottom = Math.max(bottom, b.y + b.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** 高すぎる列を隣の列へ折り返し、画面に近い縦横の比にする。親が左、子が右の順は変えない */
function wrapColumns(boxes: readonly (Box & { name: string })[]): Block {
  // 同じ階層のテーブルは、中心の x がそろっている
  const columns = Map.groupBy(boxes, (b) => Math.round(b.x + b.width / 2));
  const ranks = [...columns.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, column]) => column.sort((a, b) => a.y - b.y));

  const wrap = (limit: number): Block => {
    const positions: Block["positions"] = [];
    let [x, width, height] = [0, 0, 0];
    for (const rank of ranks) {
      let [y, widest] = [0, 0];
      for (const b of rank) {
        if (y > 0 && y + b.height > limit) {
          x += widest + GAP_X;
          [y, widest] = [0, 0];
        }
        positions.push([b.name, { x, y }]);
        widest = Math.max(widest, b.width);
        width = Math.max(width, x + widest);
        height = Math.max(height, y + b.height);
        y += b.height + GAP_Y;
      }
      x += widest + GAP_X + 40;
    }
    return { width, height, positions };
  };

  const distance = (b: Block) => Math.abs(Math.log(b.width / b.height / RATIO));
  let best = wrap(WRAP_FROM);
  for (let limit = WRAP_FROM * 1.1; limit < boundsOf(boxes).height; limit *= 1.1) {
    const next = wrap(limit);
    if (distance(next) < distance(best)) best = next;
  }
  return best;
}

const boxOf = (model: Model, table: Item): Box => ({
  ...(own(model.layout, table.name) ?? { x: 0, y: 0 }),
  ...tableSize(model, table, "both"),
});

/** ほかと重ならない場所のうち、from にいちばん近いところ */
function nearestFree(
  taken: readonly Box[],
  size: { width: number; height: number },
  from: Position,
): Position {
  const avoids = (p: Position, b: Box) =>
    p.x >= b.x + b.width + MARGIN ||
    b.x >= p.x + size.width + MARGIN ||
    p.y >= b.y + b.height + MARGIN ||
    b.y >= p.y + size.height + MARGIN;
  // 隣の場所は、たいてい同じものにふさがれている。先に調べると、大きな図でも待たせない
  let blocker = taken[0];
  const isFree = (p: Position) => {
    if (blocker && !avoids(p, blocker)) return false;
    const found = taken.find((b) => !avoids(p, b));
    blocker = found ?? blocker;
    return found === undefined;
  };
  for (let ring = 0; ; ring++) {
    let best: { p: Position; far: number } | undefined;
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j += Math.abs(i) === ring ? 1 : Math.max(ring * 2, 1)) {
        const p = { x: from.x + i * MARGIN * 2, y: from.y + j * MARGIN };
        const far = Math.hypot(p.x - from.x, p.y - from.y);
        if ((!best || far < best.far) && isFree(p)) best = { p, far };
      }
    }
    if (best) return best.p;
  }
}

/** これから増えるカラムの分も空けた、置いてあるものの大きさ */
const roomOf = (b: Box): Box => ({
  ...b,
  width: Math.max(b.width, ROOM.width),
  height: Math.max(b.height, ROOM.height),
});

/** base の右、だめなら下、それもだめなら近くの空いた場所 */
function beside(taken: readonly Box[], base: Box, size: { width: number; height: number }): Position {
  const right = { x: base.x + base.width + GAP_X, y: base.y };
  const below = { x: base.x, y: base.y + base.height + GAP_Y };
  for (const p of [right, below]) {
    const free = nearestFree(taken, size, p);
    if (free.x === p.x && free.y === p.y) return p;
  }
  return nearestFree(taken, size, right);
}

/** 新しいテーブルの場所。near のそばに置く */
export function placeNew(model: Model, near: string | undefined, otherwise: Position): Position {
  const items = itemsOf(model);
  const taken = items.map((t) => roomOf(boxOf(model, t)));
  const base = taken[items.findIndex((t) => t.name === near)];
  return base ? beside(taken, base, ROOM) : nearestFree(taken, ROOM, otherwise);
}

/** これより多くを一度に足すときは、1 つずつ場所を探さず、まとめて並べる */
const MANY = 50;

/**
 * 配置のないものを置く。置いてあるものは動かさない。どれにも配置がなければ、全体を自動で並べる。
 * 開くときも、ほかの変更を反映するときも、選んで取り入れるときも、同じ場所になるように、これを使う
 */
export function placeAdded(model: Model): Model {
  const items = itemsOf(model);
  const missing = items.filter((t) => own(model.layout, t.name) === undefined);
  if (missing.length === 0) return model;
  if (missing.length === items.length) return { ...model, layout: autoLayout(model) };
  const taken = new Map(
    items.filter((t) => !missing.includes(t)).map((t) => [t.name, roomOf(boxOf(model, t))]),
  );
  const all = boundsOf([...taken.values()]);
  const below = { x: all.x, y: all.y + all.height + GAP_Y * 2 };
  const layout = { ...model.layout };

  if (missing.length > MANY) {
    const names = new Set(missing.map((t) => t.name));
    const inner = autoLayout({
      ...model,
      tables: model.tables.filter((t) => names.has(t.name)),
      views: model.views.filter((v) => names.has(v.name)),
      relations: model.relations.filter((r) => names.has(r.parent.table) && names.has(r.child.table)),
    });
    for (const [name, p] of Object.entries(inner)) layout[name] = { x: below.x + p.x, y: below.y + p.y };
    return { ...model, layout };
  }

  const neighbors = new Map<string, string[]>(missing.map((t) => [t.name, []]));
  for (const [left, right] of linksOf(model)) {
    neighbors.get(left)?.push(right);
    neighbors.get(right)?.push(left);
  }
  const waiting = new Set(missing);
  while (waiting.size > 0) {
    // 関係するものが先に置かれているものから置く
    const nearOf = (t: Item) => neighbors.get(t.name)?.find((n) => taken.has(n));
    const next = [...waiting].find((t) => nearOf(t) !== undefined) ?? ([...waiting][0] as Item);
    const base = taken.get(nearOf(next) ?? "");
    const size = roomOf({ x: 0, y: 0, ...tableSize(model, next, "both") });
    const boxes = [...taken.values()];
    const p = base ? beside(boxes, base, size) : nearestFree(boxes, size, below);
    layout[next.name] = { x: Math.round(p.x), y: Math.round(p.y) };
    taken.set(next.name, { ...size, ...p });
    waiting.delete(next);
  }
  return { ...model, layout };
}

/**
 * 開いている間に変わったファイルに、位置を補う。shown は、今の図での位置。
 * ファイルに位置がなくても、今の図にあるものは動かさない。それで済むなら、開き直したときと同じ場所に置く
 */
export function placeArrived(file: Model, shown: Model["layout"]): Model {
  const names = itemsOf(file).map((t) => t.name);
  const kept = names.flatMap((name): [string, Position][] => {
    const position = own(shown, name) ?? own(file.layout, name);
    return position ? [[name, position]] : [];
  });
  const missing = names.filter((name) => own(file.layout, name) === undefined);
  // まとめて並べるほど多ければ、1 つ増えるだけで全体が動くので、試さない
  if (kept.length < names.length && missing.length <= MANY && missing.length < names.length) {
    const reopened = placeAdded(file);
    const stays = kept.every(([name, p]) => {
      const q = own(reopened.layout, name);
      return p.x === q?.x && p.y === q.y;
    });
    if (stays) return reopened;
  }
  return placeAdded({ ...file, layout: Object.fromEntries(kept) });
}

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * 消えていたものを、前の図 base での位置に戻す。ほかのものは動かさない。その間に別のものがふさいでいれば、
 * 近くの空いた場所に置く。前の図でも重なっていた相手は、ふさいでいるとみなさない。
 * earlierName は、今の名前から、前の図での名前を引く。base にもないものは、置かずに残す
 */
export function placeBack(model: Model, base: Model, earlierName: (name: string) => string): Model {
  const items = itemsOf(model);
  const before = new Map(itemsOf(base).map((t) => [t.name, boxOf(base, t)]));
  const placed = items.filter((t) => own(model.layout, t.name) !== undefined);
  const present = placed.map((t) => ({ box: boxOf(model, t), was: before.get(earlierName(t.name)) }));
  const layout = { ...model.layout };
  const taken = present.map(({ box }) => box);
  const blocked: { name: string; box: Box }[] = [];
  for (const t of items) {
    const [was, position] = [before.get(t.name), own(base.layout, t.name)];
    if (own(model.layout, t.name) !== undefined || !was || !position) continue;
    const box = { ...position, ...tableSize(model, t, "both") };
    if (present.some((p) => overlaps(p.box, box) && !(p.was && overlaps(p.was, was))))
      blocked.push({ name: t.name, box });
    else {
      layout[t.name] = position;
      taken.push(box);
    }
  }
  // 前の位置に戻れるものを先に置いてから、残りの場所を探す
  for (const { name, box } of blocked) {
    const p = nearestFree(taken, box, box);
    layout[name] = { x: Math.round(p.x), y: Math.round(p.y) };
    taken.push({ ...box, ...layout[name] });
  }
  return { ...model, layout };
}

/** 並べ直す。names が 2 つ以上ならそれだけを、そうでなければ全体を並べる */
export function arrange(model: Model, names: readonly string[]): Model {
  if (names.length < 2) return { ...model, layout: autoLayout(model) };
  const chosen = new Set(names);
  const inside = (t: Item) => chosen.has(t.name);
  const others = itemsOf(model).filter((t) => !inside(t));
  const relations = model.relations.filter((r) => chosen.has(r.parent.table) && chosen.has(r.child.table));
  const part = {
    ...model,
    tables: model.tables.filter(inside),
    views: model.views.filter(inside),
    relations,
  };
  const items = itemsOf(part);
  const inner = autoLayout(part);
  const size = boundsOf(items.map((t) => boxOf({ ...part, layout: inner }, t)));
  const old = boundsOf(items.map((t) => boxOf(model, t)));
  const to = nearestFree(
    others.map((t) => boxOf(model, t)),
    size,
    old,
  );
  const moved = items.map((t) => {
    const p = own(inner, t.name) as Position;
    return [t.name, { x: Math.round(p.x - size.x + to.x), y: Math.round(p.y - size.y + to.y) }];
  });
  return { ...model, layout: { ...model.layout, ...Object.fromEntries(moved) } };
}

/**
 * 左か上にそろえるか、等間隔に並べる。そろえると重なるテーブルは、重ならないところまでずらす。
 * 等間隔は、縦と横のうち、広がりの大きいほうに並べる。
 */
export function align(model: Model, names: readonly string[], how: "left" | "top" | "even"): Model {
  const boxes = itemsOf(model)
    .filter((t) => names.includes(t.name))
    .map((t) => ({ name: t.name, ...boxOf(model, t) }));
  if (boxes.length < 2) return model;
  const all = boundsOf(boxes);
  // 並ぶ向き。左にそろえるときは縦、上にそろえるときは横に並ぶ
  const vertical = how === "left" || (how === "even" && all.height > all.width);
  const [at, length] = vertical ? (["y", "height"] as const) : (["x", "width"] as const);
  boxes.sort((a, b) => a[at] - b[at]);
  const last = Math.max(...boxes.map((b) => b[at] + b[length]));
  const space = last - all[at] - boxes.reduce((n, b) => n + b[length], 0);
  const gap = Math.max(space / (boxes.length - 1), MARGIN);
  const layout = { ...model.layout };
  let next = all[at];
  for (const b of boxes) {
    const along = how === "even" ? next : Math.max(b[at], next);
    const p = { x: b.x, y: b.y, [at]: Math.round(along) };
    if (how === "left") p.x = all.x;
    if (how === "top") p.y = all.y;
    layout[b.name] = p;
    next = along + b[length] + (how === "even" ? gap : MARGIN);
  }
  return { ...model, layout };
}
