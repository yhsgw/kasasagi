import { useState } from "react";
import { typeError } from "../../core/check.ts";
import * as edit from "../../core/edit.ts";
import { type Model, type Relation, relationKey, resolveType, type Table } from "../../core/model.ts";
import type { Editing } from "../useDocument.ts";
import { Labeled, optional, TextField } from "./fields.tsx";
import { KeysEditor } from "./KeysEditor.tsx";

/** 入力の候補。これ以外の型も、直接書ける */
const TYPES = [
  "bigint",
  "integer",
  "smallint",
  "numeric(12,2)",
  "real",
  "double precision",
  "text",
  "varchar(255)",
  "char(1)",
  "boolean",
  "date",
  "time",
  "timestamp",
  "timestamptz",
  "interval",
  "uuid",
  "json",
  "jsonb",
  "bytea",
  "inet",
  "text[]",
];

type Tab = "columns" | "keys" | "relations";
const TABS: [Tab, string][] = [
  ["columns", "カラム"],
  ["keys", "ユニーク制約・インデックス"],
  ["relations", "リレーション"],
];

export function TableEditor(
  props: Editing & {
    model: Model;
    table: Table;
    onRenamed(name: string): void;
    onPickRelation(key: string): void;
  },
) {
  const { model, table, attempt } = props;
  const [tab, setTab] = useState<Tab>("columns");
  return (
    <section className="editor" aria-label="テーブルの編集">
      <div className="editor-head">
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
        {TABS.map(([id, label]) => (
          <button type="button" role="tab" key={id} aria-selected={tab === id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="editor-body" role="tabpanel">
        {tab === "columns" && <ColumnsEditor {...props} />}
        {tab === "keys" && <KeysEditor {...props} />}
        {tab === "relations" && <RelationList model={model} table={table} onPick={props.onPickRelation} />}
      </div>
    </section>
  );
}

function ColumnsEditor(props: Editing & { model: Model; table: Table }) {
  const { model, table, apply, attempt, remove } = props;
  // 追加した行の物理名に、すぐ入力できるようにする
  const [added, setAdded] = useState<string>();
  const key = table.primaryKey?.columns ?? [];
  return (
    <>
      <datalist id="types">
        {TYPES.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <table className="grid">
        <thead>
          <tr>
            <th>主キー</th>
            <th>物理名</th>
            <th>論理名</th>
            <th>型ドメイン</th>
            <th>型</th>
            <th>必須</th>
            <th>デフォルト</th>
            <th>自動採番</th>
            <th>コメント</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {table.columns.map((c, i) => {
            const change = (patch: edit.ColumnPatch) => (m: Model) =>
              edit.updateColumn(m, table.name, c.name, patch);
            const update = (patch: edit.ColumnPatch) => apply(change(patch));
            const enter = (patch: edit.ColumnPatch) => attempt(change(patch));
            const at = `${c.name} の`;
            return (
              // 改名しても入力欄を作り直さないよう、位置をキーにする
              <tr key={i} data-column={c.name}>
                <td className="center">
                  <input
                    type="checkbox"
                    aria-label={`${at}主キー`}
                    checked={key.includes(c.name)}
                    onChange={(e) =>
                      apply((m) => edit.setPrimaryKey(m, table.name, c.name, e.target.checked))
                    }
                  />
                </td>
                <td>
                  <TextField
                    label={`${at}物理名`}
                    value={c.name}
                    autoFocus={added === c.name}
                    onCommit={(v) => attempt((m) => edit.renameColumn(m, table.name, c.name, v))}
                  />
                </td>
                <td>
                  <TextField
                    label={`${at}論理名`}
                    value={c.logicalName}
                    onCommit={(v) => enter({ logicalName: optional(v) })}
                  />
                </td>
                <td>
                  <select
                    aria-label={`${at}型ドメイン`}
                    value={c.domain ?? ""}
                    onChange={(e) => update({ domain: optional(e.target.value) })}
                  >
                    <option value="">(なし)</option>
                    {model.domains.map((d) => (
                      <option key={d.name}>{d.name}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <TextField
                    label={`${at}型`}
                    list="types"
                    value={resolveType(model, c)}
                    disabled={c.domain !== undefined}
                    problem={typeError(resolveType(model, c))}
                    onCommit={(v) => enter({ type: v })}
                  />
                </td>
                <td className="center">
                  <input
                    type="checkbox"
                    aria-label={`${at}必須`}
                    checked={c.notNull === true || key.includes(c.name)}
                    disabled={key.includes(c.name)}
                    onChange={(e) => update({ notNull: e.target.checked || undefined })}
                  />
                </td>
                <td>
                  <TextField
                    label={`${at}デフォルト`}
                    value={c.default}
                    onCommit={(v) => enter({ default: optional(v) })}
                  />
                </td>
                <td>
                  <select
                    aria-label={`${at}自動採番`}
                    value={c.identity ?? ""}
                    onChange={(e) =>
                      update({ identity: (optional(e.target.value) as typeof c.identity) ?? undefined })
                    }
                  >
                    <option value="">しない</option>
                    <option value="always">常に採番</option>
                    <option value="byDefault">値がなければ採番</option>
                  </select>
                </td>
                <td>
                  <TextField
                    label={`${at}コメント`}
                    multiline
                    value={c.comment}
                    onCommit={(v) => enter({ comment: optional(v) })}
                  />
                </td>
                <td className="buttons">
                  <button
                    type="button"
                    aria-label={`${at}行を上へ`}
                    disabled={i === 0}
                    onClick={() => apply((m) => edit.moveColumn(m, table.name, c.name, -1))}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={`${at}行を下へ`}
                    disabled={i === table.columns.length - 1}
                    onClick={() => apply((m) => edit.moveColumn(m, table.name, c.name, 1))}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="danger"
                    aria-label={`${at}行を削除`}
                    onClick={() =>
                      remove(`${table.name}.${c.name}`, (m) => edit.deleteColumn(m, table.name, c.name))
                    }
                  >
                    削除
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button
        type="button"
        onClick={() =>
          apply((m) => {
            const next = edit.addColumn(m, table.name);
            setAdded(edit.findTable(next, table.name).columns.at(-1)?.name);
            return next;
          })
        }
      >
        カラムを追加
      </button>
    </>
  );
}

function RelationList(props: { model: Model; table: Table; onPick(key: string): void }) {
  const { name } = props.table;
  const related = props.model.relations.filter((r) => r.parent.table === name || r.child.table === name);
  if (related.length === 0) {
    return (
      <p className="hint">
        リレーションはありません。親のテーブルの右上にある丸を、子のテーブルへドラッグすると作れます。
      </p>
    );
  }
  const end = (e: Relation["parent"]) => `${e.table}(${e.columns.join(", ")})`;
  return (
    <ul className="relation-list">
      {related.map((r) => (
        <li key={relationKey(r)}>
          <button type="button" onClick={() => props.onPick(relationKey(r))}>
            {end(r.parent)} → {end(r.child)}
          </button>
        </li>
      ))}
    </ul>
  );
}
