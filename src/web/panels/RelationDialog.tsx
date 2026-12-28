import { useState } from "react";
import * as edit from "../../core/edit.ts";
import { type Model, own, type Table } from "../../core/model.ts";
import { useText } from "../text.tsx";
import type { Apply } from "../useDocument.ts";
import { Dialog } from "./fields.tsx";

const NEW = " new";

const label = (item: { name: string; logicalName?: string | undefined }) =>
  item.logicalName === undefined ? item.name : `${item.logicalName} / ${item.name}`;

/** 親のテーブルで、外部キーの参照先にできるカラムの組 */
function candidateKeys(table: Table | undefined): string[][] {
  return [
    ...(table?.primaryKey ? [table.primaryKey.columns] : []),
    ...(table?.uniques ?? []).map((u) => u.columns),
  ];
}

export function RelationDialog(props: {
  model: Model;
  initial: { parent: string; child: string };
  apply: Apply;
  onCreated(key: string): void;
  onClose(): void;
}) {
  const { model } = props;
  const t = useText();
  const [parentName, setParent] = useState(props.initial.parent);
  const [childName, setChild] = useState(props.initial.child);
  const [keyAt, setKeyAt] = useState(0);
  /** 親のカラムごとの、子のカラム。NEW なら新しく作る */
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [names, setNames] = useState<Record<string, string>>({});

  const parent = model.tables.find((t) => t.name === parentName);
  const child = model.tables.find((t) => t.name === childName);
  const keys = candidateKeys(parent);
  const columns = keys[keyAt] ?? [];

  const childNames = child?.columns.map((c) => c.name) ?? [];
  const suggested = (column: string) => edit.foreignKeyColumnName(parentName, column);
  const choice = (column: string) => {
    const picked = own(chosen, column);
    if (picked === NEW || (picked !== undefined && childNames.includes(picked))) return picked;
    // 同じ名前のカラムがすでにあれば、それを第一候補にする
    const same = suggested(column);
    return parentName !== childName && childNames.includes(same) ? same : NEW;
  };
  const newName = (column: string) => own(names, column) ?? edit.freeName(suggested(column), childNames);

  const create = () => {
    let key = "";
    const done = props.apply((m) => {
      const result = edit.addRelation(m, {
        parent: parentName,
        child: childName,
        pairs: columns.map((column) => {
          const picked = choice(column);
          return picked === NEW
            ? { parent: column, child: newName(column).trim(), create: true }
            : { parent: column, child: picked };
        }),
      });
      key = result.key;
      return result.model;
    });
    if (done) props.onCreated(key);
  };

  const tableSelect = (title: string, value: string, set: (v: string) => void) => (
    <label className="labeled">
      <span>{title}</span>
      <select value={value} onChange={(e) => set(e.target.value)}>
        {model.tables.map((t) => (
          <option key={t.name} value={t.name}>
            {label(t)}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <Dialog title={t("connect.title")} onClose={props.onClose}>
      <div className="row">
        {tableSelect(t("connect.parent"), parentName, (v) => {
          setParent(v);
          setKeyAt(0);
        })}
        {tableSelect(t("connect.child"), childName, setChild)}
      </div>
      {keys.length > 1 && (
        <label className="labeled">
          <span>{t("connect.key")}</span>
          <select value={keyAt} onChange={(e) => setKeyAt(Number(e.target.value))}>
            {keys.map((k, i) => (
              <option key={k.join(" ")} value={i}>
                {t(i === 0 && parent?.primaryKey ? "connect.primaryKey" : "connect.unique", {
                  columns: k.join(", "),
                })}
              </option>
            ))}
          </select>
        </label>
      )}
      {columns.length === 0 ? (
        <p className="problem">{t("connect.noKey")}</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>{t("connect.parentColumn")}</th>
              <th>{t("connect.childColumn")}</th>
              <th>{t("connect.newName")}</th>
            </tr>
          </thead>
          <tbody>
            {columns.map((column) => (
              <tr key={column}>
                <td>{column}</td>
                <td>
                  <select
                    aria-label={t("connect.childFor", { column })}
                    value={choice(column)}
                    onChange={(e) => setChosen({ ...chosen, [column]: e.target.value })}
                  >
                    <option value={NEW}>{t("connect.createColumn")}</option>
                    {child?.columns.map((c) => (
                      <option key={c.name} value={c.name}>
                        {label(c)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    type="text"
                    aria-label={t("connect.newNameFor", { column })}
                    disabled={choice(column) !== NEW}
                    value={choice(column) === NEW ? newName(column) : ""}
                    onChange={(e) => setNames({ ...names, [column]: e.target.value })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="actions">
        <button type="button" className="primary" disabled={columns.length === 0} onClick={create}>
          {t("connect.create")}
        </button>
      </div>
    </Dialog>
  );
}
