// 編集パネルで共通に使う部品。
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef } from "react";
import type { Column, Table } from "../../core/model.ts";
import type { Text } from "../../i18n/message.ts";
import { type Draft, putDraft, useDraft } from "../drafts.ts";
import { useText } from "../text.tsx";
import { reportField } from "../unsettled.ts";

interface TextFieldProps {
  label: string;
  value: string | undefined;
  /** 入力欄を離れたとき、または Enter で呼ぶ。1 文字ごとには呼ばない。断るときは理由を返す */
  onCommit(value: string): Text | undefined;
  /** 確定した値にある誤り。値は変えずに、欄のそばに示す */
  problem?: Text | undefined;
  placeholder?: string;
  list?: string;
  multiline?: boolean;
  /** SQL を書く、大きい欄 */
  code?: boolean;
  disabled?: boolean;
  /** 表の中での列の名前。行の移動で使う */
  cell?: string;
  /**
   * どの項目の欄か。行の増減で、同じ欄が別の項目のものになる所で渡す。打った文字は、項目のほうに付いていく。
   * 画面にあるほかの項目と重ならない名前にする。省くと、欄がいつも同じ項目のものだとみなす
   */
  item?: string;
}

/** 日本語などの変換の途中か。Safari は、変換を確定するキーを keyCode の 229 だけで示す */
export const isComposing = (e: KeyboardEvent): boolean => e.nativeEvent.isComposing || e.keyCode === 229;

/** 確定するまで元の値を変えない入力欄。Esc で入力を取り消す */
export function TextField(props: TextFieldProps) {
  const t = useText();
  const value = props.value ?? "";
  const id = useId();
  const item = props.item ?? id;
  const draft = useDraft(item, value, props.disabled);
  /**
   * 利用者が、どの項目の欄として入ったか、打ったか。フォーカスのある間に、行の移動や「元に戻す」で、
   * 欄が別の項目のものに変わることがある。そこに残っていた文字は、利用者が確かめていないので、確定しない
   */
  const entered = useRef<string>(undefined);
  const setDraft = (next: Draft | undefined) => putDraft(item, next);
  const problem = draft ? draft.rejected : props.problem;
  /** 打った文字を確定する。断られたら、理由と一緒に残して false を返す */
  const commit = (): boolean => {
    if (draft !== undefined && draft.text !== value && entered.current !== item) return false;
    const text = draft?.text ?? value;
    const rejected = text === value ? undefined : props.onCommit(text);
    setDraft(rejected === undefined ? undefined : { text, base: value, rejected });
    return rejected === undefined;
  };
  // 改行を含む値を 1 行の入力欄に入れると改行が消えるので、複数行の欄に切り替える
  const multiline = props.multiline === true || props.code === true || value.includes("\n");

  const unfinished = draft !== undefined && draft.text !== value;
  const rejected = draft?.rejected === undefined ? undefined : t.say(draft.rejected);

  const shared = {
    // 描くたびに、要素の属性と同じ時点で届け直す。欄がなくなると、React が取り消す
    ref: (field: HTMLElement | null) => (field ? reportField(field, { unfinished, rejected }) : undefined),
    "aria-label": props.label,
    value: draft?.text ?? value,
    "aria-invalid": problem !== undefined,
    "aria-describedby": problem === undefined ? undefined : id,
    "data-unfinished": unfinished,
    "data-rejected": rejected,
    "data-cell": props.cell,
    placeholder: props.placeholder,
    disabled: props.disabled,
    onFocus: () => {
      entered.current ??= item;
    },
    onPointerDown: (e: { target: EventTarget }) => {
      // すでにフォーカスがあると onFocus は届かない。押したのなら、今の項目の欄として入ったことにする
      if (document.activeElement === e.target) entered.current = item;
    },
    onChange: (e: { target: { value: string } }) => {
      entered.current = item;
      setDraft({ text: e.target.value, base: value });
    },
    onBlur: (e: { target: Element }) => {
      commit();
      // 別の窓に移っただけなら、戻ったときにも届くので、入り直したことにしない
      if (document.activeElement !== e.target) entered.current = undefined;
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (isComposing(e)) return;
      if (e.key === "Enter" && !(multiline && !(e.ctrlKey || e.metaKey))) {
        // 断られたら欄に残り、次の行へは移らない
        if (!commit()) e.stopPropagation();
      }
      if (e.key === "Escape" && draft !== undefined) {
        e.preventDefault();
        e.stopPropagation();
        setDraft(undefined);
      }
    },
  };
  return (
    <>
      {multiline ? (
        <textarea
          {...(props.code
            ? { className: "sql", spellCheck: false }
            : { rows: Math.min(value.split("\n").length, 4) })}
          {...shared}
        />
      ) : (
        <input type="text" spellCheck={false} autoComplete="off" list={props.list} {...shared} />
      )}
      {problem !== undefined && (
        <span className="field-problem" id={id} role="alert">
          {t.say(problem)}
        </span>
      )}
    </>
  );
}

/** 主キーのカラムは、いつも必須 */
export const isKeyColumn = (table: Table, column: Column | undefined): boolean =>
  column !== undefined && table.primaryKey?.columns.includes(column.name) === true;

/** カラムの「必須」。主キーのカラムでは変えられない */
export function NotNullBox(props: {
  label: string;
  table: Table;
  /** なければ、入力用の空の行 */
  column: Column | undefined;
  /** 表の中での列の名前。行の移動で使う */
  cell?: string;
  /** 説明の要素の id */
  describedBy?: string | undefined;
  onChange(patch: Pick<Column, "notNull">): void;
}) {
  const key = isKeyColumn(props.table, props.column);
  return (
    <input
      type="checkbox"
      data-cell={props.cell}
      aria-label={props.label}
      aria-describedby={props.describedBy}
      checked={key || props.column?.notNull === true}
      disabled={key}
      onChange={(e) => props.onChange({ notNull: e.target.checked || undefined })}
    />
  );
}

export function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="labeled">
      <span aria-hidden="true">{label}</span>
      {children}
    </div>
  );
}

/** 閉じ込め、Esc、フォーカスの扱いをブラウザに任せるモーダル */
export function Dialog(props: { title: string; onClose(): void; wide?: boolean; children: ReactNode }) {
  const t = useText();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    const before = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
      // 閉じるときには要素がもう外れていて、ブラウザはフォーカスを元に戻さない
      if (document.activeElement === document.body && before instanceof HTMLElement) {
        before.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog${props.wide ? " wide" : ""}`}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
    >
      <div className="dialog-head">
        <h2 id={id}>{props.title}</h2>
        <button type="button" onClick={props.onClose}>
          {t("common.close")}
        </button>
      </div>
      {props.children}
    </dialog>
  );
}

/** 空欄は「指定なし」として扱う */
export const optional = (text: string): string | undefined => (text.trim() === "" ? undefined : text);
