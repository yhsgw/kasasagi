// ブラウザの「元に戻す」を、打ちかけの欄の中だけに限る。
//
// ブラウザは、入力の履歴をページ全体で 1 つだけ持つ。そのままでは、打ち終えたほかの欄の
// 表示だけが前の値に戻り、モデルと食い違う。

/** まだ確定していない文字がある入力欄か。確定した欄では、アプリの「元に戻す」を使う */
export function isUnfinished(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return false;
  if (target.type === "checkbox") return false;
  // TextField は確定前の値かどうかを示す。それ以外の欄(検索など)は、空でなければ打ちかけとみなす
  return target.dataset.unfinished === undefined ? target.value !== "" : target.dataset.unfinished === "true";
}

/** 打ちかけでない欄の値が、ブラウザの履歴で書き換わるのを止める */
export function guardNativeUndo(e: InputEvent): void {
  if (!e.inputType.startsWith("history")) return;
  if (e.target !== document.activeElement || !isUnfinished(e.target)) e.preventDefault();
}
