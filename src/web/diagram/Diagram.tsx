import {
  Background,
  ControlButton,
  Controls,
  getViewportForBounds,
  MiniMap,
  type OnEdgesChange,
  type OnNodesChange,
  ReactFlow,
  type ReactFlowInstance,
  Position as Side,
} from "@xyflow/react";
import { type Ref, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { type NameMode, tableSize } from "../../core/geometry.ts";
import {
  type Model,
  own,
  type Position,
  parentCardinality,
  relationKey,
  type Table,
} from "../../core/model.ts";
import type { Selection } from "../selection.ts";
import { RelationEdge, type RelationEdgeType } from "./RelationEdge.tsx";
import { TableNode, type TableNodeType } from "./TableNode.tsx";

const nodeTypes = { table: TableNode };
const edgeTypes = { relation: RelationEdge };
const NO_KEYS: ReadonlySet<string> = new Set();
/** 開いた直後と取り込んだ直後の表示。文字が読めないほど縮小しないと入らない図は、左上から見せる */
const FIRST_VIEW = { minZoom: 0.4, maxZoom: 1, padding: 0.1, startZoom: 0.6, margin: 40 };
const ORIGIN: Position = { x: 0, y: 0 };

export interface DiagramHandle {
  /** テーブルが見える位置まで図を動かす */
  show(table: string): void;
  /** 次に図の内容が変わったとき、開いた直後と同じ見せ方にする */
  showImported(): void;
  /** 今見えている範囲で、新しいテーブルを置く場所 */
  freeSpot(): Position;
}

export interface DiagramProps {
  model: Model;
  mode: NameMode;
  selection: Selection;
  ref?: Ref<DiagramHandle>;
  /** テーブルと線の選択は続けて別々に届くので、最新の状態からの更新として渡す */
  onSelect(update: (selection: Selection) => Selection): void;
  onMove(positions: Record<string, Position>): void;
  onConnect(parent: string, child: string): void;
}

/** テーブルごとの外部キー列。内容が同じなら、同じ Set を使い回して再描画を防ぐ */
function useForeignKeys(model: Model): Map<string, ReadonlySet<string>> {
  const previous = useRef(new Map<string, ReadonlySet<string>>());
  return useMemo(() => {
    const next = new Map<string, Set<string>>();
    for (const r of model.relations) {
      const set = next.get(r.child.table) ?? new Set();
      for (const c of r.child.columns) set.add(c);
      next.set(r.child.table, set);
    }
    const stable = new Map<string, ReadonlySet<string>>();
    for (const [name, set] of next) {
      const old = previous.current.get(name);
      const same = old !== undefined && old.size === set.size && [...set].every((c) => old.has(c));
      stable.set(name, same ? old : set);
    }
    previous.current = stable;
    return stable;
  }, [model.relations]);
}

/** 図の四隅を表す線 */
function ShowAllIcon() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <path d="M1 4V1h3M8 1h3v3M11 8v3H8M4 11H1V8" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

type CacheKey = [Table, Model["domains"], NameMode, ReadonlySet<string>, Position, boolean];

export function Diagram(props: DiagramProps) {
  const { model, mode, selection, onSelect, onMove, onConnect, ref } = props;
  const [dragging, setDragging] = useState<Record<string, Position>>({});
  const flow = useRef<ReactFlowInstance<TableNodeType, RelationEdgeType>>(null);
  const container = useRef<HTMLDivElement>(null);
  const foreignKeys = useForeignKeys(model);

  // 変わっていないテーブルは同じオブジェクトを返し、描き直しを変更箇所だけに抑える
  const cache = useRef(new Map<string, { key: CacheKey; node: TableNodeType }>());
  const nodes = useMemo(() => {
    const selected = new Set(selection.tables);
    const next = new Map<string, { key: CacheKey; node: TableNodeType }>();
    const list = model.tables.map((table) => {
      const { name } = table;
      const fk = foreignKeys.get(name) ?? NO_KEYS;
      const position = own(dragging, name) ?? own(model.layout, name) ?? ORIGIN;
      const key: CacheKey = [table, model.domains, mode, fk, position, selected.has(name)];
      const old = cache.current.get(name);
      if (old && key.every((v, i) => v === old.key[i])) {
        next.set(name, old);
        return old.node;
      }
      const size = tableSize(model, table, mode);
      const node: TableNodeType = {
        id: name,
        type: "table",
        position,
        ...size,
        selected: selected.has(name),
        data: { table, domains: model.domains, foreignKeys: fk, mode },
        // 画面の外で未描画のテーブルにも線を引けるよう、接続点を先に伝える
        handles: [
          { id: "source", type: "source", position: Side.Right, x: size.width, y: 15, width: 1, height: 1 },
          { id: "target", type: "target", position: Side.Left, x: 0, y: 15, width: 1, height: 1 },
        ],
      };
      next.set(name, { key, node });
      return node;
    });
    cache.current = next;
    return list;
  }, [model, mode, foreignKeys, dragging, selection.tables]);

  const edges = useMemo(
    () =>
      model.relations.map((relation): RelationEdgeType => {
        const id = relationKey(relation);
        return {
          id,
          type: "relation",
          source: relation.parent.table,
          target: relation.child.table,
          sourceHandle: "source",
          targetHandle: "target",
          selected: id === selection.relation,
          data: { relation, parentCardinality: parentCardinality(model, relation) },
        };
      }),
    [model, selection.relation],
  );

  const onNodesChange = useCallback(
    (changes: Parameters<OnNodesChange<TableNodeType>>[0]) => {
      const moving: Record<string, Position> = {};
      const moved: Record<string, Position> = {};
      const select: { id: string; selected: boolean }[] = [];
      for (const c of changes) {
        if (c.type === "position" && c.position) (c.dragging ? moving : moved)[c.id] = c.position;
        if (c.type === "select") select.push(c);
      }
      if (Object.keys(moving).length > 0) setDragging((d) => ({ ...d, ...moving }));
      if (Object.keys(moved).length > 0) {
        setDragging({});
        onMove(moved);
      }
      if (select.length > 0) {
        onSelect((s) => {
          const tables = new Set(s.tables);
          for (const c of select) {
            if (c.selected) tables.add(c.id);
            else tables.delete(c.id);
          }
          return { tables: [...tables], relation: tables.size > 0 ? undefined : s.relation };
        });
      }
    },
    [onMove, onSelect],
  );

  const onEdgesChange = useCallback(
    (changes: Parameters<OnEdgesChange<RelationEdgeType>>[0]) => {
      for (const c of changes) {
        if (c.type !== "select") continue;
        onSelect((s) => {
          if (c.selected) return { tables: [], relation: c.id };
          return s.relation === c.id ? { ...s, relation: undefined } : s;
        });
      }
    },
    [onSelect],
  );

  /** テーブルが見えていなければ、見える位置まで図を動かす */
  const reveal = useCallback((name: string) => {
    const node = flow.current?.getNode(name);
    const area = container.current?.getBoundingClientRect();
    if (!node || !area || !flow.current) return;
    const { x, y, zoom } = flow.current.getViewport();
    const [width, height] = [node.width ?? 0, node.height ?? 0];
    const left = node.position.x * zoom + x;
    const top = node.position.y * zoom + y;
    const outside = left < 0 || top < 0 || left + 40 > area.width || top + 40 > area.height;
    if (outside) {
      const center = { x: node.position.x + width / 2, y: node.position.y + height / 2 };
      void flow.current.setCenter(center.x, center.y, { zoom: Math.max(zoom, 0.6) });
      return;
    }
    const over = Math.min(top + height * zoom + 12 - area.height, top - 12);
    if (over > 0) void flow.current.setViewport({ x, y: y - over, zoom });
  }, []);

  // 編集パネルが開くと図の範囲が狭くなるので、その描画が済んでから確かめる
  const only = selection.tables.length === 1 ? selection.tables[0] : undefined;
  useEffect(() => {
    if (only === undefined) return;
    const frame = requestAnimationFrame(() => reveal(only));
    return () => cancelAnimationFrame(frame);
  }, [only, reveal]);

  // 標準の全体表示(fitView)は、全テーブルの実測が済むまで保留される。テーブルは選択や移動で
  // 未測定に戻り、画面の外では測られないので、計算で決めた寸法を使って自分で合わせる
  const showAll = () => {
    const all = flow.current?.getNodes() ?? [];
    if (all.length > 0) void flow.current?.fitBounds(flow.current.getNodesBounds(all));
  };

  /** 読める大きさで全体が入るなら全体を、入らなければ左上から見せる */
  const showFirst = useCallback(() => {
    const area = container.current;
    const all = flow.current?.getNodes() ?? [];
    if (!area || !flow.current || all.length === 0) return;
    const bounds = flow.current.getNodesBounds(all);
    const { minZoom, maxZoom, padding, startZoom: zoom, margin } = FIRST_VIEW;
    const whole = getViewportForBounds(bounds, area.offsetWidth, area.offsetHeight, 0, maxZoom, padding);
    if (whole.zoom >= minZoom) {
      void flow.current.setViewport(whole);
      return;
    }
    // 角に何もない図でも、いちばん近いテーブルは見えるところまでずらす
    const distance = ({ position: p }: TableNodeType) => p.x - bounds.x + (p.y - bounds.y);
    const nearest = all.reduce((a, b) => (distance(b) < distance(a) ? b : a));
    const start = (edge: number, at: number, size: number, room: number) =>
      margin - zoom * Math.max(edge, at + size - (room - margin * 2) / zoom);
    void flow.current.setViewport({
      x: start(bounds.x, nearest.position.x, nearest.width ?? 0, area.offsetWidth),
      y: start(bounds.y, nearest.position.y, nearest.height ?? 0, area.offsetHeight),
      zoom,
    });
  }, []);

  // 新しいテーブルが図に渡ったあとでないと、全体の大きさが決まらない
  const firstRequested = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nodes が変わったあとに動かすため
  useEffect(() => {
    if (!firstRequested.current) return;
    firstRequested.current = false;
    const frame = requestAnimationFrame(showFirst);
    return () => cancelAnimationFrame(frame);
  }, [nodes, showFirst]);

  useImperativeHandle(ref, () => ({
    show: reveal,
    showImported() {
      firstRequested.current = true;
    },
    freeSpot() {
      const area = container.current?.getBoundingClientRect();
      if (!area || !flow.current) return ORIGIN;
      const { x, y } = flow.current.screenToFlowPosition({
        x: area.x + area.width * 0.3,
        y: area.y + area.height * 0.25,
      });
      const spot = { x: Math.round(x), y: Math.round(y) };
      const taken = Object.values(model.layout);
      while (taken.some((p) => Math.abs(p.x - spot.x) < 20 && Math.abs(p.y - spot.y) < 20)) {
        spot.x += 40;
        spot.y += 40;
      }
      return spot;
    },
  }));

  return (
    <ReactFlow<TableNodeType, RelationEdgeType>
      ref={container}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onInit={(instance) => {
        flow.current = instance;
        showFirst();
      }}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onConnect={(c) => onConnect(c.source, c.target)}
      onlyRenderVisibleElements
      minZoom={0.05}
      maxZoom={2}
      deleteKeyCode={null}
      connectionRadius={0}
      zoomOnDoubleClick={false}
    >
      <Background gap={20} />
      <Controls showInteractive={false} showFitView={false}>
        <ControlButton
          className="react-flow__controls-fitview"
          title="Fit View"
          aria-label="Fit View"
          onClick={showAll}
        >
          <ShowAllIcon />
        </ControlButton>
      </Controls>
      {model.tables.length > 0 && <MiniMap pannable zoomable nodeColor="#8fa3b5" />}
    </ReactFlow>
  );
}
