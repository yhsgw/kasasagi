// カラムの表。末尾に入力用の空の行を置き、Enter と矢印キーで行を移りながら続けて入力できる。
import { type KeyboardEvent, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import { type Column, type Model, resolveType, type Table } from "../../core/model.ts";
import type { Editing } from "../useDocument.ts";
import { isComposing, optional, TextField } from "./fields.tsx";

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

interface Row {
  /** なければ、入力用の空の行 */
  column?: Column;
  /** カラムの位置。空の行では、入力したカラムが入る位置 */
  at: number;
  /** 途中に差し込むための空の行か */
  inserted?: boolean;
}

export function ColumnsEditor(
  props: Editing & {
    model: Model;
    table: Table;
    toBlank: boolean;
    onArrived(): void;
    onLeave(): void;
  },
) {
  const { table, apply, toBlank, onArrived } = props;
  const body = useRef<HTMLTableSectionElement>(null);
  /** 途中に差し込む空の行の位置。末尾の空の行は、いつもある */
  const [insertAt, setInsertAt] = useState<number>();
  /** 次に描いたあとで、フォーカスを移す先 */
  const [target, setTarget] = useState<{ row: number; cell: string }>();
  const [dragging, setDragging] = useState<string>();
  /** クリックで型の候補を開いたかもしれない欄。候補が開いているかどうかは、ブラウザから分からない */
  const clicked = useRef<EventTarget>(null);

  const count = table.columns.length;
  const rows: Row[] = table.columns.map((column, at) => ({ column, at }));
  if (insertAt !== undefined && insertAt < count) rows.splice(insertAt, 0, { at: insertAt, inserted: true });
  rows.push({ at: count });
  const last = rows.length - 1;

  useLayoutEffect(() => {
    if (!target) return;
    const cell = body.current?.rows[target.row]?.querySelector<HTMLElement>(`[data-cell="${target.cell}"]`);
    cell?.focus();
    if (cell instanceof HTMLInputElement && cell.type === "text") cell.select();
  }, [target]);

  const goToBlank = () => setTarget({ row: last, cell: "name" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 頼まれたときに 1 回だけ動かすため
  useEffect(() => {
    if (!toBlank) return;
    goToBlank();
    onArrived();
  }, [toBlank]);

  const insertBelow = (row: number) => {
    const { at, column } = rows[row] as Row;
    if (!column) return;
    // 末尾の下は、いつもの空の行を使う
    if (at === count - 1) goToBlank();
    else {
      setInsertAt(at + 1);
      setTarget({ row: at + 1, cell: "name" });
    }
  };
  const closeInserted = (row: number) => {
    setInsertAt(undefined);
    setTarget({ row: row - 1, cell: "name" });
  };

  /** 同じ列の、上か下の行へ移る。空の行では、先頭の列から始める */
  const goTo = (row: number, cell: string, fromBlank = false) => {
    if (row < 0 || row > last + 1) return;
    const blank = fromBlank ? row > 0 : !rows[row]?.column;
    setTarget({ row, cell: blank ? "name" : cell });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const field = e.target as HTMLInputElement;
    const row = field.closest("tr")?.sectionRowIndex;
    const cell = field.dataset.cell;
    if (isComposing(e) || row === undefined) return;
    const { column, inserted } = rows[row] as Row;
    const multiline = field.tagName === "TEXTAREA";
    const isInput = field.tagName === "INPUT";
    const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    // 空の行で文字を入れて Enter を押したときは、ここに来る前にカラムになっている
    const untouched = !column && (!isInput || field.type === "checkbox" || field.value === "");

    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      // 空の行に打った名前は、カラムになったところ。その下の空の行へ移る
      if (column) insertBelow(row);
      else if (!untouched) goTo(row + 1, "name", true);
    } else if (e.key === "Enter" && isInput && cell !== undefined) {
      e.preventDefault();
      if (e.shiftKey) goTo(row - 1, cell);
      else if (!untouched) goTo(row + 1, cell, !column);
      else if (inserted) closeInserted(row);
      else props.onLeave();
    } else if (e.key === "Escape" && inserted && untouched) {
      e.stopPropagation();
      closeInserted(row);
    } else if (step !== 0 && !multiline && field.dataset.unfinished !== "true") {
      if (cell === "type" && clicked.current === field && !e.altKey) return;
      if (e.altKey && !e.shiftKey && column && (isInput || field.tagName === "BUTTON")) {
        e.preventDefault();
        if (!(step < 0 ? row === 0 : row === last - 1)) {
          apply(
            (m) => edit.moveColumn(m, table.name, column.name, step),
            `move ${table.name} ${column.name}`,
          );
          if (cell !== undefined) setTarget({ row: row + step, cell });
        }
      } else if (isInput && cell !== undefined && !e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        // 打ちかけの型では、候補を選ぶために矢印キーをブラウザに任せる(上の unfinished の条件)
        e.preventDefault();
        if (rows[row + step]) goTo(row + step, cell);
      }
    }
  };

  /** つまみをつかんでいる間、指しているカラムの位置へ動かす。1 回のドラッグは、1 回で戻る */
  const onDrag = (e: PointerEvent<HTMLElement>, name: string) => {
    const from = table.columns.findIndex((c) => c.name === name);
    const over = [...(body.current?.rows ?? [])].findIndex((tr) => {
      const { top, bottom } = tr.getBoundingClientRect();
      return e.clientY >= top && e.clientY < bottom;
    });
    const to = rows[over]?.column ? (rows[over] as Row).at : undefined;
    const tr = body.current?.rows[over];
    if (to === undefined || to === from || !tr) return;
    const { top, height } = tr.getBoundingClientRect();
    // 半分を越えてから入れ替える。高さの違う行の間で、行き来をくり返さないようにするため
    if (to > from ? e.clientY < top + height / 2 : e.clientY > top + height / 2) return;
    apply(
      (m) => edit.moveColumn(m, table.name, name, to - from),
      `drag ${table.name} ${name} ${e.pointerId}`,
    );
    tr.scrollIntoView({ block: "nearest" });
  };

  return (
    <>
      <datalist id="types">
        {TYPES.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <table className="grid columns">
        <thead>
          <tr>
            <th>
              <span className="visually-hidden">行を動かすつまみ</span>
            </th>
            <th>主キー</th>
            <th>物理名</th>
            <th>論理名</th>
            <th>型</th>
            <th>必須</th>
            <th>デフォルト</th>
            <th>型ドメイン</th>
            <th>自動採番</th>
            <th>コメント</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody
          ref={body}
          onKeyDown={onKeyDown}
          onPointerDown={(e) => {
            clicked.current = e.target;
          }}
          onBlur={() => {
            clicked.current = null;
          }}
        >
          {rows.map((row, i) => (
            <ColumnRow
              // 改名しても、空の行がカラムになっても、入力欄を作り直さないよう、位置をキーにする
              key={i}
              {...props}
              row={row}
              isLast={row.at === count - 1}
              dragging={row.column !== undefined && row.column.name === dragging}
              onAdded={() => row.inserted && setInsertAt(row.at + 1)}
              onInsertBelow={() => insertBelow(i)}
              onCancelInsert={() => closeInserted(i)}
              grip={{
                onPointerDown: (e) => {
                  if (e.button !== 0 || !row.column) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDragging(row.column.name);
                },
                onPointerMove: (e) => dragging !== undefined && onDrag(e, dragging),
                onPointerUp: () => setDragging(undefined),
                onPointerCancel: () => setDragging(undefined),
              }}
            />
          ))}
        </tbody>
      </table>
      <button type="button" onClick={goToBlank}>
        カラムを追加
      </button>
      <p className="hint">Enter で次の行、Ctrl+Enter で下に差し込み、Alt+↑↓ で行を移動します。</p>
    </>
  );
}

interface RowProps extends Editing {
  model: Model;
  table: Table;
  row: Row;
  isLast: boolean;
  dragging: boolean;
  grip: Pick<
    React.DOMAttributes<HTMLElement>,
    "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"
  >;
  /** 空の行に入力して、カラムになった */
  onAdded(): void;
  onInsertBelow(): void;
  onCancelInsert(): void;
}

function ColumnRow(props: RowProps) {
  const { model, table, row, apply, attempt } = props;
  const c = row.column;
  const key = table.primaryKey?.columns ?? [];
  const at = c ? `${c.name} の` : "新しいカラムの";

  /** 空の行では、カラムを足してから変える。1 回の編集なので、1 回で戻る */
  const on = (change: (m: Model, column: string) => Model) => (m: Model) => {
    if (c) return change(m, c.name);
    const added = edit.addColumn(m, table.name, row.at);
    return change(added, edit.findTable(added, table.name).columns[row.at]?.name ?? "");
  };
  const patch = (p: edit.ColumnPatch) => on((m, name) => edit.updateColumn(m, table.name, name, p));
  const pick = (change: (m: Model) => Model) => {
    if (apply(change) && !c) props.onAdded();
  };
  const enter = (change: (m: Model) => Model) => {
    const problem = attempt(change);
    if (problem === undefined && !c) props.onAdded();
    return problem;
  };

  return (
    <tr data-column={c?.name} className={props.dragging ? "dragging" : undefined}>
      <td className="center">
        {c && (
          <span className="grip" aria-hidden="true" title="ドラッグで行を動かす(Alt+↑↓)" {...props.grip}>
            ↕
          </span>
        )}
      </td>
      <td className="center">
        <input
          type="checkbox"
          data-cell="primaryKey"
          aria-label={`${at}主キー`}
          checked={c !== undefined && key.includes(c.name)}
          onChange={(e) => pick(on((m, name) => edit.setPrimaryKey(m, table.name, name, e.target.checked)))}
        />
      </td>
      <td>
        <TextField
          cell="name"
          label={`${at}物理名`}
          value={c?.name}
          placeholder={c ? undefined : "カラムを追加"}
          onCommit={(v) => enter(on((m, name) => edit.renameColumn(m, table.name, name, v)))}
        />
      </td>
      <td>
        <TextField
          cell="logicalName"
          label={`${at}論理名`}
          value={c?.logicalName}
          onCommit={(v) => enter(patch({ logicalName: optional(v) }))}
        />
      </td>
      <td>
        <TextField
          cell="type"
          label={`${at}型`}
          list="types"
          value={c && resolveType(model, c)}
          placeholder={c ? undefined : "text"}
          disabled={c?.domain !== undefined}
          problem={c && dialectOf(model).typeError(resolveType(model, c))}
          onCommit={(v) => enter(patch({ type: v }))}
        />
      </td>
      <td className="center">
        <input
          type="checkbox"
          data-cell="notNull"
          aria-label={`${at}必須`}
          checked={c !== undefined && (c.notNull === true || key.includes(c.name))}
          disabled={c !== undefined && key.includes(c.name)}
          onChange={(e) => pick(patch({ notNull: e.target.checked || undefined }))}
        />
      </td>
      <td>
        <TextField
          cell="default"
          label={`${at}デフォルト`}
          value={c?.default}
          onCommit={(v) => enter(patch({ default: optional(v) }))}
        />
      </td>
      <td>
        <select
          aria-label={`${at}型ドメイン`}
          value={c?.domain ?? ""}
          onChange={(e) => pick(patch({ domain: optional(e.target.value) }))}
        >
          <option value="">(なし)</option>
          {model.domains.map((d) => (
            <option key={d.name}>{d.name}</option>
          ))}
        </select>
      </td>
      <td>
        <select
          aria-label={`${at}自動採番`}
          value={c?.identity ?? ""}
          onChange={(e) => pick(patch({ identity: optional(e.target.value) as Column["identity"] }))}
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
          value={c?.comment}
          onCommit={(v) => enter(patch({ comment: optional(v) }))}
        />
      </td>
      <td className="buttons">
        {c && <RowButtons {...props} column={c} />}
        {row.inserted && (
          <button type="button" onClick={props.onCancelInsert}>
            差し込みをやめる
          </button>
        )}
      </td>
    </tr>
  );
}

function RowButtons(props: RowProps & { column: Column }) {
  const { table, row, column, apply, remove } = props;
  const at = `${column.name} の`;
  const move = (by: number) =>
    apply((m) => edit.moveColumn(m, table.name, column.name, by), `move ${table.name} ${column.name}`);
  return (
    <>
      <button type="button" aria-label={`${at}行を上へ`} disabled={row.at === 0} onClick={() => move(-1)}>
        ↑
      </button>
      <button type="button" aria-label={`${at}行を下へ`} disabled={props.isLast} onClick={() => move(1)}>
        ↓
      </button>
      <button
        type="button"
        aria-label={`${at}行の下に差し込む`}
        title="下に差し込む(Ctrl+Enter)"
        onClick={props.onInsertBelow}
      >
        +
      </button>
      <button
        type="button"
        className="danger"
        aria-label={`${at}行を削除`}
        onClick={() =>
          remove(`${table.name}.${column.name}`, (m) => edit.deleteColumn(m, table.name, column.name))
        }
      >
        削除
      </button>
    </>
  );
}
