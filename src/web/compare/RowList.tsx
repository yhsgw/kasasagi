// 1 行の高さを決めておき、見えるところだけを描く一覧。何万行あっても、描く数は変わらない。
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

const HEIGHT = 26;
/** 見えるところの前後に、余分に描く行の数 */
const EXTRA = 8;

export interface ListRow {
  key: string;
  /** 見出しは選べない */
  heading: boolean;
}

export function RowList<T extends ListRow>(props: {
  rows: readonly T[];
  /** 選んでいる行の位置。なければ -1 */
  at: number;
  onMove(at: number): void;
  /** Enter を押したか、ダブルクリックした */
  onOpen(at: number): void;
  /** Space を押したか、印を押した。省くと、選ぶ印は付かない */
  onToggle?: ((at: number) => void) | undefined;
  /** マウスで押した。onMove と onToggle より先に呼ぶ */
  onPress(): void;
  /** 使い方の説明の id */
  describedBy?: string | undefined;
  label: string;
  id: string;
  box: RefObject<HTMLDivElement | null>;
  /** checked は、選ぶ印の付く行だけにある */
  children(row: T): { content: ReactNode; label: string; className?: string; checked?: boolean };
}) {
  const { rows, at, id, box } = props;
  const [view, setView] = useState({ top: 0, height: 600 });
  const total = rows.length;
  /** 見出しを除いた、何番目か */
  const order = useMemo(() => {
    let count = 0;
    return rows.map((r) => (r.heading ? count : ++count));
  }, [rows]);

  useLayoutEffect(() => {
    const area = box.current;
    if (!area) return;
    const measure = () => setView({ top: area.scrollTop, height: area.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    measure();
    return () => observer.disconnect();
  }, [box]);

  // 選んだ行を、見えるところへ送る。先頭の行では、その見出しも見せる
  useLayoutEffect(() => {
    const area = box.current;
    if (!area || at < 0) return;
    const top = (rows[at - 1]?.heading ? at - 1 : at) * HEIGHT;
    const bottom = (at + 1) * HEIGHT;
    if (top < area.scrollTop) area.scrollTop = top;
    else if (bottom > area.scrollTop + area.clientHeight) area.scrollTop = bottom - area.clientHeight;
  }, [at, rows, box]);

  /** 見出しを飛ばして、近くの選べる行を探す */
  const near = (from: number, step: 1 | -1): number | undefined => {
    for (let i = from; i >= 0 && i < total; i += step) if (!rows[i]?.heading) return i;
    return undefined;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const page = Math.max(1, Math.floor(view.height / HEIGHT) - 1);
    const next = {
      ArrowDown: () => near(at + 1, 1),
      ArrowUp: () => near(at - 1, -1),
      PageDown: () => near(Math.min(at + page, total - 1), 1) ?? near(total - 1, -1),
      PageUp: () => near(Math.max(at - page, 0), -1) ?? near(0, 1),
      Home: () => near(0, 1),
      End: () => near(total - 1, -1),
    }[e.key];
    if (next) {
      const found = next();
      if (found !== undefined) props.onMove(found);
    } else if (e.key === "Enter" && at >= 0) props.onOpen(at);
    else if (e.key === " " && at >= 0 && props.onToggle) props.onToggle(at);
    else return;
    e.preventDefault();
    // 一覧の入った欄がスクロールしていて、行が欄の外に出ているときは、描き直したあとに、欄も送る
    requestAnimationFrame(() =>
      box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }),
    );
  };

  const first = Math.max(0, Math.floor(view.top / HEIGHT) - EXTRA);
  const last = Math.min(total, Math.ceil((view.top + view.height) / HEIGHT) + EXTRA);
  const drawn = Array.from({ length: Math.max(0, last - first) }, (_, i) => first + i);
  // 読み上げソフトが選んでいる行を見失わないよう、見えていなくても描く
  if (at >= 0 && at < total && (at < first || at >= last)) drawn.push(at);
  return (
    <div
      ref={box}
      className="row-list"
      role="listbox"
      aria-label={props.label}
      aria-describedby={props.describedBy}
      aria-activedescendant={at >= 0 ? `${id}-${at}` : undefined}
      tabIndex={0}
      onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
      onKeyDown={onKeyDown}
      onClickCapture={props.onPress}
    >
      <div style={{ height: total * HEIGHT }} role="presentation">
        {drawn.map((i) => {
          const row = rows[i] as T;
          const { content, label, className = "", checked } = props.children(row);
          // 見えるところへ送るとき、先頭の行では、その見出しも見せる
          const scrollMarginTop = rows[i - 1]?.heading ? HEIGHT : 0;
          const style = { top: i * HEIGHT, height: HEIGHT, scrollMarginTop };
          return row.heading ? (
            <div key={row.key} className={`head ${className}`} style={style} role="presentation">
              {content}
            </div>
          ) : (
            // biome-ignore lint/a11y/useKeyWithClickEvents: キーの操作は、一覧で受ける
            <div
              key={row.key}
              id={`${id}-${i}`}
              className={className}
              style={style}
              role="option"
              tabIndex={-1}
              aria-label={label}
              aria-selected={i === at}
              aria-checked={checked}
              aria-setsize={order.at(-1)}
              aria-posinset={order[i]}
              title={label}
              onClick={() => props.onMove(i)}
              onDoubleClick={() => props.onOpen(i)}
            >
              {props.onToggle && (
                <span
                  className={`check${checked === undefined ? " none" : checked ? " on" : ""}`}
                  aria-hidden
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onToggle?.(i);
                  }}
                  // 印を続けて押しても、図へは移らない
                  onDoubleClick={(e) => e.stopPropagation()}
                />
              )}
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
}
