// 編集パネルで共通に使う部品。
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

interface TextFieldProps {
  label: string;
  value: string | undefined;
  /** 入力欄を離れたとき、または Enter で呼ぶ。1 文字ごとには呼ばない */
  onCommit(value: string): void;
  placeholder?: string;
  list?: string;
  multiline?: boolean;
  disabled?: boolean;
  /** 追加した直後の欄に使う。仮の値を選んだ状態にして、そのまま打ち替えられるようにする */
  autoFocus?: boolean;
}

/** 確定するまで元の値を変えない入力欄。Esc で入力を取り消す */
export function TextField(props: TextFieldProps) {
  const value = props.value ?? "";
  const [draft, setDraft] = useState<string>();
  const cancelled = useRef(false);
  // 改行を含む値を 1 行の入力欄に入れると改行が消えるので、複数行の欄に切り替える
  const multiline = props.multiline === true || value.includes("\n");

  const shared = {
    "aria-label": props.label,
    value: draft ?? value,
    placeholder: props.placeholder,
    disabled: props.disabled,
    autoFocus: props.autoFocus,
    onFocus: (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
      if (props.autoFocus) e.currentTarget.select();
    },
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: () => {
      const next = draft;
      setDraft(undefined);
      if (!cancelled.current && next !== undefined && next !== value) props.onCommit(next);
      cancelled.current = false;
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
  if (multiline) return <textarea rows={Math.min(value.split("\n").length, 4)} {...shared} />;
  return <input type="text" spellCheck={false} autoComplete="off" list={props.list} {...shared} />;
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
