import * as edit from "../../core/edit.ts";
import type { Index, IndexColumn, Item, Table, Unique } from "../../core/model.ts";
import type { Editing } from "../useDocument.ts";
import { TextField } from "./fields.tsx";

// 行のキーには位置を使う。改名しても入力欄を作り直さないようにするため
export function KeysEditor({ table, apply, attempt }: Editing & { table: Table }) {
  const uniques = table.uniques ?? [];
  const first = table.columns[0]?.name;

  const putUnique = (at: number, value: Unique | undefined) =>
    apply((m) => edit.putUnique(m, table.name, at, value));

  return (
    <div className="keys">
      <section aria-label="ユニーク制約">
        <h3>ユニーク制約</h3>
        {uniques.map((u, i) => (
          <div className="key-row" key={i}>
            <TextField
              label={`ユニーク制約 ${u.name} の名前`}
              value={u.name}
              onCommit={(name) => attempt((m) => edit.putUnique(m, table.name, i, { ...u, name }))}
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
              aria-label={`${u.name} を削除`}
              onClick={() => putUnique(i, undefined)}
            >
              削除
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
          ユニーク制約を追加
        </button>
      </section>
      <IndexEditor table={table} apply={apply} attempt={attempt} />
    </div>
  );
}

/** テーブルかマテリアライズドビューの、インデックス */
export function IndexEditor({ table, apply, attempt }: Pick<Editing, "apply" | "attempt"> & { table: Item }) {
  const indexes = table.indexes ?? [];
  const first = table.columns[0]?.name;
  const putIndex = (at: number, value: Index | undefined) =>
    apply((m) => edit.putIndex(m, table.name, at, value));
  return (
    <section aria-label="インデックス">
      <h3>インデックス</h3>
      {indexes.map((x, i) => (
        <div className="key-row" key={i}>
          <TextField
            label={`インデックス ${x.name} の名前`}
            value={x.name}
            onCommit={(name) => attempt((m) => edit.putIndex(m, table.name, i, { ...x, name }))}
          />
          <label className="check">
            <input
              type="checkbox"
              aria-label={`${x.name} をユニークにする`}
              checked={x.unique === true}
              onChange={(e) => putIndex(i, { ...x, unique: e.target.checked || undefined })}
            />
            ユニーク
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
            aria-label={`${x.name} を削除`}
            onClick={() => putIndex(i, undefined)}
          >
            削除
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
        インデックスを追加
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
  const { columns, table, onChange, label } = props;
  const used = new Set(columns.map((c) => c.name));
  const free = table.columns.filter((c) => !used.has(c.name));
  const put = (at: number, c: IndexColumn) => onChange(columns.map((old, i) => (i === at ? c : old)));
  return (
    <span className="picker">
      {columns.map((c, i) => (
        <span className="picked" key={c.name}>
          <select
            aria-label={`${label} の ${i + 1} 番目のカラム`}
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
              aria-label={`${label} の ${i + 1} 番目の順序`}
              value={c.order ?? "asc"}
              onChange={(e) => put(i, { ...c, order: e.target.value === "desc" ? "desc" : undefined })}
            >
              <option value="asc">昇順</option>
              <option value="desc">降順</option>
            </select>
          )}
          {(columns.length > 1 || props.optional) && (
            <button
              type="button"
              aria-label={`${label} から ${c.name} を外す`}
              onClick={() => onChange(columns.filter((x) => x !== c))}
            >
              ×
            </button>
          )}
        </span>
      ))}
      {free.length > 0 && columns.length < (props.max ?? Number.POSITIVE_INFINITY) && (
        <select
          aria-label={`${label} にカラムを足す`}
          value=""
          onChange={(e) => onChange([...columns, { name: e.target.value }])}
        >
          <option value="" disabled>
            カラムを足す…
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
