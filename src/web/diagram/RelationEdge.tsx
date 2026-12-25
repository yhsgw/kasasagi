import { type Edge, type EdgeProps, useInternalNode } from "@xyflow/react";
import { memo } from "react";
import { columnOffset, connect, endMark, isIdentifying, routePath } from "../../core/geometry.ts";
import type { Relation } from "../../core/model.ts";
import type { TableNodeType } from "./TableNode.tsx";

export type RelationEdgeType = Edge<{ relation: Relation; parentCardinality: "1" | "0..1" }, "relation">;

export const RelationEdge = memo(function RelationEdge(props: EdgeProps<RelationEdgeType>) {
  const parent = useInternalNode<TableNodeType>(props.source);
  const child = useInternalNode<TableNodeType>(props.target);
  if (!parent || !child || !props.data) return null;
  const { relation, parentCardinality } = props.data;

  const box = (n: typeof parent) => ({
    ...n.internals.positionAbsolute,
    width: n.width ?? 0,
    height: n.height ?? 0,
  });
  const [from, to] = connect(
    box(parent),
    columnOffset(parent.data.table, relation.parent.columns[0]),
    box(child),
    columnOffset(child.data.table, relation.child.columns[0]),
  );
  const path = routePath(from, to);
  const dashed = !isIdentifying(child.data.table, relation);
  return (
    <g className={`relation${props.selected ? " selected" : ""}`} data-relation={relation.name}>
      <path
        className="react-flow__edge-interaction"
        d={path}
        fill="none"
        strokeOpacity={0}
        strokeWidth={16}
      />
      <path className="line" d={path} strokeDasharray={dashed ? "6 4" : undefined} />
      <path className="end" d={endMark(from, parentCardinality)} />
      <path className="end" d={endMark(to, relation.childCardinality)} />
    </g>
  );
});
