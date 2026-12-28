import { Handle, type Node, type NodeProps, Position, useViewportStore } from "@xyflow/react";
import { type CSSProperties, memo } from "react";
import type { Mark } from "../../core/compare/listing.ts";
import {
  columnTypeLabel,
  displayName,
  lineCount,
  type NameMode,
  type Row,
  textWidth,
} from "../../core/geometry.ts";
import { type Domain, type Item, isView, viewKind } from "../../core/model.ts";
import { useText } from "../text.tsx";

export type TableNodeType = Node<
  {
    table: Item;
    /** 表示するカラム */
    columns: Row[];
    domains: Domain[];
    foreignKeys: ReadonlySet<string>;
    mode: NameMode;
    /** 指している線の端になっていて、強調するカラム */
    marked: readonly string[] | undefined;
    /** 比べて違いがあったときの印。例: 違い 2 */
    differing: Mark | undefined;
    /** 枠の下の、何もない高さ。縮小したときに、札の分だけ枠を伸ばすのに使う */
    room: number;
  },
  "table"
>;

/** これより縮小したら、カラムの代わりに、テーブルの名前だけを大きく描く */
export const DETAIL_ZOOM = 0.35;
/** 縮小したときの、画面の上での名前の大きさ(px) */
const NAME_SIZE = 10;
/** これより縮小すると、読める大きさの名前は枠に収まらない */
const NAME_ZOOM = 0.15;
const STEP = 1.08;
/** textWidth が見積もる文字の大きさ(px) */
const FONT_SIZE = 12.5;
/** これより縮小すると、文字は読めない。違いのあるテーブルは、全体を濃く塗って示す */
export const FAR_ZOOM = 0.1;

/**
 * 縮小したときの名前の文字の大きさを、図の座標で表したもの。
 * 倍率が少し変わるたびに全テーブルを組み直さないよう、段階に分ける。
 */
export function overviewNameSize(zoom: number): number {
  const size = NAME_SIZE / Math.min(Math.max(zoom, NAME_ZOOM), DETAIL_ZOOM);
  return Math.ceil(STEP ** Math.ceil(Math.log(size) / Math.log(STEP)) * 10) / 10;
}

const LARGEST = NAME_SIZE / NAME_ZOOM;
/** 名前と札をどちらも入れるために、文字を小さくしてよい限度 */
const SMALLEST = LARGEST * 0.8;

/** 縮小したときに、札と名前を枠に収めるための、文字の大きさの上限と高さの上限 */
function overviewFit(name: string, short: string, width: number, height: number) {
  const across = width - 12;
  // 枠の線と、文字の左右の余白を除いた幅で数える
  const fits = (size: number) =>
    (1.2 + 1.15 * lineCount(name, width - 6 - 0.4 * size, size)) * size <= height - 6;
  let size = LARGEST * STEP;
  while (size > SMALLEST && !fits(size)) size *= 0.96;
  size = Math.max(size, SMALLEST);
  return {
    maxHeight: height,
    "--fit-height": `${height - 6}px`,
    "--fit-size": `min(var(--name-size), ${size.toFixed(1)}px)`,
    "--mark-size": `min(var(--fit-size), ${((across * FONT_SIZE) / textWidth(short)).toFixed(1)}px)`,
  } as CSSProperties;
}

export const TableNode = memo(function TableNode({
  data,
  selected,
  width = 0,
  height = 0,
}: NodeProps<TableNodeType>) {
  const { table, columns, domains, foreignKeys, mode, marked, differing, room } = data;
  const t = useText();
  const detailed = useViewportStore((s) => s.transform[2] >= DETAIL_ZOOM);
  const view = isView(table);
  const kind = viewKind(table);
  const key = new Set(view ? undefined : table.primaryKey?.columns);
  const name = displayName(table, detailed || mode !== "both" ? mode : "logical");
  const [mark, short] = differing ? [t.say(differing.text), t.say(differing.short)] : ["", ""];
  const look = view ? (table.materialized ? " view materialized" : " view") : "";
  return (
    <>
      {differing && detailed && <span className="differing">{mark}</span>}
      <div
        className={`table-node${look}${selected ? " selected" : ""}${detailed ? "" : " overview"}${differing === undefined ? "" : " differs"}`}
        title={table.comment}
        style={differing && !detailed ? overviewFit(name, short, width, height + room) : undefined}
      >
        {/* 縮小すると、枠の外には札を置く場所がない。隣と重ならないよう、枠の中に入れる */}
        {differing && !detailed && (
          <div className="differing overview" title={mark}>
            {short}
          </div>
        )}
        <Handle
          id="target"
          type="target"
          position={Position.Left}
          // ビューは、外部キーの親にも子にもなれない
          isConnectable={!view}
          isConnectableStart={false}
          className={view ? "anchor" : "drop-area"}
        />
        {kind !== undefined && detailed ? (
          <div className="table-title">
            <span>{name}</span>
            <small>{t(`term.${kind}`)}</small>
          </div>
        ) : (
          <div className="table-title">{name}</div>
        )}
        {detailed &&
          columns.map((c) => (
            <div
              className={`table-row${marked?.includes(c.name) ? " marked" : ""}`}
              key={c.name}
              title={c.comment}
            >
              <span className="mark">
                {key.has(c.name) && <b className="pk">PK</b>}
                {foreignKeys.has(c.name) && <b className="fk">FK</b>}
              </span>
              <span
                className={`column-name${("notNull" in c && c.notNull) || key.has(c.name) ? " required" : ""}`}
              >
                {displayName(c, mode)}
              </span>
              <span className="column-type">{columnTypeLabel({ domains }, c, mode)}</span>
            </div>
          ))}
        <Handle
          id="source"
          type="source"
          position={Position.Right}
          isConnectable={!view}
          className={view ? "anchor" : "link-handle"}
          title={view ? undefined : t("diagram.connect")}
        />
      </div>
    </>
  );
});
