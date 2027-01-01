// カラムの表。末尾に入力用の空の行を置き、Enter と矢印キーで行を移りながら続けて入力できる。
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { dialectOf } from "../../core/dialects/index.ts";
import * as edit from "../../core/edit.ts";
import { type Column, type Model, resolveType, type Table } from "../../core/model.ts";
import { message } from "../../i18n/message.ts";
import { rebaseDraft } from "../drafts.ts";
import { type Known, type Place, placeIn, renewPlace, startPlace } from "../insert-place.ts";
import { columnItem } from "../row-items.ts";
import { useText } from "../text.tsx";
import type { Editing } from "../useDocument.ts";
import { isComposing, NotNullBox, optional, TextField } from "./fields.tsx";

/** 行の中の、値を入れる欄。どの行にも、同じ順に並んでいる */
const FIELDS = "input, select, textarea";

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
  const t = useText();
  const { table, apply, toBlank, onArrived } = props;
  const dialect = dialectOf(props.model);
  // 日本語では、見出しだけで分かるので空にしてある
  const identityHint = t("term.identityHint") || undefined;
  const body = useRef<HTMLTableSectionElement>(null);
  /** 途中に差し込む空の行の場所。末尾の空の行は、いつもある */
  const [inserting, setInserting] = useState<Place>();
  /** 次に描いたあとで、フォーカスを移す先 */
  const [target, setTarget] = useState<{ row: number; cell: string }>();
  const [dragging, setDragging] = useState<string>();
  /** クリックで型の候補を開いたかもしれない欄。候補が開いているかどうかは、ブラウザから分からない */
  const clicked = useRef<EventTarget>(null);
  /** フォーカスが、今の行を離れて、ほかの行の欄やボタンへ移るところか */
  const leavesRow = useRef(false);
  /** 押している所。キーを打ったら忘れる */
  const pressed = useRef<EventTarget>(null);
  /** キーで「差し込みをやめる」へ移るところか。打った文字でカラムになると、ボタンは消える */
  const toCancel = useRef(false);

  const count = table.columns.length;
  const rows: Row[] = table.columns.map((column, at) => ({ column, at }));
  const known = table.columns.map(
    ({ name }): Known => ({
      item: columnItem(props.model, table.name, name),
      name,
    }),
  );
  const place = inserting && renewPlace(inserting, known);
  if (place !== inserting) setInserting(place);
  const insertAt = place && placeIn(place, known);
  // 下の行を削除して末尾に来ても、打った文字を失わないよう、取り消すまで残す
  if (insertAt !== undefined) rows.splice(insertAt, 0, { at: insertAt, inserted: true });
  /** カラムを from から to へ動かしたあとの行。差し込む行があれば、その下は 1 つずれる */
  const rowAfterMove = (from: number, to: number) => {
    const moved = known.toSpliced(from, 1).toSpliced(to, 0, known[from] as Known);
    return place && to >= placeIn(place, moved) ? to + 1 : to;
  };
  rows.push({ at: count });
  const last = rows.length - 1;
  const itemOf = useItems(props.model, table);

  // 欄は位置で決まるので、元に戻すなどで空の行が動くと、フォーカスは別のカラムの欄に残り、続けて打った文字で
  // そのカラムが改名される。空の行にいたなら、付いていく。カラムになったときは、そのカラムに残す
  const shown = useRef<{ row: number; item: string }>(undefined);
  const insertedItem = insertAt === undefined ? undefined : itemOf.row(rows[insertAt] as Row);
  useLayoutEffect(() => {
    const was = shown.current;
    shown.current =
      insertAt === undefined || insertedItem === undefined
        ? undefined
        : { row: insertAt, item: insertedItem };
    if (!was || insertAt === undefined || was.item !== insertedItem || was.row === insertAt) return;
    const from = document.activeElement;
    const before = body.current?.rows[was.row];
    if (!(from instanceof HTMLElement) || !before?.contains(from)) return;
    const index = [...before.querySelectorAll(FIELDS)].indexOf(from);
    const fields = body.current?.rows[insertAt]?.querySelectorAll<HTMLElement>(FIELDS);
    (fields?.[index] ?? fields?.[0])?.focus();
  }, [insertAt, insertedItem]);

  useLayoutEffect(() => {
    if (!target) return;
    const cell = body.current?.rows[target.row]?.querySelector<HTMLElement>(`[data-cell="${target.cell}"]`);
    // 行がずれて、すでにその欄にいるときも、入り直したことにする
    if (cell === document.activeElement) cell?.blur();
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
      setInserting(startPlace(known, at + 1));
      setTarget({ row: at + 1, cell: "name" });
    }
  };
  const closeInserted = (row: number) => {
    setInserting(undefined);
    // 先頭なら、上の行はない。空の行が消えて、同じ所に来る行へ移る
    setTarget({ row: Math.max(0, row - 1), cell: "name" });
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
    const { column, at, inserted } = rows[row] as Row;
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
        if (!(step < 0 ? at === 0 : at === count - 1)) {
          apply(
            (m) => edit.moveColumn(m, table.name, column.name, step),
            `move ${table.name} ${column.name}`,
          );
          if (cell !== undefined) setTarget({ row: rowAfterMove(at, at + step), cell });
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
        {dialect.types.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <table className="grid columns">
        <thead>
          <tr>
            <th>
              <span className="visually-hidden">{t("columns.grip")}</span>
            </th>
            <th title={t("term.primaryKey")}>{t("columns.primaryKey")}</th>
            <th>{t("term.physicalName")}</th>
            <th>{t("term.logicalName")}</th>
            <th>{t("term.type")}</th>
            <th>{t("term.notNull")}</th>
            <th>{t("term.default")}</th>
            <th>{t("term.domain")}</th>
            <th title={identityHint}>{t("term.identity")}</th>
            <th>{t("term.comment")}</th>
            <th>{t("term.actions")}</th>
          </tr>
        </thead>
        <tbody
          ref={body}
          onKeyDown={onKeyDown}
          onKeyDownCapture={() => {
            pressed.current = null;
          }}
          onPointerDown={(e) => {
            pressed.current = e.target;
            clicked.current = e.target;
          }}
          onBlurCapture={(e) => {
            const own = e.target.closest("tr");
            // 押したボタンにフォーカスが移らないブラウザもあるので、押した所も見る
            leavesRow.current = [e.relatedTarget, pressed.current].some(
              (to) => to instanceof Element && to.closest("tr") !== own,
            );
            toCancel.current =
              pressed.current === null && (e.relatedTarget as HTMLElement | null)?.dataset.cell === "cancel";
          }}
          onBlur={() => {
            leavesRow.current = false;
            toCancel.current = false;
            clicked.current = null;
          }}
        >
          {rows.map((row, i) => (
            <ColumnRow
              // 改名しても、空の行がカラムになっても、入力欄を作り直さないよう、位置をキーにする
              key={i}
              {...props}
              row={row}
              item={itemOf.row(row)}
              isLast={row.at === count - 1}
              dragging={row.column !== undefined && row.column.name === dragging}
              onAdded={() => {
                itemOf.added(row);
                // 続きの空の行を出す。ほかの行を押して離れたときは、押す間に行がずれて、
                // 隣のカラムの欄やボタンに効いてしまうので、出さない
                if (row.inserted) {
                  // 渡す関数は次に描くときに動く。そのころには leavesRow が戻されているので、今の値を使う
                  const leaves = leavesRow.current;
                  setInserting((now) => (now && !leaves ? { ...now, added: row.at } : undefined));
                }
                if (toCancel.current) setTarget({ row: i + 1, cell: "name" });
              }}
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
        {t("columns.add")}
      </button>
      <p className="hint">{t("columns.hint")}</p>
    </>
  );
}

/**
 * 行ごとの、どの項目のものか。空の行に残った文字は、その行がカラムになったら、そのカラムのものにし、
 * 次の空の行には移さない
 */
function useItems(model: Model, table: Table) {
  const id = useId();
  const [blank, setBlank] = useState<{
    /** カラムになった空の行の数。差し込む行と末尾の行で、別々に数える */
    inserted: number;
    last: number;
    /** 空の行だったカラムの、そのときの見分け */
    was: ReadonlyMap<string, string>;
    /** カラムになったばかりの行 */
    added?: Row;
  }>({ inserted: 0, last: 0, was: new Map() });
  const kindOf = ({ inserted }: Row) => (inserted ? "inserted" : "last");
  const ofBlank = (row: Row) => `${id} ${kindOf(row)} ${blank[kindOf(row)]}`;
  const ofColumn = (column: Column) => columnItem(model, table.name, column.name);
  const column = blank.added && table.columns[blank.added.at];
  if (blank.added && column) {
    const { added, ...rest } = blank;
    const was = new Map(blank.was).set(ofColumn(column), ofBlank(added));
    setBlank({ ...rest, [kindOf(added)]: blank[kindOf(added)] + 1, was });
  }
  return {
    row(row: Row): string {
      if (!row.column) return ofBlank(row);
      const item = ofColumn(row.column);
      return blank.was.get(item) ?? item;
    },
    added: (row: Row) => setBlank((b) => ({ ...b, added: row })),
  };
}

interface RowProps extends Editing {
  model: Model;
  table: Table;
  row: Row;
  /** どの項目の行か */
  item: string;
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

/** 読み上げソフトなどのための、入力欄の名前 */
type Cell =
  | "primaryKey"
  | "physicalName"
  | "logicalName"
  | "type"
  | "notNull"
  | "default"
  | "domain"
  | "identity"
  | "comment";

/** 文字の欄に出す値。型ドメインを使うカラムの型は、欄では変えられないので入れない */
const textsOf = (model: Model, column: Column) => ({
  name: column.name,
  logicalName: column.logicalName,
  ...(column.domain === undefined && { type: resolveType(model, column) }),
  default: column.default,
  comment: column.comment,
});

function ColumnRow(props: RowProps) {
  const t = useText();
  const { model, table, row, item, apply, attempt } = props;
  const dialect = dialectOf(model);
  const c = row.column;
  const key = table.primaryKey?.columns ?? [];
  const label = (cell: Cell) => (c ? t(`columns.of.${cell}`, { column: c.name }) : t(`columns.new.${cell}`));

  /** 空の行では、カラムを足してから変える。1 回の編集なので、1 回で戻る */
  const on = (change: (m: Model, column: string) => Model) => (m: Model) => {
    if (c) return change(m, c.name);
    const added = edit.addColumn(m, table.name, row.at);
    return change(added, edit.findTable(added, table.name).columns[row.at]?.name ?? "");
  };
  /** 空の行が、変えたあとのモデルでカラムになる。断られて残っている、ほかの欄の文字は、そのカラムに残す */
  const keepTyped = (m: Model): Model => {
    const added = edit.findTable(m, table.name).columns[row.at];
    if (!c && added) {
      for (const [cell, text] of Object.entries(textsOf(m, added)))
        rebaseDraft(`${item} ${cell}`, text ?? "");
    }
    return m;
  };
  const patch = (p: edit.ColumnPatch) => on((m, name) => edit.updateColumn(m, table.name, name, p));
  const pick = (change: (m: Model) => Model) => {
    if (apply((m) => keepTyped(change(m))) && !c) props.onAdded();
  };
  const enter = (change: (m: Model) => Model) => {
    const problem = attempt((m) => keepTyped(change(m)));
    if (problem === undefined && !c) props.onAdded();
    return problem;
  };

  return (
    <tr data-column={c?.name} className={props.dragging ? "dragging" : undefined}>
      <td className="center">
        {c && (
          <span className="grip" aria-hidden="true" title={t("columns.gripHint")} {...props.grip}>
            ↕
          </span>
        )}
      </td>
      <td className="center">
        <input
          type="checkbox"
          data-cell="primaryKey"
          aria-label={label("primaryKey")}
          checked={c !== undefined && key.includes(c.name)}
          onChange={(e) => pick(on((m, name) => edit.setPrimaryKey(m, table.name, name, e.target.checked)))}
        />
      </td>
      <td>
        <TextField
          cell="name"
          item={`${item} name`}
          label={label("physicalName")}
          value={c?.name}
          placeholder={c ? undefined : t("columns.add")}
          onCommit={(v) => enter(on((m, name) => edit.renameColumn(m, table.name, name, v)))}
        />
      </td>
      <td>
        <TextField
          cell="logicalName"
          item={`${item} logicalName`}
          label={label("logicalName")}
          value={c?.logicalName}
          onCommit={(v) => enter(patch({ logicalName: optional(v) }))}
        />
      </td>
      <td>
        <TextField
          cell="type"
          item={`${item} type`}
          label={label("type")}
          list="types"
          value={c && resolveType(model, c)}
          placeholder={c ? undefined : dialect.defaultType}
          disabled={c?.domain !== undefined}
          problem={c && dialect.typeError(resolveType(model, c))}
          onCommit={(v) => enter(patch({ type: v }))}
        />
      </td>
      <td className="center">
        <NotNullBox
          cell="notNull"
          label={label("notNull")}
          table={table}
          column={c}
          onChange={(p) => pick(patch(p))}
        />
      </td>
      <td>
        <TextField
          cell="default"
          item={`${item} default`}
          label={label("default")}
          value={c?.default}
          onCommit={(v) => enter(patch({ default: optional(v) }))}
        />
      </td>
      <td>
        <select
          aria-label={label("domain")}
          value={c?.domain ?? ""}
          onChange={(e) => pick(patch({ domain: optional(e.target.value) }))}
        >
          <option value="">{t("columns.noDomain")}</option>
          {model.domains.map((d) => (
            <option key={d.name}>{d.name}</option>
          ))}
        </select>
      </td>
      <td>
        <select
          aria-label={label("identity")}
          title={t("term.identityHint") || undefined}
          value={c?.identity ?? ""}
          onChange={(e) => pick(patch({ identity: optional(e.target.value) as Column["identity"] }))}
        >
          <option value="">{t("columns.notNumbered")}</option>
          {dialect.identities.map(([value, text]) => (
            <option key={value} value={value}>
              {t.say(text)}
            </option>
          ))}
        </select>
      </td>
      <td>
        <TextField
          item={`${item} comment`}
          label={label("comment")}
          multiline
          value={c?.comment}
          onCommit={(v) => enter(patch({ comment: optional(v) }))}
        />
      </td>
      <td className="buttons">
        {c && <RowButtons {...props} column={c} />}
        {row.inserted && (
          <button type="button" data-cell="cancel" onClick={props.onCancelInsert}>
            {t("columns.cancelInsert")}
          </button>
        )}
      </td>
    </tr>
  );
}

function RowButtons(props: RowProps & { column: Column }) {
  const t = useText();
  const { table, row, column, apply, remove } = props;
  const at = { column: column.name };
  const move = (by: number) =>
    apply((m) => edit.moveColumn(m, table.name, column.name, by), `move ${table.name} ${column.name}`);
  return (
    <>
      <button type="button" aria-label={t("columns.up", at)} disabled={row.at === 0} onClick={() => move(-1)}>
        ↑
      </button>
      <button
        type="button"
        aria-label={t("columns.down", at)}
        disabled={props.isLast}
        onClick={() => move(1)}
      >
        ↓
      </button>
      <button
        type="button"
        aria-label={t("columns.insert", at)}
        title={t("columns.insertHint")}
        onClick={props.onInsertBelow}
      >
        +
      </button>
      <button
        type="button"
        className="danger"
        aria-label={t("columns.delete", at)}
        onClick={() =>
          remove(message("file.deleted", { what: `${table.name}.${column.name}` }), (m) =>
            edit.deleteColumn(m, table.name, column.name),
          )
        }
      >
        {t("common.delete")}
      </button>
    </>
  );
}
