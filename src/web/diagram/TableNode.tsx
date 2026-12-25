import { Handle, type Node, type NodeProps, Position, useViewportStore } from "@xyflow/react";
import { memo } from "react";
import { columnTypeLabel, displayName, type NameMode } from "../../core/geometry.ts";
import type { Column, Domain, Table } from "../../core/model.ts";

export type TableNodeType = Node<
  {
    table: Table;
    /** 表示するカラム */
    columns: Column[];
    domains: Domain[];
    foreignKeys: ReadonlySet<string>;
    mode: NameMode;
    /** 指している線の端になっていて、強調するカラム */
    marked: readonly string[] | undefined;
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

/**
 * 縮小したときの名前の文字の大きさを、図の座標で表したもの。
 * 倍率が少し変わるたびに全テーブルを組み直さないよう、段階に分ける。
 */
export function overviewNameSize(zoom: number): number {
  const size = NAME_SIZE / Math.min(Math.max(zoom, NAME_ZOOM), DETAIL_ZOOM);
  return Math.ceil(STEP ** Math.ceil(Math.log(size) / Math.log(STEP)) * 10) / 10;
}

export const TableNode = memo(function TableNode({ data, selected }: NodeProps<TableNodeType>) {
  const { table, columns, domains, foreignKeys, mode, marked } = data;
  const detailed = useViewportStore((s) => s.transform[2] >= DETAIL_ZOOM);
  const key = new Set(table.primaryKey?.columns);
  return (
    <div
      className={`table-node${selected ? " selected" : ""}${detailed ? "" : " overview"}`}
      title={table.comment}
    >
      <Handle
        id="target"
        type="target"
        position={Position.Left}
        isConnectableStart={false}
        className="drop-area"
      />
      <div className="table-title">{displayName(table, detailed || mode !== "both" ? mode : "logical")}</div>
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
            <span className={`column-name${c.notNull || key.has(c.name) ? " required" : ""}`}>
              {displayName(c, mode)}
            </span>
            <span className="column-type">{columnTypeLabel({ domains }, c, mode)}</span>
          </div>
        ))}
      <Handle
        id="source"
        type="source"
        position={Position.Right}
        className="link-handle"
        title="ここから子のテーブルへドラッグして、リレーションを作る"
      />
    </div>
  );
});
