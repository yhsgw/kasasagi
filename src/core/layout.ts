// 配置のないテーブルに、位置を割り当てる。
import dagre from "@dagrejs/dagre";
import { tableSize } from "./geometry.ts";
import { type Model, own, type Position, type Table } from "./model.ts";

const GAP_X = 80;
const GAP_Y = 50;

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
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  return {
    width: Math.max(...boxes.map((b) => b.x + b.width)) - left,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - top,
    positions: boxes.map((b) => [b.name, { x: b.x - left, y: b.y - top }]),
  };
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
