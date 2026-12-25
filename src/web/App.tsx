import { useCallback, useEffect, useRef, useState } from "react";
import type { Change } from "../core/changes.ts";
import { addTable, deleteRelation, deleteTable, moveTables } from "../core/edit.ts";
import type { NameMode } from "../core/geometry.ts";
import { fillLayout } from "../core/layout.ts";
import { own, type Position, relationKey } from "../core/model.ts";
import type { ApiError } from "./api.ts";
import { Diagram, type DiagramHandle } from "./diagram/Diagram.tsx";
import { guardNativeUndo, isUnfinished } from "./nativeUndo.ts";
import { DdlDialog } from "./panels/DdlDialog.tsx";
import { Dialog } from "./panels/fields.tsx";
import { ImportDialog } from "./panels/ImportDialog.tsx";
import { RelationDialog } from "./panels/RelationDialog.tsx";
import { RelationEditor } from "./panels/RelationEditor.tsx";
import { SettingsDialog } from "./panels/SettingsDialog.tsx";
import { Sidebar } from "./panels/Sidebar.tsx";
import { TableEditor } from "./panels/TableEditor.tsx";
import { NOTHING, type Selection } from "./selection.ts";
import { isTyping, useDocument } from "./useDocument.ts";

type Popup =
  | { type: "settings" }
  | { type: "ddl" }
  | { type: "import" }
  | { type: "relation"; parent: string; child: string };

export function App() {
  const document = useDocument();
  const { doc, apply, attempt, remove, save, dirty, saving, notice } = document;
  const [mode, setMode] = useState<NameMode>("logical");
  const [selection, setSelection] = useState<Selection>(NOTHING);
  const [popup, setPopup] = useState<Popup>();
  const diagram = useRef<DiagramHandle>(null);
  const editors = useEditorKeys();

  const model = doc?.history.present;
  const table =
    selection.tables.length === 1 ? model?.tables.find((t) => t.name === selection.tables[0]) : undefined;
  const relation = model?.relations.find((r) => relationKey(r) === selection.relation);

  const removeSelected = useCallback(() => {
    const { tables, relation } = selection;
    if (relation !== undefined) apply((m) => deleteRelation(m, relation));
    else if (tables.length > 0) {
      const what = tables.length === 1 ? (tables[0] as string) : `${tables.length} テーブル`;
      remove(what, (m) => tables.filter((n) => m.tables.some((t) => t.name === n)).reduce(deleteTable, m));
    }
    setSelection(NOTHING);
  }, [apply, remove, selection]);

  /** 元に戻したところ、やり直したところを選んで見せる */
  const { undo, redo } = document;
  const travel = useCallback((change: Change | undefined) => {
    if (!change) return;
    const { tables, relations } = change;
    const relation = relations.length === 1 ? relations[0] : undefined;
    if (tables.length > 0 || relation !== undefined) setSelection({ tables, relation });
    diagram.current?.showChange(change);
  }, []);

  useEffect(() => {
    window.addEventListener("beforeinput", guardNativeUndo, true);
    return () => window.removeEventListener("beforeinput", guardNativeUndo, true);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = isTyping(e.target);
      const command = (e.ctrlKey || e.metaKey) && !e.altKey;
      const key = e.key.toLowerCase();
      if (command && key === "s") {
        e.preventDefault();
        void save();
      } else if (command && (key === "z" || key === "y") && !e.isComposing) {
        // 打ちかけの文字は、ブラウザの「元に戻す」に任せる
        if (isUnfinished(e.target)) return;
        e.preventDefault();
        if (popup && popup.type !== "settings") return;
        travel(key === "y" || e.shiftKey ? redo() : undo());
      } else if (key === "delete" && !typing && !popup) {
        removeSelected();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save, undo, redo, travel, removeSelected, popup]);

  const onMove = useCallback(
    (positions: Record<string, Position>) =>
      apply((m) => {
        const changed = Object.entries(positions).some(([name, p]) => {
          const old = own(m.layout, name);
          return old?.x !== Math.round(p.x) || old.y !== Math.round(p.y);
        });
        return changed ? moveTables(m, positions) : m;
      }),
    [apply],
  );

  const onAddTable = () => {
    let name = "";
    apply((m) => {
      const result = addTable(m, diagram.current?.freeSpot() ?? { x: 0, y: 0 });
      name = result.name;
      return result.model;
    });
    setSelection({ tables: [name], relation: undefined });
  };

  const onConnect = useCallback((parent: string, child: string) => {
    setPopup({ type: "relation", parent, child });
  }, []);

  if (document.openError) {
    return <OpenFailure error={document.openError} onRetry={() => void document.open()} />;
  }
  if (!doc || !model) return <main className="message">読み込んでいます…</main>;

  const editing = { apply, attempt, remove };
  const first = selection.tables[0] ?? model.tables[0]?.name;
  return (
    <div className="app">
      <header className="toolbar">
        <strong className="file-name">{doc.fileName}</strong>
        <span className="status" data-testid="status">
          {saving ? "保存中…" : dirty ? "未保存の変更あり" : "保存済み"}
        </span>
        <button type="button" className="primary" disabled={!dirty || saving} onClick={() => void save()}>
          保存
        </button>
        <button type="button" disabled={doc.history.past.length === 0} onClick={() => travel(undo())}>
          元に戻す
        </button>
        <button type="button" disabled={doc.history.future.length === 0} onClick={() => travel(redo())}>
          やり直す
        </button>
        <span className="divider" />
        <button
          type="button"
          disabled={first === undefined}
          onClick={() => first && onConnect(first, selection.tables[1] ?? first)}
        >
          リレーションを追加
        </button>
        <button type="button" onClick={() => setPopup({ type: "settings" })}>
          モデルの設定
        </button>
        <button type="button" onClick={() => setPopup({ type: "import" })}>
          DB から取り込む
        </button>
        <button type="button" onClick={() => setPopup({ type: "ddl" })}>
          DDL を作る
        </button>
        <label>
          名前の表示
          <select value={mode} onChange={(e) => setMode(e.target.value as NameMode)}>
            <option value="logical">論理名</option>
            <option value="physical">物理名</option>
            <option value="both">両方</option>
          </select>
        </label>
      </header>

      <Sidebar
        tables={model.tables}
        selected={selection.tables}
        onPick={(name) => {
          setSelection({ tables: [name], relation: undefined });
          diagram.current?.show(name);
        }}
        onAdd={onAddTable}
      />
      <main className="canvas">
        <Diagram
          ref={diagram}
          model={model}
          mode={mode}
          selection={selection}
          onSelect={setSelection}
          onMove={onMove}
          onConnect={onConnect}
        />
        {model.tables.length === 0 && <p className="empty">左上の「テーブルを追加」から始めてください。</p>}
      </main>
      {table && (
        <TableEditor
          key={editors.of(table.name)}
          model={model}
          table={table}
          {...editing}
          onRenamed={(name) => {
            editors.renamed(table.name, name);
            setSelection({ tables: [name], relation: undefined });
          }}
          onPickRelation={(key) => setSelection({ tables: [], relation: key })}
        />
      )}
      {relation && (
        <RelationEditor
          key={editors.of(relationKey(relation))}
          model={model}
          relation={relation}
          {...editing}
          onChanged={(key) => {
            editors.renamed(relationKey(relation), key);
            setSelection({ tables: [], relation: key });
          }}
        />
      )}

      {popup?.type === "settings" && (
        <SettingsDialog model={model} {...editing} onClose={() => setPopup(undefined)} />
      )}
      {popup?.type === "import" && (
        <ImportDialog
          model={model}
          onImported={(imported) => {
            setSelection(NOTHING);
            diagram.current?.showImported();
            apply(() => fillLayout(imported));
          }}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "ddl" && (
        <DdlDialog
          model={model}
          fileName={doc.fileName}
          onPick={(issue) => {
            setPopup(undefined);
            setSelection({
              tables: issue.table === undefined ? [] : [issue.table],
              relation: issue.relation,
            });
          }}
          onClose={() => setPopup(undefined)}
        />
      )}
      {popup?.type === "relation" && (
        <RelationDialog
          model={model}
          initial={popup}
          apply={apply}
          onCreated={(key) => {
            setPopup(undefined);
            setSelection({ tables: [], relation: key });
          }}
          onClose={() => setPopup(undefined)}
        />
      )}
      {document.conflict && (
        <Dialog title="ファイルが他で変更されています" onClose={document.keepEditing}>
          <p>開いたあとに、{doc.fileName} が別のところで変更されました。まだ上書きしていません。</p>
          <div className="actions">
            <button type="button" onClick={() => void document.open()}>
              こちらの編集を捨てて、読み込み直す
            </button>
            <button type="button" className="danger" onClick={() => void save(true)}>
              こちらの内容で上書きする
            </button>
          </div>
        </Dialog>
      )}
      {notice && (
        // モーダルの上にも出せるよう、popover として最前面に置く
        <div
          key={notice.text}
          ref={(e) => e?.showPopover()}
          popover="manual"
          className={`notice${notice.error ? " error" : ""}`}
          role={notice.error ? "alert" : "status"}
        >
          {notice.text}
          {notice.undoable && (
            <button type="button" onClick={() => travel(undo())}>
              元に戻す
            </button>
          )}
          {notice.error && (
            <button type="button" onClick={() => document.setNotice(undefined)}>
              閉じる
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 編集欄の React の key。改名しても同じ値を保ち、入力のフォーカスを失わない。
 * 別のものを選んだときは違う値になり、打ちかけの文字を持ち越さない。
 */
function useEditorKeys() {
  const [keys] = useState(() => new Map<string, string>());
  const count = useRef(0);
  const of = (name: string) => keys.get(name) ?? name;
  return {
    of,
    renamed(from: string, to: string) {
      const key = of(from);
      keys.set(from, `${from} ${++count.current}`);
      keys.set(to, key);
    },
  };
}

function OpenFailure({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <main className="message" role="alert">
      <h1>ファイルを開けませんでした</h1>
      <p>{error.message}</p>
      {error.issues.length > 0 && (
        <ul>
          {error.issues.slice(0, 50).map((i) => (
            <li key={`${i.path}:${i.message}`}>
              <code>{i.path}</code>: {i.message}
            </li>
          ))}
          {error.issues.length > 50 && <li>ほか {error.issues.length - 50} 件</li>}
        </ul>
      )}
      <button type="button" onClick={onRetry}>
        もう一度開く
      </button>
    </main>
  );
}
