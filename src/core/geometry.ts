// ER 図の寸法と線の経路。画面の実測に頼らず計算で決めるので、
// 画面の外にある大量のテーブルも、描画せずに線を引ける。
import type { Cardinality, Column, Model, Position, Relation, Table } from "./model.ts";
import { resolveType } from "./model.ts";

/** 図に表示する名前 */
export type NameMode = "logical" | "physical" | "both";

export const HEADER = 30;
export const ROW = 22;
const MARK = 30;
const GAP = 12;
const PADDING = 10;

export interface Box extends Position {
  width: number;
  height: number;
}

/** 等幅に近い見積もり。全角は半角のおよそ 1.7 倍の幅になる */
export function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += (ch.codePointAt(0) as number) < 0x2000 ? 7.4 : 12.6;
  return Math.ceil(width);
}

export function displayName(
  item: { name: string; logicalName?: string | undefined },
  mode: NameMode,
): string {
  if (mode === "physical") return item.name;
  const logical = item.logicalName ?? item.name;
  return mode === "both" && item.logicalName !== undefined ? `${logical} / ${item.name}` : logical;
}

export function columnTypeLabel(model: Pick<Model, "domains">, column: Column, mode: NameMode): string {
  if (column.domain !== undefined && mode !== "physical") return column.domain;
  return resolveType(model, column);
}

export interface TableSize {
  width: number;
  height: number;
}

/** 図に表示する細かさ。すべてのカラム、キーのカラムだけ、テーブルの名前だけ */
export type Detail = "all" | "keys" | "names";

export function shownColumns(table: Table, foreignKeys: ReadonlySet<string>, detail: Detail): Column[] {
  if (detail === "all") return table.columns;
  if (detail === "names") return [];
  const key = table.primaryKey?.columns ?? [];
  return table.columns.filter((c) => key.includes(c.name) || foreignKeys.has(c.name));
}

/** テーブルの寸法。shown は、一部のカラムだけを表示するときに渡す */
export function tableSize(
  model: Pick<Model, "domains">,
  table: Table,
  mode: NameMode,
  shown?: readonly Column[],
): TableSize {
  let names = 0;
  let types = 0;
  for (const c of shown ?? table.columns) {
    names = Math.max(names, textWidth(displayName(c, mode)));
    types = Math.max(types, textWidth(columnTypeLabel(model, c, mode)));
  }
  const rows = shown?.length ?? Math.max(table.columns.length, 1);
  const body = MARK + names + GAP + types + PADDING;
  const title = textWidth(displayName(table, mode)) * 1.1 + PADDING * 2 + 16;
  return {
    width: Math.round(Math.min(Math.max(body, title, 140), 520)),
    height: HEADER + rows * ROW + (rows > 0 ? 4 : 0),
  };
}

/** テーブルの上端から見た、カラムの行の中央の高さ。表示していないカラムなら、見出しの中央 */
export function columnOffset(shown: readonly Column[], column: string | undefined): number {
  const i = shown.findIndex((c) => c.name === column);
  return i < 0 ? HEADER / 2 : HEADER + i * ROW + ROW / 2;
}

/** 線の端。side は、テーブルから線が出る向き(右なら 1) */
export interface End extends Position {
  side: 1 | -1;
}

const STUB = 28;

/** 親と子の位置関係から、どちらの側面をつなぐかを決める */
export function connect(parent: Box, parentY: number, child: Box, childY: number): [End, End] {
  const py = parent.y + parentY;
  const cy = child.y + childY;
  const right = (b: Box) => b.x + b.width;
  if (child.x >= right(parent) + STUB * 2) {
    return [
      { x: right(parent), y: py, side: 1 },
      { x: child.x, y: cy, side: -1 },
    ];
  }
  if (parent.x >= right(child) + STUB * 2) {
    return [
      { x: parent.x, y: py, side: -1 },
      { x: right(child), y: cy, side: 1 },
    ];
  }
  // 左右に重なっている(自己参照を含む)ときは、両方とも右側から出して回り込む
  return [
    { x: right(parent), y: py, side: 1 },
    { x: right(child), y: cy, side: 1 },
  ];
}

export function routePath(a: End, b: End): string {
  const middle = a.side === b.side ? Math.max(a.x, b.x) + STUB : (a.x + b.x) / 2;
  return `M${a.x},${a.y} H${middle} V${b.y} H${b.x}`;
}

/** 破線の 1 周期の長さ */
const DASH = [6, 4] as const;
export const DASH_ARRAY = DASH.join(" ");

/**
 * routePath のうち、area の中だけの経路。長い破線は描画が重いので、見えるところだけを描くために使う。
 * area が変わっても破線の模様がずれないよう、切る位置は破線の周期に合わせる。
 */
export function visibleRoute(a: End, b: End, area: Box): string {
  const middle = a.side === b.side ? Math.max(a.x, b.x) + STUB : (a.x + b.x) / 2;
  const period = DASH[0] + DASH[1];
  /** from から to までの 1 辺のうち、low から high までに入るところ */
  const cut = (from: number, to: number, low: number, high: number): [number, number] | undefined => {
    const way = Math.sign(to - from);
    const [near, far] = way < 0 ? [high, low] : [low, high];
    const skipped = Math.floor(Math.max((near - from) * way, 0) / period) * period;
    const length = Math.min((far - from) * way, Math.abs(to - from));
    return length > skipped ? [from + skipped * way, from + length * way] : undefined;
  };
  const [right, bottom] = [area.x + area.width, area.y + area.height];
  const across = (y: number, from: number, to: number) => {
    const part = y >= area.y && y <= bottom ? cut(from, to, area.x, right) : undefined;
    return part ? `M${part[0]},${y} H${part[1]}` : "";
  };
  const down = middle >= area.x && middle <= right ? cut(a.y, b.y, area.y, bottom) : undefined;
  return [across(a.y, a.x, middle), down ? `M${middle},${down[0]} V${down[1]}` : "", across(b.y, middle, b.x)]
    .filter((part) => part !== "")
    .join(" ");
}

/** 多重度の記号。1 は縦線、多は三つ又、0 は丸で表す */
export function endMark(end: End, cardinality: Cardinality): string {
  const at = (d: number) => end.x + end.side * d;
  const bar = (d: number) => `M${at(d)},${end.y - 6} V${end.y + 6}`;
  const many = cardinality.endsWith("n");
  const optional = cardinality.startsWith("0");
  const max = many ? `M${at(0)},${end.y - 7} L${at(12)},${end.y} L${at(0)},${end.y + 7}` : bar(8);
  const c = at(18);
  const min = optional ? `M${c - 4},${end.y} a4,4 0 1,0 8,0 a4,4 0 1,0 -8,0` : bar(many ? 17 : 13);
  return `${max} ${min}`;
}

/** 子の外部キーが主キーの一部か(親がなければ子を特定できない関係か) */
export function isIdentifying(child: Table | undefined, relation: Relation): boolean {
  const key = child?.primaryKey?.columns ?? [];
  return relation.child.columns.every((c) => key.includes(c));
}
