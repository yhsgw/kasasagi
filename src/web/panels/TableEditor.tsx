import { useState } from "react";
import { dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import { type Model, type Relation, relationKey, type Table } from "../../core/model.ts";
import { usersOf } from "../../core/views.ts";
import { message, type PlainKey } from "../../i18n/message.ts";
import { tableItem } from "../row-items.ts";
import { useText } from "../text.tsx";
import type { Editing } from "../useDocument.ts";
import { ColumnsEditor } from "./ColumnsEditor.tsx";
import { isComposing, Labeled, optional, TextField } from "./fields.tsx";
import { KeysEditor } from "./KeysEditor.tsx";
import { StorageEditor } from "./StorageEditor.tsx";

type Tab = "columns" | "keys" | "storage" | "relations" | "views";

/** 使う DB にないものは出さない。すでに書いてあるときは、消せるように出す */
function tabsOf(model: Model, table: Table): (readonly [Tab, PlainKey])[] {
  const { noIndexes, storage } = dialectOf(model);
  const keys = !noIndexes || table.uniques !== undefined || table.indexes !== undefined;
  return [
    ["columns", "term.columns"],
    ...(keys ? [["keys", "table.keys"] as const] : []),
    ...(storage ? [["storage", "term.storage"] as const] : []),
    ["relations", "term.relationships"],
    ...(model.views.length > 0 ? [["views", "table.views"] as const] : []),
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
  const t = useText();
  const [chosen, setTab] = useState<Tab>("columns");
  const tabs = tabsOf(model, table);
  const tab = tabs.some(([id]) => id === chosen) ? chosen : "columns";
  /** カラムの入力用の空の行へ、フォーカスを移すところか */
  const [toBlank, setToBlank] = useState(false);
  return (
    <section className="editor" aria-label={t("table.label")}>
      <div
        className="editor-head"
        role="none"
        onKeyDown={(e) => {
          if (e.key !== "Enter" || isComposing(e) || !(e.target instanceof HTMLInputElement)) return;
          setTab("columns");
          setToBlank(true);
        }}
      >
        <Labeled label={t("term.physicalName")}>
          <TextField
            label={t("table.physicalName")}
            value={table.name}
            onCommit={(v) => {
              const problem = attempt((m) => edit.renameTable(m, table.name, v));
              if (problem === undefined) props.onRenamed(v);
              return problem;
            }}
          />
        </Labeled>
        <Labeled label={t("term.logicalName")}>
          <TextField
            label={t("table.logicalName")}
            value={table.logicalName}
            onCommit={(v) => attempt((m) => edit.updateTable(m, table.name, { logicalName: optional(v) }))}
          />
        </Labeled>
        <Labeled label={t("term.comment")}>
          <TextField
            label={t("table.comment")}
            multiline
            value={table.comment}
            onCommit={(v) => attempt((m) => edit.updateTable(m, table.name, { comment: optional(v) }))}
          />
        </Labeled>
        <button
          type="button"
          className="danger"
          onClick={() =>
            props.remove(message("file.deleted", { what: table.name }), (m) =>
              edit.deleteTable(m, table.name),
            )
          }
        >
          {t("table.delete")}
        </button>
      </div>
      <div className="tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <button type="button" role="tab" key={id} aria-selected={tab === id} onClick={() => setTab(id)}>
            {t(label)}
          </button>
        ))}
      </div>
      <div className="editor-body" role="tabpanel">
        {tab === "columns" && (
          <ColumnsEditor
            // 開き直すと、カラムの見分けがすべて変わる。差し込む空の行は、置く所が分からないので閉じる
            key={tableItem(model, table.name)}
            {...props}
            toBlank={toBlank}
            onArrived={() => setToBlank(false)}
          />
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
  const t = useText();
  const users = usersOf(props.model, props.table.name);
  if (users.length === 0) return <p className="hint">{t("table.noViews")}</p>;
  return (
    <ul className="relation-list">
      {users.map(({ name, direct }) => (
        <li key={name}>
          <button type="button" aria-label={t("common.goTo", { name })} onClick={() => props.onGo(name)}>
            {name}
          </button>
          {!direct && t("table.indirect")}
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
  const t = useText();
  const { name } = props.table;
  const related = props.model.relations.filter((r) => r.parent.table === name || r.child.table === name);
  if (related.length === 0) {
    return <p className="hint">{t("table.noRelationships")}</p>;
  }
  const end = (e: Relation["parent"]) => {
    const columns = `(${e.columns.join(", ")})`;
    if (e.table === name) return e.table + columns;
    return (
      <>
        <button
          type="button"
          aria-label={t("common.goTo", { name: e.table })}
          onClick={() => props.onGo(e.table)}
        >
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
            {t("table.editRelationship")}
          </button>
        </li>
      ))}
    </ul>
  );
}
