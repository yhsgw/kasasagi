// 編集欄の枠。高さを変えるための境目とボタン、閉じるボタンを持つ。
import { type ReactNode, useEffect, useRef, useState } from "react";
import { isUnfinished } from "../nativeUndo.ts";
import { useText } from "../text.tsx";

const STEP = 60;

export function EditorDock(props: {
  /** 高さ(px)。なければ画面の 4 割 */
  height: number | undefined;
  onHeight(height: number): void;
  onClose(): void;
  children: ReactNode;
}) {
  const { onHeight } = props;
  const t = useText();
  const dock = useRef<HTMLDivElement>(null);
  const [grabbed, setGrabbed] = useState<number>();

  const grow = useRef((_by: number) => {});
  grow.current = (by) => dock.current && onHeight(dock.current.offsetHeight + by);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const step = e.key === "ArrowUp" ? STEP : e.key === "ArrowDown" ? -STEP : 0;
      if (step === 0 || !e.altKey || !e.shiftKey || e.isComposing || document.querySelector("dialog[open]")) {
        return;
      }
      // 打ちかけの欄と複数行の欄では、文字の選択に使うキーなので、ブラウザに任せる
      if (e.target instanceof HTMLTextAreaElement || isUnfinished(e.target)) return;
      e.preventDefault();
      grow.current(step);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="editor-dock" ref={dock} style={{ height: props.height ?? "40vh" }}>
      {/* biome-ignore lint/a11y/useSemanticElements: 動かせる境目は hr では表せない */}
      <div
        className={`resizer${grabbed === undefined ? "" : " dragging"}`}
        role="separator"
        aria-label={t("dock.height")}
        aria-orientation="horizontal"
        aria-valuenow={props.height ?? 0}
        tabIndex={0}
        title={t("dock.drag")}
        onKeyDown={(e) => {
          if (e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
          e.preventDefault();
          grow.current(e.key === "ArrowUp" ? STEP : -STEP);
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setGrabbed((dock.current?.offsetHeight ?? 0) + e.clientY);
        }}
        onPointerMove={(e) => grabbed !== undefined && onHeight(Math.round(grabbed - e.clientY))}
        onPointerUp={() => setGrabbed(undefined)}
        onPointerCancel={() => setGrabbed(undefined)}
      />
      <div className="dock-buttons">
        <button
          type="button"
          aria-label={t("dock.taller")}
          title={t("dock.tallerHint")}
          onClick={() => grow.current(STEP)}
        >
          ▲
        </button>
        <button
          type="button"
          aria-label={t("dock.shorter")}
          title={t("dock.shorterHint")}
          onClick={() => grow.current(-STEP)}
        >
          ▼
        </button>
        <button
          type="button"
          aria-label={t("dock.close")}
          title={t("dock.closeHint")}
          onClick={props.onClose}
        >
          {t("common.close")}
        </button>
      </div>
      {props.children}
    </div>
  );
}
