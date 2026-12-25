// 配置のないテーブルに、位置を割り当てる。
import dagre from "@dagrejs/dagre";
import { type Box, HEADER, ROW, tableSize } from "./geometry.ts";
import { type Model, own, type Position, type Table } from "./model.ts";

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

/** 横幅をそろえずに、左上から順に並べる。リレーションのないテーブルの置き場所に使う */
export function placeInRows(
  model: Model,
  tables: readonly Table[],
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
 * 全体を自動で配置する。リレーションでつながったまとまりごとに親を左、子を右に並べ、
 * まとまりどうしは横幅を決めて順に並べる。つながりのないテーブルは最後に置く。
 */
export function autoLayout(model: Model): Record<string, Position> {
  const blocks = connectedGroups(model)
    .filter((g) => g.length > 1)
    .map((g) => layoutGroup(model, g))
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
  const alone = model.tables.filter((t) => !Object.hasOwn(layout, t.name));
  const below = blocks.length > 0 ? y + rowHeight + GAP_Y * 2 : 0;
  return { ...layout, ...placeInRows(model, alone, { x: 0, y: below }, maxWidth) };
}

/** リレーションでつながったテーブルのまとまり */
function connectedGroups(model: Model): Table[][] {
  const neighbors = new Map<string, string[]>(model.tables.map((t) => [t.name, []]));
  for (const r of model.relations) {
    neighbors.get(r.parent.table)?.push(r.child.table);
    neighbors.get(r.child.table)?.push(r.parent.table);
  }
  const byName = new Map(model.tables.map((t) => [t.name, t]));
  const seen = new Set<string>();
  const groups: Table[][] = [];
  for (const start of model.tables) {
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
    groups.push(queue.map((n) => byName.get(n) as Table));
  }
  return groups;
}

interface Block {
  width: number;
  height: number;
  positions: [string, Position][];
}

function layoutGroup(model: Model, tables: Table[]): Block {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "LR", nodesep: GAP_Y, ranksep: GAP_X + 40 });
  graph.setDefaultEdgeLabel(() => ({}));
  const members = new Set(tables.map((t) => t.name));
  for (const t of tables) graph.setNode(t.name, { ...tableSize(model, t, "both") });
  for (const r of model.relations) {
    if (members.has(r.parent.table) && r.parent.table !== r.child.table) {
      graph.setEdge(r.parent.table, r.child.table);
    }
  }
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

const boxOf = (model: Model, table: Table): Box => ({
  ...(own(model.layout, table.name) ?? { x: 0, y: 0 }),
  ...tableSize(model, table, "both"),
});

/** ほかと重ならない場所のうち、from にいちばん近いところ */
function nearestFree(
  taken: readonly Box[],
  size: { width: number; height: number },
  from: Position,
): Position {
  const isFree = (p: Position) =>
    taken.every(
      (b) =>
        p.x >= b.x + b.width + MARGIN ||
        b.x >= p.x + size.width + MARGIN ||
        p.y >= b.y + b.height + MARGIN ||
        b.y >= p.y + size.height + MARGIN,
    );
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

/** 新しいテーブルの場所。near の右、だめなら下、それもだめなら近くの空いた場所 */
export function placeNew(model: Model, near: string | undefined, otherwise: Position): Position {
  const taken = model.tables.map((t) => {
    const b = boxOf(model, t);
    return { ...b, width: Math.max(b.width, ROOM.width), height: Math.max(b.height, ROOM.height) };
  });
  const base = taken[model.tables.findIndex((t) => t.name === near)];
  if (!base) return nearestFree(taken, ROOM, otherwise);
  const right = { x: base.x + base.width + GAP_X, y: base.y };
  const below = { x: base.x, y: base.y + base.height + GAP_Y };
  for (const p of [right, below]) {
    const free = nearestFree(taken, ROOM, p);
    if (free.x === p.x && free.y === p.y) return p;
  }
  return nearestFree(taken, ROOM, right);
}

/** 並べ直す。names が 2 つ以上ならそれだけを、そうでなければ全体を並べる */
export function arrange(model: Model, names: readonly string[]): Model {
  if (names.length < 2) return { ...model, layout: autoLayout(model) };
  const chosen = new Set(names);
  const [tables, others] = [true, false].map((x) => model.tables.filter((t) => chosen.has(t.name) === x)) as [
    Table[],
    Table[],
  ];
  const relations = model.relations.filter((r) => chosen.has(r.parent.table) && chosen.has(r.child.table));
  const part = { ...model, tables, relations };
  const inner = autoLayout(part);
  const size = boundsOf(tables.map((t) => boxOf({ ...part, layout: inner }, t)));
  const old = boundsOf(tables.map((t) => boxOf(model, t)));
  const to = nearestFree(
    others.map((t) => boxOf(model, t)),
    size,
    old,
  );
  const moved = tables.map((t) => {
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
  const boxes = model.tables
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

/** 配置が一部だけ欠けているモデルを補う。手で書いたファイルや、他のツールが作ったファイルのため */
export function fillLayout(model: Model): Model {
  const missing = model.tables.filter((t) => !Object.hasOwn(model.layout, t.name));
  if (missing.length === 0) return model;
  if (missing.length === model.tables.length) return { ...model, layout: autoLayout(model) };
  let bottom = 0;
  for (const t of model.tables) {
    const p = own(model.layout, t.name);
    if (p) bottom = Math.max(bottom, p.y + tableSize(model, t, "both").height + GAP_Y * 2);
  }
  const added = placeInRows(model, missing, { x: 0, y: bottom }, 2400);
  return { ...model, layout: { ...model.layout, ...added } };
}
