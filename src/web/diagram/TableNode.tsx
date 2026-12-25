import { Handle, type Node, type NodeProps, Position, useViewportStore } from "@xyflow/react";
import { memo } from "react";
import { columnTypeLabel, displayName, type NameMode, type Row } from "../../core/geometry.ts";
import { type Domain, type Item, isView, viewLabel } from "../../core/model.ts";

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
    differing: string | undefined;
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
  const { table, columns, domains, foreignKeys, mode, marked, differing } = data;
  const detailed = useViewportStore((s) => s.transform[2] >= DETAIL_ZOOM);
  const view = isView(table);
  const kind = viewLabel(table);
  const key = new Set(view ? undefined : table.primaryKey?.columns);
  const name = displayName(table, detailed || mode !== "both" ? mode : "logical");
  const look = view ? (table.materialized ? " view materialized" : " view") : "";
  return (
    <>
      {differing !== undefined && (
        <span className={`differing${detailed ? "" : " overview"}`}>{differing}</span>
      )}
      <div
        className={`table-node${look}${selected ? " selected" : ""}${detailed ? "" : " overview"}${differing === undefined ? "" : " differs"}`}
        title={table.comment}
      >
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
            <small>{kind}</small>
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
          title={view ? undefined : "ここから子のテーブルへドラッグして、リレーションを作る"}
        />
      </div>
    </>
  );
});
