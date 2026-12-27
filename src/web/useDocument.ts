// 開いているファイルの状態。読み込み、編集の履歴、保存、他での変更の検出を受け持つ。
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { type Change, describeChange, describeImpact, lostByRemoval } from "../core/changes.ts";
import { follow, startLineage } from "../core/compare/lineage.ts";
import { visible } from "../core/compare/safe-text.ts";
import { chooseDatabase, EditError } from "../core/edit.ts";
import { type History, record, redo, startHistory, undo } from "../core/history.ts";
import { fillLayout } from "../core/layout.ts";
import type { Database, Model } from "../core/model.ts";
import { ApiError, onEnter, openModel, recallPlace, rememberPlace, saveModel } from "./api.ts";
import { nameTab, urlOf } from "./tabs.ts";

export interface Doc {
  /** サーバーがファイルの場所から決めた番号。開いてから閉じるまで変わらない */
  id: string;
  place: string;
  /** フォルダの場所の、~ を使った短い書き方 */
  folder: string;
  fileName: string;
  revision: string | null;
  /** 開いたときの内容 */
  opened: Model;
  saved: Model;
  history: History<Model>;
  /** 新しいファイルで、DB の種類を選んでいない */
  undecided: boolean;
  /** 直前の編集のまとまり。同じまとまりの編集が続く間は、1 回で戻せるようにまとめる */
  group?: string | undefined;
}

export interface Notice {
  text: string;
  error: boolean;
  /** 「元に戻す」のボタンを付ける。次の編集をすると消える */
  undoable?: boolean;
}

/** 編集を適用する。断られたら理由を通知し、false を返す。group が同じ編集が続くと、1 回で戻せる */
export type Apply = (change: (model: Model) => Model, group?: string) => boolean;
/** 編集を適用する。断られたら理由を返す。理由を入力欄のそばに出すときに使う */
export type Attempt = (change: (model: Model) => Model, group?: string) => string | undefined;
/** 削除を適用する。ほかのものも一緒に消えたら、done の言葉に続けて知らせる */
export type Remove = (what: string, change: (model: Model) => Model, done?: string) => void;

/** 編集欄に渡す操作 */
export interface Editing {
  apply: Apply;
  attempt: Attempt;
  remove: Remove;
}

type Action =
  | { type: "open"; doc: Doc | undefined }
  | { type: "edit"; model: Model; group?: string | undefined }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "saved"; model: Model; revision: string };

function reduce(doc: Doc | undefined, action: Action): Doc | undefined {
  if (action.type === "open") return action.doc;
  if (!doc) return doc;
  switch (action.type) {
    case "edit":
      if (action.model === doc.history.present) return doc;
      return {
        ...doc,
        history: record(doc.history, action.model, action.group !== undefined && action.group === doc.group),
        group: action.group,
      };
    case "undo":
      return { ...doc, history: undo(doc.history), group: undefined };
    case "redo":
      return { ...doc, history: redo(doc.history), group: undefined };
    case "saved":
      return { ...doc, saved: action.model, revision: action.revision, group: undefined };
  }
}

export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLInputElement ||
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement;

/** 断られた値が残っている入力欄 */
const rejectedField = () => document.querySelector<HTMLElement>("[data-rejected]");

/** changed は、ほかで変わっていたので保存しなかったとき */
export type Saved = "saved" | "changed" | "failed";

/** 1 回の編集でまとめて取り入れたあとのモデルと、その名前。元に戻したときとやり直したときに出す */
const names = new WeakMap<Model, string>();

/** 保存できなかった理由に、次にすることを添える。編集はタブに残っている */
function explain(e: Error): string {
  const code = e instanceof ApiError ? e.code : undefined;
  if (code === "token") {
    return "kasasagi が起動し直されています。起動した端末に出ている、#token= の付いた URL を別のタブで開いてから、このタブで、もう一度保存してください。編集は、このタブに残っています";
  }
  if (code === "place") {
    return `今動いている kasasagi では、このモデルの場所を開けません。編集は、このタブに残っています。動いている kasasagi を止め、このモデルかそのフォルダを指定し、--port ${location.port} を付けて起動してから、もう一度保存してください。今開ける場所に「別名で保存」することもできます`;
  }
  // つながらないと、別名で保存も同じ理由で失敗する
  if (e instanceof ApiError && e.status === 0) {
    return `kasasagi につながりません。編集は、このタブに残っています。止まっていたら、このモデルかそのフォルダを指定し、--port ${location.port} を付けて起動し直してください。端末に出た URL を別のタブで開いてから、このタブで、もう一度保存できます`;
  }
  const other =
    "編集は、このタブに残っています。左上のファイル名を押し、「別名で保存」で別の場所に残すこともできます";
  return `${e.message}。${other}`;
}

export function useDocument(id: string) {
  const [doc, dispatchRaw] = useReducer(reduce, undefined);
  const [openError, setOpenError] = useState<ApiError>();
  const [notice, setNotice] = useState<Notice>();
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);

  // 1 回の操作で編集が続けて起きても取りこぼさないよう、最新の状態を同期して持つ
  const latest = useRef<Doc | undefined>(undefined);
  const dispatch = useCallback((action: Action) => {
    latest.current = reduce(latest.current, action);
    dispatchRaw(action);
  }, []);

  const open = useCallback(async () => {
    setConflict(false);
    setNotice(undefined);
    try {
      const file = await openModel({ id, place: recallPlace(id) }, false);
      if (file.gone) throw new ApiError(404, `ファイルがなくなっています: ${file.fileName}`);
      // 同じファイルの番号は 1 つ。違う番号で開いたら、URL も合わせる
      history.replaceState(null, "", urlOf(file.id));
      nameTab(file.id);
      rememberPlace(file);
      const model = startLineage(fillLayout(file.model));
      setOpenError(undefined);
      dispatch({
        type: "open",
        doc: {
          id: file.id,
          place: file.place,
          folder: file.folder,
          fileName: file.fileName,
          revision: file.revision,
          opened: model,
          saved: model,
          history: startHistory(model),
          undecided: file.undecided,
        },
      });
    } catch (e) {
      dispatch({ type: "open", doc: undefined });
      setOpenError(e as ApiError);
    }
  }, [dispatch, id]);

  useEffect(() => {
    void open();
    // 新しい URL を貼られたとき、開けていなければ開く。開いていれば、編集をそのまま残す
    return onEnter(() => {
      if (!latest.current) void open();
    });
  }, [open]);

  /** 新しいファイルの DB の種類を決める。編集ではないので、元に戻す対象にしない */
  const decide = useCallback(
    (database: Database) => {
      const doc = latest.current;
      if (!doc?.undecided) return;
      const model = startLineage(chooseDatabase(doc.history.present, database));
      dispatch({
        type: "open",
        doc: { ...doc, opened: model, saved: model, history: startHistory(model), undecided: false },
      });
    },
    [dispatch],
  );

  const attempt: Attempt = useCallback(
    (change, group) => {
      const present = latest.current?.history.present;
      if (!present) return "ファイルが開かれていません";
      try {
        const next = follow(present, change);
        dispatch({ type: "edit", model: next, group });
        const impact = describeImpact(present, next);
        if (impact !== undefined) setNotice({ text: impact, error: false, undoable: true });
        else setNotice((n) => (n?.error || n?.undoable ? undefined : n));
        return undefined;
      } catch (e) {
        if (!(e instanceof EditError)) throw e;
        return e.message;
      }
    },
    [dispatch],
  );

  /** 比べて選んだ違いを、1 回の編集で取り入れ、変わったところを返す。断られたら、何も変えずに理由を返す */
  const adopt = useCallback(
    (name: string, change: (model: Model) => Model): Change | string => {
      const present = latest.current?.history.present;
      if (!present) return "ファイルが開かれていません";
      try {
        const next = follow(present, change);
        names.set(next, name);
        dispatch({ type: "edit", model: next });
        setNotice({ text: `${name}ました。まだ保存していません`, error: false, undoable: true });
        return describeChange(present, next, false);
      } catch (e) {
        if (!(e instanceof EditError)) throw e;
        return e.message;
      }
    },
    [dispatch],
  );

  const apply: Apply = useCallback(
    (change, group) => {
      const problem = attempt(change, group);
      if (problem !== undefined) setNotice({ text: problem, error: true });
      return problem === undefined;
    },
    [attempt],
  );

  const remove: Remove = useCallback(
    (what, change, done = "を削除しました") => {
      const before = latest.current?.history.present;
      if (!before || !apply(change)) return;
      const after = latest.current?.history.present ?? before;
      const lost = lostByRemoval(before, after);
      const impact = describeImpact(before, after);
      if (lost || impact) {
        const and = [`${what} ${done}`, lost && `${lost}も消えました`, impact];
        setNotice({
          text: and.filter(Boolean).join("。"),
          error: false,
          undoable: true,
        });
      }
    },
    [apply],
  );

  /** 元に戻すか、やり直す。変わったところを知らせ、呼んだ側が見せられるように返す */
  const travel = useCallback(
    (type: "undo" | "redo"): Change | undefined => {
      const before = latest.current?.history.present;
      dispatch({ type });
      const after = latest.current?.history.present;
      if (!before || !after || before === after) return undefined;
      const change = describeChange(before, after, type === "undo");
      const done = type === "undo" ? "元に戻しました" : "やり直しました";
      const text = names.get(type === "undo" ? before : after) ?? change.text;
      setNotice({ text: `${done}: ${text}`, error: false });
      return change;
    },
    [dispatch],
  );

  const busy = useRef(false);
  const save = useCallback(
    async (over?: { seen: string | null | undefined }): Promise<Saved> => {
      // 入力中の内容を確定させてから、最新のモデルを保存する
      const field = document.activeElement;
      if (isTyping(field)) {
        // 打ちかけの文字を確定し、続けて入力できるようフォーカスは戻す
        (field as HTMLElement).blur();
        (field as HTMLElement).focus();
      }
      const current = latest.current;
      if (!current || busy.current) return "failed";
      // 見えている値と違うものを保存しないよう、断られた値を先に直してもらう
      const rejected = rejectedField();
      if (rejected) {
        rejected.focus();
        setNotice({ text: `保存していません。${rejected.dataset.rejected}`, error: true });
        return "failed";
      }
      busy.current = true;
      setSaving(true);
      try {
        // 上書きは、利用者が違いを見た版にだけ行う。違いを出せなかったときは、今の版を取り直す
        const base = !over
          ? current.revision
          : over.seen !== undefined
            ? over.seen
            : (await openModel(current)).revision;
        const model = current.history.present;
        const { revision } = await saveModel(current, model, base);
        dispatch({ type: "saved", model, revision });
        setConflict(false);
        setNotice({ text: "保存しました", error: false });
        return "saved";
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          setConflict(true);
          return "changed";
        }
        setNotice({ text: `保存できませんでした: ${explain(e as Error)}`, error: true });
        return "failed";
      } finally {
        busy.current = false;
        setSaving(false);
      }
    },
    [dispatch],
  );

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(undefined), notice.undoable ? 10_000 : 2500);
    return () => clearTimeout(timer);
  }, [notice]);

  const dirty = doc !== undefined && doc.history.present !== doc.saved;

  useEffect(() => {
    document.title = doc ? `${dirty ? "● " : ""}${visible(doc.fileName)} - kasasagi` : "kasasagi";
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [doc, dirty]);

  return {
    doc,
    openError,
    open,
    decide,
    apply,
    attempt,
    adopt,
    remove,
    save,
    saving,
    dirty,
    notice,
    setNotice,
    conflict,
    keepEditing: useCallback(() => setConflict(false), []),
    undo: useCallback(() => travel("undo"), [travel]),
    redo: useCallback(() => travel("redo"), [travel]),
  };
}
