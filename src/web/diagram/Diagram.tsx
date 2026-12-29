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
  useViewportStore,
} from "@xyflow/react";
import {
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Change } from "../../core/changes.ts";
import type { Mark } from "../../core/compare/listing.ts";
import {
  type Box,
  columnOffset,
  type Detail,
  displayName,
  type NameMode,
  roomBelow,
  shownColumns,
  tableSize,
} from "../../core/geometry.ts";
import {
  type Item,
  isView,
  itemsOf,
  type Model,
  own,
  type Position,
  parentCardinality,
  type Relation,
  relationKey,
} from "../../core/model.ts";
import { type ViewLink, viewLinks } from "../../core/views.ts";
import type { Selection } from "../selection.ts";
import { useText } from "../text.tsx";
import { RelationEdge, type RelationEdgeType } from "./RelationEdge.tsx";
import { DETAIL_ZOOM, FAR_ZOOM, overviewNameSize, TableNode, type TableNodeType } from "./TableNode.tsx";
import { ViewEdge, type ViewEdgeType } from "./ViewEdge.tsx";

const nodeTypes = { table: TableNode };
const edgeTypes = { relation: RelationEdge, view: ViewEdge };
type DiagramEdge = RelationEdgeType | ViewEdgeType;
const linkId = (l: ViewLink) => JSON.stringify(["view", l.source, l.view]);
const NO_KEYS: ReadonlySet<string> = new Set();
/** 開いた直後と取り込んだ直後の表示。文字が読めないほど縮小しないと入らない図は、左上から見せる */
const FIRST_VIEW = { minZoom: 0.4, maxZoom: 1, padding: "5%", startZoom: 0.6, margin: 40 } as const;
const ORIGIN: Position = { x: 0, y: 0 };
/** 探したテーブルを出すときの倍率の範囲 */
const READABLE = { min: 0.7, max: 1.2 };
/** 縮小したときに、札の分として枠を伸ばしてよい高さ */
const MARK_ROOM = 160;
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 2;

export interface DiagramHandle {
  /** 図にフォーカスを移す。テーブルを指定すると、そのテーブルに移す */
  focus(table?: string): void;
  /** テーブルが見える位置まで図を動かす */
  show(table: string): void;
  /** テーブルを読める大きさで中央に出し、フォーカスを移す */
  go(table: string, column?: string): void;
  /** 元に戻すなどで変わったところが、すべて見える位置まで図を動かす */
  showChange(change: Pick<Change, "tables" | "relations">): void;
  /** 次に図の内容が変わったとき、開いた直後と同じ見せ方にする */
  showImported(): void;
  /** 今見えている範囲の、左上寄りの位置 */
  spot(): Position;
  /** 指定したテーブルが収まるように表示する。省くと全体を表示する */
  fit(tables?: readonly string[]): void;
}

export interface DiagramProps {
  model: Model;
  mode: NameMode;
  detail: Detail;
  /** 強調するカラム */
  spot?: { table: string; column: string } | undefined;
  /** 比べて違いのあったテーブルとビューに付ける印 */
  marks?: ReadonlyMap<string, Mark> | undefined;
  selection: Selection;
  ref?: Ref<DiagramHandle>;
  /** テーブルと線の選択は続けて別々に届くので、最新の状態からの更新として渡す */
  onSelect(update: (selection: Selection) => Selection): void;
  onMove(positions: Record<string, Position>): void;
  onConnect(parent: string, child: string): void;
  /** クリックされた。1 つだけ選んだテーブルなら、その名前を渡す。ドラッグで動かしたときは呼ばない */
  onOpen(table: string | undefined): void;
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

/** 四隅の中の四角で、選んだものを表す線 */
function ShowSelectedIcon() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <path d="M1 3V1h2M9 1h2v2M11 9v2H9M3 11H1V9" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <rect x="4" y="4" width="4" height="4" />
    </svg>
  );
}

type CacheKey = [
  Item,
  Model["domains"],
  NameMode,
  Detail,
  ReadonlySet<string>,
  Position,
  boolean,
  boolean,
  readonly string[] | undefined,
  string | undefined,
  number | undefined,
];

const mapColor = (n: TableNodeType) => (isView(n.data.table) ? "#9d8bc4" : "#8fa3b5");

/** 縮小したときの名前の大きさを、図の要素に伝える */
function OverviewNames({ container }: { container: RefObject<HTMLDivElement | null> }) {
  const size = useViewportStore((s) => overviewNameSize(s.transform[2]));
  const small = useViewportStore((s) => s.transform[2] < DETAIL_ZOOM);
  const far = useViewportStore((s) => s.transform[2] < FAR_ZOOM);
  useLayoutEffect(() => {
    container.current?.toggleAttribute("data-far", far);
  }, [container, far]);
  useLayoutEffect(() => {
    const style = container.current?.style;
    style?.setProperty("--name-size", `${size}px`);
    // 強調の線と枠は、縮小しても画面の上でおよそ 2px に見えるようにする
    style?.setProperty("--strong", small ? `${size / 5}px` : "2.6px");
  }, [container, size, small]);
  return null;
}

/** 頼んだあとで、利用者がほかの欄に移っていたら、何もしないようにする。欄が消えただけなら、移ったとはみなさない */
function unlessLeft(move: () => void): () => void {
  const from = document.activeElement;
  return () => {
    const now = document.activeElement;
    if (now === from || now === document.body) move();
  };
}

export function Diagram(props: DiagramProps) {
  const {
    model,
    mode,
    detail,
    spot,
    marks: differing,
    selection,
    onSelect,
    onMove,
    onConnect,
    onOpen,
    ref,
  } = props;
  const [dragging, setDragging] = useState<Record<string, Position>>({});
  const t = useText();
  const flow = useRef<ReactFlowInstance<TableNodeType, DiagramEdge>>(null);
  const container = useRef<HTMLDivElement>(null);
  const foreignKeys = useForeignKeys(model);
  const links = useMemo(() => viewLinks(model), [model]);

  /** 指している線と、ポインターの位置 */
  const [hovered, setHovered] = useState<{ id: string; x: number; y: number }>();
  const pointed = useMemo(() => {
    const id = hovered?.id ?? selection.relation;
    return id === undefined ? undefined : model.relations.find((x) => relationKey(x) === id);
  }, [hovered?.id, selection.relation, model.relations]);

  /** 選んだものにつながる線と、その先のテーブル */
  const related = useMemo(() => {
    const chosen = new Set(selection.tables);
    const lines = new Set<string>();
    const tables = new Set<string>();
    const connect = (id: string, ends: readonly [string, string]) => {
      if (id !== selection.relation && !ends.some((name) => chosen.has(name))) return;
      lines.add(id);
      for (const name of ends) if (!chosen.has(name)) tables.add(name);
    };
    for (const x of model.relations) connect(relationKey(x), [x.parent.table, x.child.table]);
    for (const l of links) connect(linkId(l), [l.source, l.view]);
    return { lines, tables };
  }, [model.relations, links, selection]);
  const focused = selection.tables.length > 0 || selection.relation !== undefined;

  /** 札を付けるテーブルの、下に空いている高さ */
  const rooms = useMemo(() => {
    if (!differing || differing.size === 0) return undefined;
    const boxes = new Map(
      itemsOf(model).map((t) => {
        const columns = shownColumns(t, foreignKeys.get(t.name) ?? NO_KEYS, detail);
        const size = tableSize(model, t, mode, detail === "all" ? undefined : columns);
        return [t.name, { ...(own(model.layout, t.name) ?? ORIGIN), ...size }];
      }),
    );
    const targets = [...boxes.keys()].filter((name) => differing.has(name));
    const found = roomBelow(
      [...boxes.values()],
      targets.map((name) => boxes.get(name) as Box),
      MARK_ROOM,
    );
    return new Map(targets.map((name, i) => [name, found[i] as number]));
  }, [model, mode, detail, foreignKeys, differing]);

  // 変わっていないテーブルは同じオブジェクトを返し、描き直しを変更箇所だけに抑える
  const cache = useRef(new Map<string, { key: CacheKey; node: TableNodeType }>());
  const nodes = useMemo(() => {
    const marked = new Map<string, readonly string[]>();
    if (spot) marked.set(spot.table, [spot.column]);
    if (pointed) {
      const { parent, child } = pointed;
      marked.set(parent.table, parent.columns);
      marked.set(
        child.table,
        child.table === parent.table ? [...parent.columns, ...child.columns] : child.columns,
      );
    }
    const selected = new Set(selection.tables);
    const next = new Map<string, { key: CacheKey; node: TableNodeType }>();
    const list = itemsOf(model).map((table) => {
      const { name } = table;
      const fk = foreignKeys.get(name) ?? NO_KEYS;
      const position = own(dragging, name) ?? own(model.layout, name) ?? ORIGIN;
      const isRelated = related.tables.has(name);
      const marks = marked.get(name);
      const mark = differing?.get(name);
      const key: CacheKey = [
        table,
        model.domains,
        mode,
        detail,
        fk,
        position,
        selected.has(name),
        isRelated,
        marks,
        // 比べ直すたびに新しく作られるので、文字にして比べる
        mark && t.say(mark.text),
        rooms?.get(name),
      ];
      const old = cache.current.get(name);
      if (old && key.every((v, i) => v === old.key[i])) {
        next.set(name, old);
        return old.node;
      }
      const columns = shownColumns(table, fk, detail);
      const size = tableSize(model, table, mode, detail === "all" ? undefined : columns);
      const node: TableNodeType = {
        id: name,
        type: "table",
        position,
        ...size,
        selected: selected.has(name),
        className: [isRelated && "related", mark && "differs"].filter(Boolean).join(" "),
        data: {
          table,
          columns,
          domains: model.domains,
          foreignKeys: fk,
          mode,
          marked: marks,
          differing: mark,
          room: rooms?.get(name) ?? 0,
        },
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
  }, [
    model,
    mode,
    detail,
    foreignKeys,
    dragging,
    selection.tables,
    related,
    pointed,
    spot,
    differing,
    rooms,
    t,
  ]);

  const linkCache = useRef(new Map<string, ViewEdgeType>());
  const viewEdges = useMemo(() => {
    const next = new Map<string, ViewEdgeType>();
    for (const l of links) {
      const id = linkId(l);
      const edge: ViewEdgeType = linkCache.current.get(id) ?? {
        id,
        type: "view",
        source: l.source,
        target: l.view,
        sourceHandle: "source",
        targetHandle: "target",
        selectable: false,
        focusable: false,
      };
      next.set(id, edge);
    }
    linkCache.current = next;
    return [...next.values()];
  }, [links]);

  // 変わっていないリレーションは同じオブジェクトを返し、描き直しを変更箇所だけに抑える
  const edgeCache = useRef(new Map<Relation, RelationEdgeType>());
  const allEdges = useMemo(() => {
    const next = new Map<Relation, RelationEdgeType>();
    const list = model.relations.map((relation) => {
      const cardinality = parentCardinality(model, relation);
      const old = edgeCache.current.get(relation);
      const edge: RelationEdgeType =
        old?.data?.parentCardinality === cardinality
          ? old
          : {
              id: relationKey(relation),
              type: "relation",
              source: relation.parent.table,
              target: relation.child.table,
              sourceHandle: "source",
              targetHandle: "target",
              data: { relation, parentCardinality: cardinality },
            };
      next.set(relation, edge);
      return edge;
    });
    edgeCache.current = next;
    return list;
  }, [model]);
  // 強調が変わる線だけを作り直す
  const edges = useMemo(
    (): DiagramEdge[] =>
      [...viewEdges, ...allEdges].map((e) =>
        related.lines.has(e.id) ? { ...e, className: "related", selected: e.id === selection.relation } : e,
      ),
    [viewEdges, allEdges, related, selection.relation],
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
    (changes: Parameters<OnEdgesChange<DiagramEdge>>[0]) => {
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

  const [changed, setChanged] = useState<Pick<Change, "tables" | "relations">>();

  /** 図の中央に出す。編集欄が開いた直後は React Flow の持つ寸法が古いので、実際の広さから計算する */
  const centerAt = useCallback((x: number, y: number, zoom: number) => {
    const area = container.current;
    if (!area) return;
    const { offsetWidth: width, offsetHeight: height } = area;
    void flow.current?.setViewport({ x: width / 2 - x * zoom, y: height / 2 - y * zoom, zoom });
  }, []);

  /** テーブルが見えていなければ、見える位置まで図を動かす */
  const reveal = useCallback(
    (name: string) => {
      const node = flow.current?.getNode(name);
      const area = container.current?.getBoundingClientRect();
      if (!node || !area || !flow.current) return;
      const { x, y, zoom } = flow.current.getViewport();
      const [width, height] = [node.width ?? 0, node.height ?? 0];
      const left = node.position.x * zoom + x;
      const top = node.position.y * zoom + y;
      const outside = left < 0 || top < 0 || left + 40 > area.width || top + 40 > area.height;
      if (outside) {
        centerAt(node.position.x + width / 2, node.position.y + height / 2, Math.max(zoom, 0.6));
        return;
      }
      const over = Math.min(top + height * zoom + 12 - area.height, top - 12);
      if (over > 0) void flow.current.setViewport({ x, y: y - over, zoom });
    },
    [centerAt],
  );

  /** 指定したテーブルが見えていなければ、全部が入るように図を動かす。読めないほどには縮小しない */
  const revealAll = useCallback(
    (names: readonly string[]) => {
      const area = container.current;
      const targets = names.flatMap((n) => flow.current?.getNode(n) ?? []);
      if (!area || !flow.current || targets.length === 0) return;
      const bounds = flow.current.getNodesBounds(targets);
      const { x, y, zoom } = flow.current.getViewport();
      const inside =
        bounds.x * zoom + x >= 0 &&
        bounds.y * zoom + y >= 0 &&
        (bounds.x + bounds.width) * zoom + x <= area.offsetWidth &&
        (bounds.y + bounds.height) * zoom + y <= area.offsetHeight;
      if (inside) return;
      const { minZoom, padding } = FIRST_VIEW;
      const view = getViewportForBounds(bounds, area.offsetWidth, area.offsetHeight, 0, zoom, padding);
      if (view.zoom >= Math.min(zoom, minZoom)) void flow.current.setViewport(view);
      else reveal((targets[0] as TableNodeType).id);
    },
    [reveal],
  );

  /** 図を動かせるようになる前に頼まれた動かし方。最後の 1 つだけを覚え、ほかの動かし方をしたら忘れる */
  const waiting = useRef<() => void>(undefined);
  /** 図を動かす。まだ動かせなければ、動かせるようになったときに動かす */
  const whenReady = useCallback((move: () => void) => {
    if (flow.current) move();
    else waiting.current = move;
  }, []);

  // 図を動かす依頼は、モデルや編集欄の変更と一緒に画面へ反映し、その直後の effect で済ませる。
  // この時点で、図は新しいテーブルを、DOM は編集欄が開いたあとの広さを持っている。次の描画まで
  // 待つと、その前に名前が変わったり別の操作が来たりしたときに、対象を見失う
  // biome-ignore lint/correctness/useExhaustiveDependencies: 頼まれたときに 1 回だけ動かすため
  useEffect(() => {
    if (!changed) return;
    const linked = model.relations.filter((r) => changed.relations.includes(relationKey(r)));
    const names = [...changed.tables, ...linked.flatMap((r) => [r.parent.table, r.child.table])];
    // 使っていた欄が、戻したことで消えたとき
    if (document.activeElement === document.body) container.current?.focus({ preventScroll: true });
    whenReady(unlessLeft(() => revealAll(names)));
  }, [changed]);

  const [shown, setShown] = useState<{ name: string }>();
  useEffect(() => {
    if (shown) whenReady(() => reveal(shown.name));
  }, [shown, reveal, whenReady]);

  const [goal, setGoal] = useState<{ name: string; column?: string | undefined }>();
  useEffect(() => {
    const area = container.current;
    if (!goal || !area) return;
    let frame = 0;
    const focus = (left: number) => {
      if (document.activeElement !== area) return;
      const drawn = area.querySelector<HTMLElement>(`[data-id="${CSS.escape(goal.name)}"]`);
      if (drawn) drawn.focus({ preventScroll: true });
      else if (left > 0) frame = requestAnimationFrame(() => focus(left - 1));
    };
    const move = () => {
      const node = flow.current?.getNode(goal.name);
      if (!node || !flow.current) return;
      const zoom = Math.min(Math.max(flow.current.getZoom(), READABLE.min), READABLE.max);
      const [width, height] = [node.width ?? 0, node.height ?? 0];
      // 図より背の高いテーブルは上端から、カラムを探したときはその行を中央に出す
      const row = goal.column === undefined ? undefined : columnOffset(node.data.columns, goal.column);
      const top = Math.min(height / 2, area.offsetHeight / 2 / zoom - 12);
      centerAt(node.position.x + width / 2, node.position.y + (row ?? top), zoom);

      // 続けて打つキーが前の欄に入らないよう、まず図に移る。画面の外にあったテーブルは、図が動いた
      // あとで描かれるので、少しの間だけ待つ。その間にほかへ移っていたら、フォーカスを奪わない
      area.focus({ preventScroll: true });
      focus(30);
    };
    // まだ動かせないときも、続けて打つキーが前の欄に入らないよう、図には先に移っておく
    if (!flow.current) area.focus({ preventScroll: true });
    whenReady(unlessLeft(move));
    return () => cancelAnimationFrame(frame);
  }, [goal, centerAt, whenReady]);

  // 標準の全体表示(fitView)は、全テーブルの実測が済むまで保留される。テーブルは選択や移動で
  // 未測定に戻り、画面の外では測られないので、計算で決めた寸法を使って自分で合わせる
  const fit = (names?: readonly string[]) => {
    waiting.current = undefined;
    const all = flow.current?.getNodes() ?? [];
    const targets = names ? all.filter((n) => names.includes(n.id)) : all;
    const area = container.current;
    if (!area || !flow.current || targets.length === 0) return;
    const bounds = flow.current.getNodesBounds(targets);
    const [min, max] = [MIN_ZOOM, names ? 1 : MAX_ZOOM];
    const { offsetWidth: width, offsetHeight: height } = area;
    void flow.current.setViewport(getViewportForBounds(bounds, width, height, min, max, FIRST_VIEW.padding));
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

  const [replaced, setReplaced] = useState<object>();
  useEffect(() => {
    if (replaced) showFirst();
  }, [replaced, showFirst]);

  useImperativeHandle(ref, () => ({
    focus(table) {
      const area = container.current;
      const node = table === undefined ? null : area?.querySelector(`[data-id="${CSS.escape(table)}"]`);
      ((node ?? area) as HTMLElement | null)?.focus({ preventScroll: true });
    },
    show: (name) => setShown({ name }),
    go(name, column) {
      waiting.current = undefined;
      setGoal({ name, column });
    },
    fit,
    showChange(change) {
      waiting.current = undefined;
      setChanged(change);
    },
    showImported() {
      waiting.current = undefined;
      setReplaced({});
    },
    spot() {
      const area = container.current?.getBoundingClientRect();
      if (!area || !flow.current) return ORIGIN;
      return flow.current.screenToFlowPosition({
        x: area.x + area.width * 0.3,
        y: area.y + area.height * 0.25,
      });
    },
  }));

  const tip = hovered && pointed;
  const end = (side: Relation["parent"]) => {
    const names = mode === "both" ? "logical" : mode;
    const table = model.tables.find((t) => t.name === side.table);
    if (!table) return side.table;
    const columns = table.columns.filter((c) => side.columns.includes(c.name));
    return `${displayName(table, names)}.${columns.map((c) => displayName(c, names)).join(t("diagram.comma"))}`;
  };

  return (
    <ReactFlow<TableNodeType, DiagramEdge>
      ref={container}
      className={focused ? "focused" : ""}
      onEdgeMouseEnter={(e, edge) => setHovered({ id: edge.id, x: e.clientX, y: e.clientY })}
      onEdgeMouseLeave={() => setHovered(undefined)}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onInit={(instance) => {
        flow.current = instance;
        const move = waiting.current;
        waiting.current = undefined;
        showFirst();
        // 見せるテーブルがなくなっていれば、何もしない
        move?.();
        // 開いてすぐ、図のキー操作を使えるようにする
        if (document.activeElement === document.body) container.current?.focus({ preventScroll: true });
      }}
      onMoveStart={() => {
        waiting.current = undefined;
      }}
      tabIndex={-1}
      onPaneClick={() => container.current?.focus({ preventScroll: true })}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onConnect={(c) => onConnect(c.source, c.target)}
      onlyRenderVisibleElements
      onNodeClick={(e, node) => onOpen(e.ctrlKey || e.metaKey || e.shiftKey ? undefined : node.id)}
      onEdgeClick={() => onOpen(undefined)}
      // つかんだテーブルを動かしている間は、図を動かさない
      autoPanOnNodeDrag={false}
      minZoom={MIN_ZOOM}
      maxZoom={MAX_ZOOM}
      deleteKeyCode={null}
      connectionRadius={0}
      zoomOnDoubleClick={false}
    >
      <OverviewNames container={container} />
      <Background gap={20} />
      {tip && (
        <div className="relation-tip" style={{ left: hovered.x, top: hovered.y }}>
          {end(tip.parent)} → {end(tip.child)}
        </div>
      )}
      <Controls showInteractive={false} showFitView={false}>
        <ControlButton
          className="react-flow__controls-fitview"
          title={t("diagram.showAllHint")}
          aria-label={t("diagram.showAll")}
          onClick={() => fit()}
        >
          <ShowAllIcon />
        </ControlButton>
        <ControlButton
          title={t("diagram.showSelectedHint")}
          aria-label={t("diagram.showSelected")}
          disabled={selection.tables.length === 0}
          onClick={() => fit(selection.tables)}
        >
          <ShowSelectedIcon />
        </ControlButton>
      </Controls>
      {nodes.length > 0 && <MiniMap pannable zoomable nodeColor={mapColor} />}
    </ReactFlow>
  );
}
