// 開いているファイルの状態。読み込み、編集の履歴、保存、他での変更の検出を受け持つ。
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Change, describeChange, describeImpact, lostByRemoval } from "../core/changes.ts";
import { follow, followAs, startLineage } from "../core/compare/lineage.ts";
import { visible } from "../core/compare/safe-text.ts";
import { chooseDatabase, EditError } from "../core/edit.ts";
import { type History, record, redo, startHistory, undo } from "../core/history.ts";
import { placeAdded } from "../core/layout.ts";
import { type Database, itemsOf, type Model } from "../core/model.ts";
import { addUnchecked, bring, type Remaining, remainingOf, reuse, type Unchecked } from "../core/outside.ts";
import { type Message, message, sentences, type Text } from "../i18n/message.ts";
import {
  ApiError,
  type KeptEdits,
  type Leftover,
  type OpenedFile,
  onEnter,
  openModel,
  type Progress,
  recallPlace,
  rememberPlace,
  saveModel,
} from "./api.ts";
import { discardDrafts, draftsNow, hasTypedSince } from "./drafts.ts";
import { keepingFocus } from "./hands.ts";
import { changeFor, keepRecord, restoreRecord, type Step } from "./record-change.ts";
import { hasChanged, type Seen, seenIn } from "./seen.ts";
import { nameTab, urlOf } from "./tabs.ts";
import { reasonOf } from "./text.tsx";
import { findLeft, Keeper, waitLeft } from "./unsaved.ts";
import { firstRejected, hasUnsettled, onceSettled } from "./unsettled.ts";
import { changesNothing, useOutside } from "./useOutside.ts";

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
  /** 「確認した」を押した回数。前の回の、確認していない変更の記録は使わない */
  checks: number;
  /** 最後にほかの変更を反映したときの内容 */
  arrived?: Model;
  /** 空の図に、ほかで作られたファイルか、残っていた編集を出した */
  appeared?: true;
}

export interface Notice {
  text: Text;
  error: boolean;
  /** 「元に戻す」のボタンを付ける。次の編集をすると消える */
  undoable?: boolean;
  /** 長い文なので、長めに出す */
  long?: boolean;
  /** 断られた文字が残っていることの知らせなら、その欄。文字がなくなったら、知らせも消す */
  field?: HTMLElement;
}

/** 編集を適用する。断られたら理由を通知し、false を返す。group が同じ編集が続くと、1 回で戻せる */
export type Apply = (change: (model: Model) => Model, group?: string, taken?: Taken) => boolean;
/** 編集を適用する。断られたら理由を返す。理由を入力欄のそばに出すときに使う */
export type Attempt = (change: (model: Model) => Model, group?: string, taken?: Taken) => Text | undefined;
/** 取り込みか取り入れの分を、取り込めなかった定義の記録に当てるために覚える。図に出す前に呼ぶ */
export type Taken = (step: Omit<Step, "found">) => void;
/** 削除を適用する。ほかのものも一緒に消えたら、done に続けて知らせる */
export type Remove = (done: Message, change: (model: Model) => Model) => void;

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
  | { type: "saved"; model: Model; revision: string }
  | { type: "outside"; saved: Model; present: Model; file: Model; revision: string | null }
  | { type: "checked" };

/** ほかの変更を続けて反映したときの、編集のまとまり。間に人の編集がなければ、まとめて 1 回で戻る */
const OUTSIDE = "outside";

/**
 * 確認していない変更の、モデルごとの記録。履歴のどこへ移っても、その時点で確認していないものが分かる。
 * 人の編集は記録を引き継ぐので、編集しても保存しても、確認したことにはならない
 */
const uncheckedOf = new WeakMap<
  Model,
  { checks: number; unchecked: Unchecked; remaining?: { value: Remaining | undefined } }
>();

/** 今の内容に残っている、確認していない変更 */
function uncheckedIn(doc: Doc): Remaining | undefined {
  const found = uncheckedOf.get(doc.history.present);
  if (!found || found.checks !== doc.checks) return undefined;
  // 1 回の編集で何度もたずねる。モデルごとの記録なので、答えは変わらない
  found.remaining ??= { value: remainingOf(found.unchecked, doc.history.present) };
  return found.remaining.value;
}

function reduce(doc: Doc | undefined, action: Action): Doc | undefined {
  if (action.type === "open") return action.doc;
  if (!doc) return doc;
  switch (action.type) {
    case "edit": {
      if (action.model === doc.history.present) return doc;
      keepRecord(doc.history.present, action.model);
      const unchecked = uncheckedIn(doc)?.left;
      if (unchecked) uncheckedOf.set(action.model, { checks: doc.checks, unchecked });
      return {
        ...doc,
        history: record(doc.history, action.model, action.group !== undefined && action.group === doc.group),
        group: action.group,
      };
    }
    case "undo":
      return { ...doc, history: undo(doc.history), group: undefined };
    case "redo":
      return { ...doc, history: redo(doc.history), group: undefined };
    case "saved":
      return { ...doc, saved: action.model, revision: action.revision, group: undefined };
    case "outside": {
      const { saved, present, file, revision } = action;
      const before = doc.history.present;
      if (present === before) return { ...doc, saved, revision };
      const unchecked = addUnchecked(uncheckedIn(doc)?.left, before, present, file);
      uncheckedOf.set(present, { checks: doc.checks, unchecked });
      return {
        ...doc,
        saved,
        revision,
        history: record(doc.history, present, doc.group === OUTSIDE),
        group: OUTSIDE,
        arrived: present,
      };
    }
    case "checked":
      return { ...doc, checks: doc.checks + 1, group: undefined };
  }
}

export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLInputElement ||
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement;

/** changed は、ほかで変わっていたので保存しなかったとき */
export type Saved = "saved" | "changed" | "failed";

/** 1 回の編集でまとめて取り入れたあとのモデルと、その名前。元に戻したときとやり直したときに出す */
const names = new WeakMap<Model, Message>();
/** ほかの変更を反映したあとのモデルと、そのときのファイルの内容。元に戻しても、ファイルは変わらないことを伝える */
const brought = new WeakMap<Model, Model>();

const goneError = (file: OpenedFile) => new ApiError(404, message("file.gone", { file: file.fileName }));

function docOf(file: OpenedFile): Doc {
  const model = startLineage(placeAdded(file.model));
  return {
    id: file.id,
    place: file.place,
    folder: file.folder,
    fileName: file.fileName,
    revision: file.revision,
    opened: model,
    saved: model,
    history: startHistory(model),
    undecided: file.undecided,
    checks: 0,
  };
}

/** base の版のファイルにだけ上書きし、新しい版を返す。ほかで変わっていたら、書かずに undefined を返す */
const saveOver = (
  target: Doc,
  model: Model,
  base: string | null,
  progress: Progress,
): Promise<Awaited<ReturnType<typeof saveModel>> | undefined> =>
  saveModel(target, model, base, progress, changeFor(target.saved, model)).catch((e) => {
    if (e instanceof ApiError && e.status === 409) return undefined;
    throw e;
  });

type Readable = Exclude<KeptEdits, { problem: unknown }>;
/** 残っていた編集を、保存していない編集として出す。もとの版も引き継ぐので、ほかの変更は、保存するときに見分けられる */
function docFrom(doc: Doc, kept: Readable): Doc {
  const saved = startLineage(placeAdded(kept.base.model));
  const { renamed = [], set } = kept.notImported ?? {};
  const same = reuse(saved, placeAdded(kept.model));
  // 取り込めなかった定義だけが変わったときも、保存していない編集として出す
  const present = followAs(saved, set && same === saved ? { ...saved } : same, renamed);
  restoreRecord(saved, present, set);
  const { revision } = kept.base;
  const restored = {
    ...doc,
    revision,
    opened: saved,
    saved,
    history: startHistory(present),
    undecided: false,
  };
  // 空の図に出すので、見える位置へ動かす
  return itemsOf(doc.history.present).length === 0 ? { ...restored, appeared: true } : restored;
}

/** 残っている編集を調べるのに、開くのを待たせてよい長さ(ミリ秒)。過ぎたら、先に図を出す */
const PATIENCE = 1000;

/** 反映を選んだのに読めなかった理由に、次にすることを添える。保存するものはない */
function explainUnread(e: unknown): Text {
  const code = e instanceof ApiError ? e.code : undefined;
  const { port } = location;
  if (code === "token") return message("outside.restarted");
  if (code === "place") return message("outside.notAllowed", { port });
  if (e instanceof ApiError && e.status === 0) return message("outside.offline", { port });
  return reasonOf(e);
}

/** 保存できなかった理由に、次にすることを添える。編集はタブに残っている */
function explain(e: unknown): Text {
  const code = e instanceof ApiError ? e.code : undefined;
  const { port } = location;
  if (code === "token") return message("file.restarted");
  if (code === "place") return message("file.outside", { port });
  // つながらないと、別名で保存も同じ理由で失敗する
  if (e instanceof ApiError && e.status === 0) return message("file.offline", { port });
  return sentences(reasonOf(e), message("file.editsRemain"));
}

export function useDocument(id: string) {
  const [doc, dispatchRaw] = useReducer(reduce, undefined);
  const [openError, setOpenError] = useState<ApiError>();
  const [notice, setNotice] = useState<Notice>();
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 前に保存しないまま閉じた編集。尋ね終わるまで、図の編集は始まらない。gone は、ファイルが見つからないとき */
  const [leftovers, setLeftovers] = useState<{ edits: readonly Leftover[]; gone?: ApiError }>();
  /** 保存していない編集の控えを残せない理由。閉じたら、残せるまでは出さない */
  const [unkept, setUnkept] = useState<{ reason: Text; closed: boolean }>();
  const [keeper] = useState(() => {
    const open = (reason: Text) => ({ reason, closed: false });
    return new Keeper((reason) =>
      setUnkept((now) => (reason === undefined ? undefined : now?.closed ? now : open(reason))),
    );
  });

  // 1 回の操作で編集が続けて起きても取りこぼさないよう、最新の状態を同期して持つ
  const latest = useRef<Doc | undefined>(undefined);
  const dispatch = useCallback(
    (action: Action) => {
      latest.current = reduce(latest.current, action);
      dispatchRaw(action);
      keeper.see(latest.current);
    },
    [keeper],
  );

  /** 残っている編集を調べたか。開き直すときは、もう尋ねない */
  const asked = useRef(false);
  /** 残っている編集を調べ、あれば尋ねる。編集を始めていたら、次に開いたときに尋ねる */
  const lookForLeft = useCallback(
    async (file: OpenedFile): Promise<readonly Leftover[]> => {
      const gone = file.gone ? { gone: goneError(file) } : {};
      const ask = (edits: readonly Leftover[]) => {
        const now = latest.current;
        if (edits.length === 0 || (now && now.history.present !== now.saved) || hasUnsettled()) return;
        setLeftovers((before) => before ?? { edits, ...gone });
      };
      const finding = findLeft(file).then(
        async (found) => {
          keeper.enable(found.enabled);
          // ファイルがなければ、先に出す図もないので、前のタブが消えるのも待つ
          if (file.gone) return [...found.left, ...(await waitLeft(found.held))];
          if (found.held.length > 0) void waitLeft(found.held).then(ask);
          return found.left;
        },
        () => {
          // 残せるかどうかは、初めて送ったときに分かる
          keeper.enable(true);
          return [];
        },
      );
      if (file.gone) {
        const left = await finding;
        if (left.length > 0) setLeftovers({ edits: left, ...gone });
        return left;
      }
      const late = new Promise<undefined>((done) => setTimeout(done, PATIENCE));
      const left = await Promise.race([finding, late]);
      if (!left) void finding.then(ask);
      else if (left.length > 0) setLeftovers({ edits: left, ...gone });
      return left ?? [];
    },
    [keeper],
  );

  /** 開き直しているところか */
  const opening = useRef(false);
  /**
   * 開くか、開き直す。保存していない編集があって読めなければ、捨てずに false を返す。
   * 待つ間に編集したか、保存を終えたときも、そのまま残して false を返す
   */
  const open = useCallback(async (): Promise<boolean> => {
    setNotice(undefined);
    const before = seenIn(latest.current);
    const typed = draftsNow();
    opening.current = true;
    try {
      const file = await openModel({ id, place: recallPlace(id) }, false);
      const left = asked.current ? [] : await lookForLeft(file);
      if (file.gone && left.length === 0) throw goneError(file);
      asked.current = true;
      const isEdited = hasChanged(before, seenIn(latest.current), "revision", "content");
      if (isEdited || hasTypedSince(typed)) return false;
      // 同じファイルの番号は 1 つ。違う番号で開いたら、URL も合わせる
      history.replaceState(null, "", urlOf(file.id));
      nameTab(file.id);
      rememberPlace(file);
      const doc = docOf(file);
      setOpenError(undefined);
      setConflict(false);
      // 編集欄は開いたまま新しい内容になるので、捨てると選んだ文字が残らないようにする
      discardDrafts();
      dispatch({ type: "open", doc });
    } catch (e) {
      const now = latest.current;
      if (now && (now.history.present !== now.saved || hasUnsettled())) {
        setNotice({ text: sentences(message("open.failed"), explain(e)), error: true });
        return false;
      }
      setConflict(false);
      dispatch({ type: "open", doc: undefined });
      setOpenError(e as ApiError);
    } finally {
      opening.current = false;
    }
    return true;
  }, [dispatch, id, lookForLeft]);

  useEffect(() => {
    void open();
    // 新しい URL を貼られたとき、開けていなければ開く。開いていれば、編集をそのまま残す
    return onEnter(() => {
      if (!latest.current) void open();
    });
  }, [open]);

  /** 残っていた編集を図に出す。ファイルは変わらない。戻せなければ、何も変えずに投げる */
  const restore = useCallback(
    async (edit: string, kept: Readable) => {
      const doc = latest.current;
      if (!doc) return;
      const restored = docFrom(doc, kept);
      const typed = draftsNow();
      // 待つ間に編集したら、置き換えない。残っている編集は、次に開いたときに、また尋ねる
      const isStill = () => latest.current === doc && !hasTypedSince(typed);
      opening.current = true;
      let isTaken: boolean;
      try {
        isTaken = await keeper.take(edit, kept.version, restored, isStill);
      } finally {
        opening.current = false;
      }
      setLeftovers(undefined);
      if (!isTaken) return;
      discardDrafts();
      dispatch({ type: "open", doc: restored });
      setNotice({ text: message("unsaved.restored"), error: false });
    },
    [dispatch, keeper],
  );
  /** 尋ね終わった。残りは、次に開いたときに、また尋ねる */
  const doneAsking = useCallback(() => {
    if (leftovers?.gone) {
      dispatch({ type: "open", doc: undefined });
      setOpenError(leftovers.gone);
    }
    setLeftovers(undefined);
  }, [dispatch, leftovers]);
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === "hidden") keeper.hurry();
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [keeper]);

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
    (change, group, taken) => {
      const present = latest.current?.history.present;
      if (!present) return message("file.notOpen");
      try {
        const next = follow(present, change);
        if (next !== present) taken?.({ saved: (latest.current as Doc).saved, present, next });
        dispatch({ type: "edit", model: next, group });
        const impact = describeImpact(present, next);
        if (impact !== undefined) setNotice({ text: impact, error: false, undoable: true });
        else setNotice((n) => (n?.error || n?.undoable ? undefined : n));
        return undefined;
      } catch (e) {
        if (!(e instanceof EditError)) throw e;
        return e.text;
      }
    },
    [dispatch],
  );

  /**
   * 比べて選んだ違いを、1 回の編集で取り入れ、変わったところを返す。断られたら、何も変えずに理由を返す。
   * name は、元に戻したときに出す、したことの名前。done は、終わったという知らせ
   */
  const adopt = useCallback(
    (
      name: Message,
      done: Message,
      change: (model: Model) => Model,
      taken?: Taken,
    ): Change | { refused: Text } => {
      const present = latest.current?.history.present;
      if (!present) return { refused: message("file.notOpen") };
      try {
        const next = follow(present, change);
        names.set(next, name);
        if (next !== present) taken?.({ saved: (latest.current as Doc).saved, present, next });
        dispatch({ type: "edit", model: next });
        setNotice({ text: done, error: false, undoable: true });
        return describeChange(present, next, false);
      } catch (e) {
        if (!(e instanceof EditError)) throw e;
        return { refused: e.text };
      }
    },
    [dispatch],
  );

  const apply: Apply = useCallback(
    (change, group, taken) => {
      const problem = attempt(change, group, taken);
      if (problem !== undefined) setNotice({ text: problem, error: true });
      return problem === undefined;
    },
    [attempt],
  );

  const remove: Remove = useCallback(
    (done, change) => {
      const before = latest.current?.history.present;
      if (!before || !apply(change)) return;
      const after = latest.current?.history.present ?? before;
      const lost = lostByRemoval(before, after);
      const impact = describeImpact(before, after);
      if (lost || impact) {
        const more = [lost === undefined ? undefined : message("file.alsoLost", { what: lost }), impact];
        setNotice({
          text: sentences(done, ...more.filter((x) => x !== undefined)),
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
      const what = names.get(type === "undo" ? before : after) ?? change.text;
      const done = message(type === "undo" ? "file.undone" : "file.redone", { what });
      const { saved } = latest.current as Doc;
      if (type === "undo" && brought.get(before) === saved)
        setNotice({ text: sentences(done, message("outside.undone")), error: false, long: true });
      else setNotice({ text: done, error: false });
      return change;
    },
    [dispatch],
  );

  /** 見えている値と違うものを保存しないよう、断られた値があれば、その欄に戻って直してもらう */
  const refuseRejected = useCallback((): boolean => {
    const rejected = firstRejected();
    if (!rejected) return false;
    // 衝突の画面を閉じてからでないと、後ろの欄にフォーカスを移せない
    flushSync(() => setConflict(false));
    rejected.field.focus();
    setNotice({
      text: message("file.notSaved", { reason: rejected.reason }),
      error: true,
      field: rejected.field,
    });
    return true;
  }, []);

  const busy = useRef(false);
  const { outside, accept, tellUndone } = useOutside(
    latest,
    // 開き直しを待つ間に反映すると、利用者が編集したのと見分けられず、開き直しをやめてしまう
    useCallback(() => busy.current || opening.current, []),
    useCallback(
      (file) => {
        const doc = latest.current;
        if (!doc) return;
        if (doc.revision === null) {
          dispatch({ type: "open", doc: { ...docOf(file), appeared: true } });
          setNotice({ text: message("outside.appeared"), error: false });
          return;
        }
        const before = doc.history.present;
        const next = bring(doc.saved, before, file.model);
        // 改名しても同じものだと分かるように付けた番号を、同じ名前のものに引き継ぐ
        const saved = next.saved === doc.saved ? doc.saved : follow(before, () => next.saved);
        const present = next.present === before ? before : follow(saved, () => next.present);
        keepRecord(doc.saved, saved);
        keepRecord(before, present);
        if (present !== before) {
          names.set(present, message("outside.name"));
          brought.set(present, saved);
        }
        keepingFocus(() =>
          dispatch({ type: "outside", saved, present, file: file.model, revision: file.revision }),
        );
      },
      [dispatch],
    ),
    useCallback(
      (e) => setNotice({ text: sentences(message("open.failed"), explainUnread(e)), error: true }),
      [],
    ),
  );

  const save = useCallback(
    async (over?: { seen: Seen | undefined }): Promise<Saved> => {
      // 入力中の内容を確定させてから、最新のモデルを保存する
      const field = document.activeElement;
      if (isTyping(field)) {
        // 打ちかけの文字を確定し、続けて入力できるようフォーカスは戻す。断られたことは描き直すと分かるので、すぐに描く
        flushSync(() => (field as HTMLElement).blur());
        (field as HTMLElement).focus();
      }
      const current = latest.current;
      if (!current || busy.current) return "failed";
      if (refuseRejected()) return "failed";
      busy.current = true;
      setSaving(true);
      try {
        // 上書きは、利用者が違いを見た版にだけ行う
        const seen = over ? over.seen : seenIn(current);
        if (!seen) {
          // 読めなくて、違いを出せなかったファイル。今は読めるなら、上書きせずに、違いを見てもらう
          await openModel(current);
          return "changed";
        }
        const model = current.history.present;
        const { progress } = keeper;
        const first = await saveOver(current, model, seen.revision, progress);
        // 一覧を見て上書きを選んだときは、見せていない版には書かない
        const file = first || over ? undefined : await openModel(current).catch(() => undefined);
        const now = latest.current;
        // 書き方だけが変わっていて、失われるものがなければ、その版に合わせて 1 回だけ保存し直す。
        // また変わっていれば断られるので、ほかの変更を上書きすることはない
        const isHarmless =
          file &&
          now?.history.present === model &&
          now.revision === current.revision &&
          changesNothing(now, file);
        const second = isHarmless ? await saveOver(current, model, file.revision, progress) : undefined;
        const written = first ?? second;
        if (!written) {
          const latestFile = isHarmless ? await openModel(current).catch(() => undefined) : file;
          // 保存するものがなく、やり直せる編集を守っているだけなら、どちらを残すかは尋ねない
          if (!latestFile || !tellUndone(latestFile)) setConflict(true);
          return "changed";
        }
        dispatch({ type: "saved", model, revision: written.revision });
        setConflict(false);
        if (written.recordUnread) setNotice({ text: message("file.savedNoRecord"), error: true });
        else setNotice({ text: message("file.saved"), error: false });
        return "saved";
      } catch (e) {
        setNotice({ text: message("file.saveFailed", { reason: explain(e) }), error: true });
        return "failed";
      } finally {
        busy.current = false;
        setSaving(false);
      }
    },
    [dispatch, keeper, refuseRejected, tellUndone],
  );

  /** 反映していない変更とこちらの編集の違いを見せ、どちらを残すかを選んでもらう */
  const settle = useCallback(() => setConflict(true), []);

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(undefined), notice.undoable || notice.long ? 10_000 : 2500);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!notice?.field) return;
    return onceSettled(notice.field, () => setNotice((now) => (now === notice ? undefined : now)));
  }, [notice]);

  const dirty = doc !== undefined && doc.history.present !== doc.saved;
  const unchecked = useMemo(() => doc && uncheckedIn(doc), [doc]);

  useEffect(() => {
    document.title = doc ? `${dirty ? "● " : ""}${visible(doc.fileName)} - kasasagi` : "kasasagi";
  }, [doc, dirty]);
  useEffect(() => {
    // 打ちかけの文字は、上の表示には出ないが、読み直すと失われる
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty || hasUnsettled()) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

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
    refuseRejected,
    saving,
    dirty,
    notice,
    setNotice,
    conflict,
    outside,
    /** やり直せる編集をあきらめて、ほかの変更を反映する */
    accept: useCallback(() => {
      setNotice(undefined);
      void accept();
    }, [accept]),
    settle,
    /** 反映したほかの変更のうち、まだ確認していないもの。自分の編集だけが残っていれば undefined */
    unchecked,
    /** 今すぐ「元に戻す」と、反映したほかの変更だけが戻るか */
    canUndoOutside: doc?.group === OUTSIDE,
    /** 今の内容を、次に比べるもとにする。モデルもファイルも変わらない */
    check: useCallback(() => dispatch({ type: "checked" }), [dispatch]),
    leftovers,
    restore,
    doneAsking,
    unkept: unkept && !unkept.closed ? unkept.reason : undefined,
    closeUnkept: useCallback(() => setUnkept((now) => now && { ...now, closed: true }), []),
    keepEditing: useCallback(() => setConflict(false), []),
    undo: useCallback(() => travel("undo"), [travel]),
    redo: useCallback(() => travel("redo"), [travel]),
  };
}
