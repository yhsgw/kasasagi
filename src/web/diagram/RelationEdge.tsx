import { type Edge, type EdgeProps, useInternalNode, useViewportStore } from "@xyflow/react";
import { memo, useMemo } from "react";
import {
  type Box,
  columnOffset,
  connect,
  DASH_ARRAY,
  endMark,
  isIdentifying,
  routePath,
  visibleRoute,
} from "../../core/geometry.ts";
import type { Relation } from "../../core/model.ts";
import { DETAIL_ZOOM, type TableNodeType } from "./TableNode.tsx";

export type RelationEdgeType = Edge<{ relation: Relation; parentCardinality: "1" | "0..1" }, "relation">;

const CELL = 1000;

/** 見えている範囲を、少し広めに区切ったもの。少し動かすたびに線を描き直さないため、区切りの単位で変わる */
function useVisibleArea(): Box | undefined {
  const key = useViewportStore(({ transform: [x, y, zoom], width, height }) => {
    if (zoom < DETAIL_ZOOM) return "";
    const low = (v: number) => Math.floor(-v / zoom / CELL - 0.2) * CELL;
    const high = (v: number, size: number) => Math.ceil((size - v) / zoom / CELL + 0.2) * CELL;
    return [low(x), low(y), high(x, width), high(y, height)].join(" ");
  });
  return useMemo(() => {
    if (key === "") return undefined;
    const [x, y, right, bottom] = key.split(" ").map(Number) as [number, number, number, number];
    return { x, y, width: right - x, height: bottom - y };
  }, [key]);
}

export const RelationEdge = memo(function RelationEdge(props: EdgeProps<RelationEdgeType>) {
  const parent = useInternalNode<TableNodeType>(props.source);
  const child = useInternalNode<TableNodeType>(props.target);
  const area = useVisibleArea();
  if (!parent || !child || !props.data) return null;
  const { relation, parentCardinality } = props.data;

  const box = (n: typeof parent) => ({
    ...n.internals.positionAbsolute,
    width: n.width ?? 0,
    height: n.height ?? 0,
  });
  const [from, to] = connect(
    box(parent),
    columnOffset(parent.data.columns, relation.parent.columns[0]),
    box(child),
    columnOffset(child.data.columns, relation.child.columns[0]),
  );
  const path = routePath(from, to);
  // 縮小すると破線は見分けられず、描画だけが重くなるので、実線にする
  const dashed = area !== undefined && !isIdentifying(child.data.table, relation);
  return (
    <g className={`relation${props.selected ? " selected" : ""}`} data-relation={relation.name}>
      <path
        className="react-flow__edge-interaction"
        d={path}
        fill="none"
        strokeOpacity={0}
        strokeWidth={16}
      />
      <path
        className="line"
        d={dashed ? visibleRoute(from, to, area) : path}
        strokeDasharray={dashed ? DASH_ARRAY : undefined}
      />
      <path className="end" d={endMark(from, parentCardinality)} />
      <path className="end" d={endMark(to, relation.childCardinality)} />
    </g>
  );
});
