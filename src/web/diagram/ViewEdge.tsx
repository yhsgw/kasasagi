// 元になるテーブルやビューから、ビューへの線。選べない。
import { type Edge, type EdgeProps, useInternalNode } from "@xyflow/react";
import { memo } from "react";
import { arrow, connect, DOT_ARRAY, DOTS, HEADER, routePath, visibleRoute } from "../../core/geometry.ts";
import { boxOf, useVisibleArea } from "./RelationEdge.tsx";
import type { TableNodeType } from "./TableNode.tsx";

export type ViewEdgeType = Edge<Record<string, never>, "view">;

export const ViewEdge = memo(function ViewEdge(props: EdgeProps<ViewEdgeType>) {
  const source = useInternalNode<TableNodeType>(props.source);
  const view = useInternalNode<TableNodeType>(props.target);
  const area = useVisibleArea();
  if (!source || !view) return null;
  // どのカラムを使うかは示さないので、見出しどうしを結ぶ
  const [from, to] = connect(boxOf(source), HEADER / 2, boxOf(view), HEADER / 2);
  // 縮小したときは、外部キーの線と同じく、軽くするために実線にする
  return (
    <g className="view-link" data-source={props.source} data-view={props.target}>
      <path
        className="line"
        d={area ? visibleRoute(from, to, area, DOTS) : routePath(from, to)}
        strokeDasharray={area ? DOT_ARRAY : undefined}
      />
      <path className="end" d={arrow(to)} />
    </g>
  );
});
