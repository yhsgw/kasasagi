import { useState } from "react";
import { dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import { type Model, type Relation, relationKey, type Table } from "../../core/model.ts";
import { usersOf } from "../../core/views.ts";
import type { Editing } from "../useDocument.ts";
import { ColumnsEditor } from "./ColumnsEditor.tsx";
import { isComposing, Labeled, optional, TextField } from "./fields.tsx";
import { KeysEditor } from "./KeysEditor.tsx";
import { StorageEditor } from "./StorageEditor.tsx";

type Tab = "columns" | "keys" | "storage" | "relations" | "views";

/** 使う DB にないものは出さない。すでに書いてあるときは、消せるように出す */
function tabsOf(model: Model, table: Table): [Tab, string][] {
  const { noIndexes, storage } = dialectOf(model);
  const keys = !noIndexes || table.uniques !== undefined || table.indexes !== undefined;
  return [
    ["columns", "カラム"],
    ...(keys ? [["keys", "ユニーク制約・インデックス"] as [Tab, string]] : []),
    ...(storage ? [["storage", "パーティション・クラスタリング"] as [Tab, string]] : []),
    ["relations", "リレーション"],
    ...(model.views.length > 0 ? [["views", "使っているビュー"] as [Tab, string]] : []),
  ];
}

export function TableEditor(
  props: Editing & {
    model: Model;
    table: Table;
    onRenamed(name: string): void;
    onPickRelation(key: string): void;
    /** ほかのテーブルへ移る */
    onGo(table: string): void;
    /** 編集欄を離れて、図へ戻る */
    onLeave(): void;
  },
) {
  const { model, table, attempt } = props;
  const [chosen, setTab] = useState<Tab>("columns");
  const tabs = tabsOf(model, table);
  const tab = tabs.some(([id]) => id === chosen) ? chosen : "columns";
  /** カラムの入力用の空の行へ、フォーカスを移すところか */
  const [toBlank, setToBlank] = useState(false);
  return (
    <section className="editor" aria-label="テーブルの編集">
      <div
        className="editor-head"
        role="none"
        onKeyDown={(e) => {
          if (e.key !== "Enter" || isComposing(e) || !(e.target instanceof HTMLInputElement)) return;
          setTab("columns");
          setToBlank(true);
        }}
      >
        <Labeled label="物理名">
          <TextField
            label="テーブルの物理名"
            value={table.name}
            onCommit={(v) => {
              const problem = attempt((m) => edit.renameTable(m, table.name, v));
              if (problem === undefined) props.onRenamed(v);
              return problem;
            }}
          />
        </Labeled>
        <Labeled label="論理名">
          <TextField
            label="テーブルの論理名"
            value={table.logicalName}
            onCommit={(v) => attempt((m) => edit.updateTable(m, table.name, { logicalName: optional(v) }))}
          />
        </Labeled>
        <Labeled label="コメント">
          <TextField
            label="テーブルのコメント"
            multiline
            value={table.comment}
            onCommit={(v) => attempt((m) => edit.updateTable(m, table.name, { comment: optional(v) }))}
          />
        </Labeled>
        <button
          type="button"
          className="danger"
          onClick={() => props.remove(table.name, (m) => edit.deleteTable(m, table.name))}
        >
          テーブルを削除
        </button>
      </div>
      <div className="tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <button type="button" role="tab" key={id} aria-selected={tab === id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="editor-body" role="tabpanel">
        {tab === "columns" && (
          <ColumnsEditor {...props} toBlank={toBlank} onArrived={() => setToBlank(false)} />
        )}
        {tab === "keys" && <KeysEditor {...props} />}
        {tab === "storage" && <StorageEditor {...props} />}
        {tab === "views" && <ViewUsers model={model} table={table} onGo={props.onGo} />}
        {tab === "relations" && (
          <RelationList model={model} table={table} onPick={props.onPickRelation} onGo={props.onGo} />
        )}
      </div>
    </section>
  );
}

/** このテーブルを変えると影響を受けるビュー */
function ViewUsers(props: { model: Model; table: Table; onGo(name: string): void }) {
  const users = usersOf(props.model, props.table.name);
  if (users.length === 0) return <p className="hint">このテーブルを使っているビューはありません。</p>;
  return (
    <ul className="relation-list">
      {users.map(({ name, direct }) => (
        <li key={name}>
          <button type="button" aria-label={`${name} へ移る`} onClick={() => props.onGo(name)}>
            {name}
          </button>
          {!direct && "(ほかのビューを通して使っています)"}
        </li>
      ))}
    </ul>
  );
}

function RelationList(props: {
  model: Model;
  table: Table;
  onPick(key: string): void;
  onGo(table: string): void;
}) {
  const { name } = props.table;
  const related = props.model.relations.filter((r) => r.parent.table === name || r.child.table === name);
  if (related.length === 0) {
    return (
      <p className="hint">
        リレーションはありません。親のテーブルの右上にある丸を、子のテーブルへドラッグすると作れます。
      </p>
    );
  }
  const end = (e: Relation["parent"]) => {
    const columns = `(${e.columns.join(", ")})`;
    if (e.table === name) return e.table + columns;
    return (
      <>
        <button type="button" aria-label={`${e.table} へ移る`} onClick={() => props.onGo(e.table)}>
          {e.table}
        </button>
        {columns}
      </>
    );
  };
  return (
    <ul className="relation-list">
      {related.map((r) => (
        <li key={relationKey(r)}>
          <span>
            {end(r.parent)} → {end(r.child)}
          </span>
          <button type="button" onClick={() => props.onPick(relationKey(r))}>
            この行を編集
          </button>
        </li>
      ))}
    </ul>
  );
}
