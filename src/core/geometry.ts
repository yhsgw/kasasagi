// ER 図の寸法と線の経路。画面の実測に頼らず計算で決めるので、
// 画面の外にある大量のテーブルも、描画せずに線を引ける。
import type {
  Cardinality,
  Column,
  Item,
  Model,
  Position,
  Relation,
  Table,
  ViewColumn,
  ViewKind,
} from "./model.ts";
import { isView, resolveType, viewKind } from "./model.ts";

/** 図に表示する名前 */
export type NameMode = "logical" | "physical" | "both";

export const HEADER = 30;
export const ROW = 22;
const MARK = 30;
const GAP = 12;
const PADDING = 10;
/** 見出しの右端の、つなぐ丸の場所 */
const HANDLE = 16;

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

/** 幅 width の枠に、大きさ size の文字で書いたときの行数の見積もり */
export function lineCount(text: string, width: number, size: number): number {
  let lines = 1;
  let used = 0;
  // 英数字の続きは途中で折らず、「ー」や小さいかなは行の先頭に置かない(ブラウザの折り返しと同じ)
  for (const [part] of text.matchAll(/\w+|\W[ーぁぃぅぇぉっゃゅょァィゥェォッャュョ、。)」』]*/gu)) {
    const wide = (textWidth(part) * size) / 12.5;
    if (used > 0 && used + wide > width) {
      lines++;
      used = 0;
    }
    lines += Math.max(Math.ceil(wide / width) - 1, 0);
    used += wide > width ? wide % width : wide;
  }
  return lines;
}

/** それぞれの箱の下に、ほかの箱まで何もない高さ。max まで調べる */
export function roomBelow(boxes: readonly Box[], targets: readonly Box[], max: number): number[] {
  return targets.map((t) => {
    const bottom = t.y + t.height;
    let room = max;
    for (const b of boxes) {
      const gap = b.y - bottom;
      // 重ねて置かれた箱があれば、伸ばさない
      if (b === t || gap >= room || b.y + b.height <= bottom) continue;
      if (b.x < t.x + t.width && t.x < b.x + b.width) room = Math.max(gap, 0);
    }
    return room;
  });
}

export function displayName(
  item: { name: string; logicalName?: string | undefined },
  mode: NameMode,
): string {
  if (mode === "physical") return item.name;
  const logical = item.logicalName ?? item.name;
  return mode === "both" && item.logicalName !== undefined ? `${logical} / ${item.name}` : logical;
}

export function columnTypeLabel(model: Pick<Model, "domains">, column: Row, mode: NameMode): string {
  if ("domain" in column && column.domain !== undefined && mode !== "physical") return column.domain;
  return resolveType(model, column);
}

/** 見出しの右端に出すビューの種類の、文字の大きさの割合 */
export const KIND_SCALE = 0.84;
/**
 * 見出しで、ビューの種類のために空ける幅。
 * 自動配置の計算に入り、結果はモデルのファイルに保存される。出す文字を変えても、ここは変えない
 */
const KIND_WIDTHS: Record<ViewKind, number> = { view: 38, materializedView: 139 };

export interface TableSize {
  width: number;
  height: number;
}

/** 図に表示する細かさ。すべてのカラム、キーのカラムだけ、テーブルの名前だけ */
export type Detail = "all" | "keys" | "names";

/** 図の 1 行。ビューのカラムには、必須もデフォルトもない */
export type Row = Column | ViewColumn;

export function shownColumns(item: Item, foreignKeys: ReadonlySet<string>, detail: Detail): Row[] {
  if (detail === "all") return item.columns;
  if (detail === "names" || isView(item)) return [];
  const table = item;
  const key = table.primaryKey?.columns ?? [];
  return table.columns.filter((c) => key.includes(c.name) || foreignKeys.has(c.name));
}

/** テーブルかビューの寸法。shown は、一部のカラムだけを表示するときに渡す */
export function tableSize(
  model: Pick<Model, "domains">,
  table: Item,
  mode: NameMode,
  shown?: readonly Row[],
): TableSize {
  let names = 0;
  let types = 0;
  for (const c of shown ?? table.columns) {
    names = Math.max(names, textWidth(displayName(c, mode)));
    types = Math.max(types, textWidth(columnTypeLabel(model, c, mode)));
  }
  const rows = shown?.length ?? Math.max(table.columns.length, 1);
  const body = MARK + names + GAP + types + PADDING;
  const kind = viewKind(table);
  const aside = kind === undefined ? HANDLE : KIND_WIDTHS[kind] * KIND_SCALE + GAP;
  const title = textWidth(displayName(table, mode)) * 1.1 + PADDING * 2 + aside;
  return {
    width: Math.round(Math.min(Math.max(body, title, 140), 520)),
    height: HEADER + rows * ROW + (rows > 0 ? 4 : 0),
  };
}

/** テーブルの上端から見た、カラムの行の中央の高さ。表示していないカラムなら、見出しの中央 */
export function columnOffset(shown: readonly Row[], column: string | undefined): number {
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

/** 元からビューへの点線。外部キーの破線より細かい */
export const DOTS = [2, 4] as const;
export const DOT_ARRAY = DOTS.join(" ");

/**
 * routePath のうち、area の中だけの経路。長い破線は描画が重いので、見えるところだけを描くために使う。
 * area が変わっても破線の模様がずれないよう、切る位置は破線の周期に合わせる。
 */
export function visibleRoute(a: End, b: End, area: Box, dash: readonly [number, number] = DASH): string {
  const middle = a.side === b.side ? Math.max(a.x, b.x) + STUB : (a.x + b.x) / 2;
  const period = dash[0] + dash[1];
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

/** ビューの側の端に付ける、三角の矢印 */
export function arrow(end: End): string {
  const back = end.x + end.side * 11;
  return `M${back},${end.y - 6} L${end.x},${end.y} L${back},${end.y + 6} z`;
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
