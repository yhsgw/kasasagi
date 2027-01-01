import { useRef } from "react";
import * as edit from "../../core/edit.ts";
import type { Index, IndexColumn, Item, Table, Unique } from "../../core/model.ts";
import { inheritKey, useRowItems } from "../row-items.ts";
import { useLostRow } from "../rows.ts";
import { useText } from "../text.tsx";
import type { Editing } from "../useDocument.ts";
import { TextField } from "./fields.tsx";

/** 追加のボタン */
const ADD = ":scope > button";
/** 描くたびに同じものを返すための、空の並び */
const NONE: never[] = [];

export function KeysEditor({ table, apply, attempt }: Editing & { table: Table }) {
  const t = useText();
  const uniques = table.uniques ?? NONE;
  const items = useRowItems(uniques);
  const list = useRef<HTMLElement>(null);
  useLostRow(list, ADD);
  const first = table.columns[0]?.name;

  const putUnique = (at: number, value: Unique | undefined) =>
    apply((m) => edit.putUnique(m, table.name, at, value));

  return (
    <div className="keys">
      <section ref={list} aria-label={t("term.uniques")}>
        <h3>{t("term.uniques")}</h3>
        {uniques.map((u, i) => (
          <div className="key-row" key={items[i]}>
            <TextField
              label={t("keys.uniqueName", { name: u.name })}
              item={items[i]}
              value={u.name}
              onCommit={(name) =>
                attempt((m) => {
                  const next = edit.putUnique(m, table.name, i, { ...u, name });
                  inheritKey(u, edit.findTable(next, table.name).uniques?.[i]);
                  return next;
                })
              }
            />
            <ColumnPicker
              label={u.name}
              table={table}
              columns={u.columns.map((name) => ({ name }))}
              onChange={(columns) => putUnique(i, { ...u, columns: columns.map((c) => c.name) })}
            />
            <button
              type="button"
              className="danger"
              aria-label={t("keys.delete", { name: u.name })}
              onClick={() => putUnique(i, undefined)}
            >
              {t("common.delete")}
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={first === undefined}
          onClick={() =>
            apply((m) =>
              edit.putUnique(m, table.name, uniques.length, {
                name: edit.freeName(`${table.name}_${first}_key`, edit.objectNames(m, table.name)),
                columns: [first as string],
              }),
            )
          }
        >
          {t("keys.addUnique")}
        </button>
      </section>
      <IndexEditor table={table} apply={apply} attempt={attempt} />
    </div>
  );
}

/** テーブルかマテリアライズドビューの、インデックス */
export function IndexEditor({ table, apply, attempt }: Pick<Editing, "apply" | "attempt"> & { table: Item }) {
  const t = useText();
  const indexes = table.indexes ?? NONE;
  const items = useRowItems(indexes);
  const list = useRef<HTMLElement>(null);
  useLostRow(list, ADD);
  const first = table.columns[0]?.name;
  const putIndex = (at: number, value: Index | undefined) =>
    apply((m) => edit.putIndex(m, table.name, at, value));
  return (
    <section ref={list} aria-label={t("term.indexes")}>
      <h3>{t("term.indexes")}</h3>
      {indexes.map((x, i) => (
        <div className="key-row" key={items[i]}>
          <TextField
            label={t("keys.indexName", { name: x.name })}
            item={items[i]}
            value={x.name}
            onCommit={(name) =>
              attempt((m) => {
                const next = edit.putIndex(m, table.name, i, { ...x, name });
                inheritKey(x, edit.findItem(next, table.name).indexes?.[i]);
                return next;
              })
            }
          />
          <label className="check">
            <input
              type="checkbox"
              aria-label={t("keys.makeUnique", { name: x.name })}
              checked={x.unique === true}
              onChange={(e) => putIndex(i, { ...x, unique: e.target.checked || undefined })}
            />
            {t("term.unique")}
          </label>
          <ColumnPicker
            label={x.name}
            table={table}
            columns={x.columns}
            ordered
            onChange={(columns) => putIndex(i, { ...x, columns })}
          />
          <button
            type="button"
            className="danger"
            aria-label={t("keys.delete", { name: x.name })}
            onClick={() => putIndex(i, undefined)}
          >
            {t("common.delete")}
          </button>
        </div>
      ))}
      <button
        type="button"
        disabled={first === undefined}
        onClick={() =>
          apply((m) =>
            edit.putIndex(m, table.name, indexes.length, {
              name: edit.freeName(`${table.name}_${first}_idx`, edit.objectNames(m, table.name)),
              columns: [{ name: first as string }],
            }),
          )
        }
      >
        {t("keys.addIndex")}
      </button>
    </section>
  );
}

/** 順番に意味のある、カラムの並びを選ぶ */
export function ColumnPicker(props: {
  label: string;
  table: Item;
  columns: IndexColumn[];
  ordered?: boolean;
  /** 選べる数。省くと、いくつでも */
  max?: number;
  /** すべて外せるか */
  optional?: boolean;
  onChange(columns: IndexColumn[]): void;
}) {
  const t = useText();
  const { columns, table, onChange, label } = props;
  const used = new Set(columns.map((c) => c.name));
  const free = table.columns.filter((c) => !used.has(c.name));
  const put = (at: number, c: IndexColumn) => onChange(columns.map((old, i) => (i === at ? c : old)));
  return (
    <span className="picker">
      {columns.map((c, i) => (
        <span className="picked" key={c.name}>
          <select
            aria-label={t("keys.column", { name: label, place: i + 1 })}
            value={c.name}
            onChange={(e) => put(i, { ...c, name: e.target.value })}
          >
            {table.columns
              .filter((x) => x.name === c.name || !used.has(x.name))
              .map((x) => (
                <option key={x.name} value={x.name}>
                  {x.logicalName === undefined ? x.name : `${x.logicalName} / ${x.name}`}
                </option>
              ))}
          </select>
          {props.ordered && (
            <select
              aria-label={t("keys.order", { name: label, place: i + 1 })}
              value={c.order ?? "asc"}
              onChange={(e) => put(i, { ...c, order: e.target.value === "desc" ? "desc" : undefined })}
            >
              <option value="asc">{t("keys.ascending")}</option>
              <option value="desc">{t("keys.descending")}</option>
            </select>
          )}
          {(columns.length > 1 || props.optional) && (
            <button
              type="button"
              aria-label={t("keys.removeColumn", { name: label, column: c.name })}
              onClick={() => onChange(columns.filter((x) => x !== c))}
            >
              ×
            </button>
          )}
        </span>
      ))}
      {free.length > 0 && columns.length < (props.max ?? Number.POSITIVE_INFINITY) && (
        <select
          aria-label={t("keys.addColumnTo", { name: label })}
          value=""
          onChange={(e) => onChange([...columns, { name: e.target.value }])}
        >
          <option value="" disabled>
            {t("keys.addColumn")}
          </option>
          {free.map((c) => (
            <option key={c.name} value={c.name}>
              {c.logicalName === undefined ? c.name : `${c.logicalName} / ${c.name}`}
            </option>
          ))}
        </select>
      )}
    </span>
  );
}
