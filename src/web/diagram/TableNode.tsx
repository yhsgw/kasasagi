import { Handle, type Node, type NodeProps, Position, useViewportStore } from "@xyflow/react";
import { memo } from "react";
import { columnTypeLabel, displayName, type NameMode } from "../../core/geometry.ts";
import type { Domain, Table } from "../../core/model.ts";

export type TableNodeType = Node<
  { table: Table; domains: Domain[]; foreignKeys: ReadonlySet<string>; mode: NameMode },
  "table"
>;

/** これより縮小したら、読めない細部は描かない */
const DETAIL_ZOOM = 0.35;

export const TableNode = memo(function TableNode({ data, selected }: NodeProps<TableNodeType>) {
  const { table, domains, foreignKeys, mode } = data;
  const detailed = useViewportStore((s) => s.transform[2] >= DETAIL_ZOOM);
  const key = new Set(table.primaryKey?.columns);
  return (
    <div className={`table-node${selected ? " selected" : ""}`} title={table.comment}>
      <Handle
        id="target"
        type="target"
        position={Position.Left}
        isConnectableStart={false}
        className="drop-area"
      />
      <div className="table-title">{displayName(table, mode)}</div>
      {detailed ? (
        table.columns.map((c) => (
          <div className="table-row" key={c.name} title={c.comment}>
            <span className="mark">
              {key.has(c.name) && <b className="pk">PK</b>}
              {foreignKeys.has(c.name) && <b className="fk">FK</b>}
            </span>
            <span className={`column-name${c.notNull || key.has(c.name) ? " required" : ""}`}>
              {displayName(c, mode)}
            </span>
            <span className="column-type">{columnTypeLabel({ domains }, c, mode)}</span>
          </div>
        ))
      ) : (
        <div className="table-simple" />
      )}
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
