// 編集パネルで共通に使う部品。
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

interface TextFieldProps {
  label: string;
  value: string | undefined;
  /** 入力欄を離れたとき、または Enter で呼ぶ。1 文字ごとには呼ばない。断るときは理由を返す */
  onCommit(value: string): string | undefined;
  /** 確定した値にある誤り。値は変えずに、欄のそばに示す */
  problem?: string | undefined;
  placeholder?: string;
  list?: string;
  multiline?: boolean;
  disabled?: boolean;
  /** 追加した直後の欄に使う。仮の値を選んだ状態にして、そのまま打ち替えられるようにする */
  autoFocus?: boolean;
}

interface Draft {
  text: string;
  /** 打ち始めたときの値。元に戻すなどで値が変わったら、打ちかけの文字は捨てる */
  base: string;
  /** 断られた理由。直すか Esc で取り消すまで、打った文字と一緒に残す */
  rejected?: string | undefined;
}

/** 確定するまで元の値を変えない入力欄。Esc で入力を取り消す */
export function TextField(props: TextFieldProps) {
  const value = props.value ?? "";
  const [kept, setDraft] = useState<Draft>();
  const draft = kept?.base === value ? kept : undefined;
  const cancelled = useRef(false);
  const id = useId();
  const problem = draft ? draft.rejected : props.problem;
  // 改行を含む値を 1 行の入力欄に入れると改行が消えるので、複数行の欄に切り替える
  const multiline = props.multiline === true || value.includes("\n");

  const shared = {
    "aria-label": props.label,
    value: draft?.text ?? value,
    "aria-invalid": problem !== undefined,
    "aria-describedby": problem === undefined ? undefined : id,
    "data-unfinished": draft !== undefined && draft.text !== value,
    "data-rejected": draft?.rejected,
    placeholder: props.placeholder,
    disabled: props.disabled,
    autoFocus: props.autoFocus,
    onFocus: (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
      if (props.autoFocus) e.currentTarget.select();
    },
    onChange: (e: { target: { value: string } }) => setDraft({ text: e.target.value, base: value }),
    onBlur: () => {
      const text = cancelled.current ? value : (draft?.text ?? value);
      cancelled.current = false;
      const rejected = text === value ? undefined : props.onCommit(text);
      setDraft(rejected === undefined ? undefined : { text, base: value, rejected });
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Enter" && !(multiline && !e.ctrlKey)) e.currentTarget.blur();
      if (e.key === "Escape" && draft !== undefined) {
        e.preventDefault();
        e.stopPropagation();
        cancelled.current = true;
        e.currentTarget.blur();
      }
    },
  };
  return (
    <>
      {multiline ? (
        <textarea rows={Math.min(value.split("\n").length, 4)} {...shared} />
      ) : (
        <input type="text" spellCheck={false} autoComplete="off" list={props.list} {...shared} />
      )}
      {problem !== undefined && (
        <span className="field-problem" id={id} role="alert">
          {problem}
        </span>
      )}
    </>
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
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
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
          閉じる
        </button>
      </div>
      {props.children}
    </dialog>
  );
}

/** 空欄は「指定なし」として扱う */
export const optional = (text: string): string | undefined => (text.trim() === "" ? undefined : text);
