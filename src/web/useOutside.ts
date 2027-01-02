// 開いているファイルがほかで変わったかを繰り返したずね、変わっていれば反映するか、知らせる。
// ファイルの変更の通知は使わない。置き換えて保存されると届かなくなり、コンテナの共有フォルダでも当てにならない。
import { useCallback, useEffect, useRef, useState } from "react";
import { bring, sameDesign } from "../core/outside.ts";
import type { Text } from "../i18n/message.ts";
import { ApiError, loadRevision, type OpenedFile, openModel } from "./api.ts";
import { isDialogOpen, isMidway, watchHands } from "./hands.ts";
import { changeFor } from "./record-change.ts";
import { hasChanged, seenIn } from "./seen.ts";
import type { Doc } from "./useDocument.ts";

/** 反映していない変更。直るか、読み込み直すか、保存すると消える */
export type Outside =
  /** 保存していない編集があるので、反映しない */
  | { kind: "unsaved" }
  /** やり直せる編集がある。反映すると、やり直せなくなる。accepted は、利用者が反映を選び、答えを待っているとき */
  | { kind: "undone"; accepted?: true }
  /** 入力や操作が終わるのを待っている。accepted は、利用者が反映を選んだとき */
  | { kind: "waiting"; accepted?: true }
  /** DB の種類が変わった */
  | { kind: "database" }
  | { kind: "gone" }
  | { kind: "unreadable"; reason: Text; path?: Text; issue?: Text };

/** 答えが返ってから、次にたずねるまで(ミリ秒) */
const EVERY = 1000;
/** 手がふさがっていて待つときに、もう一度確かめるまで */
const SOON = 250;
/** 続けて遅いときに空ける、いちばん長い間 */
const LONGEST = 5000;
/** サーバーにつながらないときに空ける、いちばん長い間 */
const OFFLINE = 10_000;
/** 読めないかなくなった状態が、これより長く続いたら知らせる。書きかけや、消してからの作り直しでは知らせない */
const SETTLED = 900;

type Found = { file: OpenedFile } | { problem: Outside };

const unreadable = (e: ApiError): Found => {
  const [issue] = e.issues;
  const reason = e.text;
  return {
    problem: issue
      ? { kind: "unreadable", reason, path: issue.path, issue: issue.message }
      : { kind: "unreadable", reason },
  };
};
/** ファイルの中身や権限のせいで読めないとき。サーバーにつながらないときなどは、そのまま投げる */
const orUnreadable = (e: unknown): Found => {
  // 起動し直したあとに開けなくなった場所(code が place)は、ファイルの変更ではない
  if (e instanceof ApiError && e.status === 422 && e.code === undefined) return unreadable(e);
  throw e;
};

type Reason = "unsaved" | "database" | "undone" | undefined;
/** 前に決めた理由。同じ内容の間は、たずねるたびに比べ直さない。1,000 テーブルでは、1 回に 0.1 秒ほどかかる */
const decided = new WeakMap<OpenedFile, { doc: Doc; reason: Reason }>();

/** 読めた内容を、すぐには反映しない理由。反映してよければ undefined */
function reasonToHold(doc: Doc, file: OpenedFile): Reason {
  const known = decided.get(file);
  const isSame =
    known !== undefined &&
    known.doc.saved === doc.saved &&
    known.doc.revision === doc.revision &&
    known.doc.history === doc.history;
  if (isSame) return known.reason;
  const reason = findReason(doc, file);
  decided.set(file, { doc, reason });
  return reason;
}

function findReason({ saved, history, revision }: Doc, file: OpenedFile): Reason {
  // まだないファイルを開いていて、何も編集していなければ、できたファイルをそのまま開く
  const isNew = revision === null;
  // 取り込めなかった定義だけが変わった取り込みも、反映すると失われる
  const isEdited = () => !sameDesign(saved, history.present) || changeFor(saved, history.present)?.set;
  if (history.present !== saved && (isNew || isEdited())) return "unsaved";
  if (!isNew && file.model.database !== saved.database) return "database";
  if (history.future.length === 0) return undefined;
  // 書き方だけが変わったときなど、図が変わらなければ、反映してもやり直せる
  const isSame = !isNew && bring(saved, history.present, file.model).present === history.present;
  return isSame ? undefined : "undone";
}

/** 書き方だけが変わったときなど、反映しても図が変わらず、利用者の編集も失われないか */
export const changesNothing = (doc: Doc, file: OpenedFile): boolean =>
  doc.revision !== null &&
  file.revision !== null &&
  reasonToHold(doc, file) === undefined &&
  bring(doc.saved, doc.history.present, file.model).present === doc.history.present;

/** 反映すると、入力や操作の途中のものが失われるか */
const isOccupied = (doc: Doc) => isMidway() || (!doc.undecided && isDialogOpen());

export function useOutside(
  latest: { readonly current: Doc | undefined },
  /** 保存しているか、開き直しているところか。終わると版が変わるので、その間は反映しない */
  isBusy: () => boolean,
  /** 読めた内容を反映する */
  onChange: (file: OpenedFile) => void,
  /** 利用者が反映を選んだのに、ファイルを読めなかった */
  onFail: (e: unknown) => void,
) {
  /** base は、画面の内容の元になった版。保存か読み込み直しで変われば、知らせも古くなる */
  const [told, setTold] = useState<{ base: string | null; outside: Outside }>();
  /** 利用者が反映を選んだときの、版とやり直しの先。どちらかが変わったら、選び直してもらう */
  const accepted = useRef<{ base: string | null; future: Doc["history"]["future"] }>(undefined);
  const askNow = useRef<() => void>(undefined);
  /** たずねるほかに、知らせを出した回数。それより前にたずねた答えで、知らせを消さない */
  const tellings = useRef(0);
  const change = useRef(onChange);
  change.current = onChange;
  const fail = useRef(onFail);
  fail.current = onFail;

  const isAccepted = useCallback(
    ({ revision, history }: Doc) =>
      accepted.current?.base === revision && accepted.current.future === history.future,
    [],
  );
  /** やり直せる編集があることを、次にたずねるのを待たずに知らせる */
  const tell = useCallback(
    (doc: Doc) => {
      const outside: Outside = !isAccepted(doc)
        ? { kind: "undone" }
        : isOccupied(doc)
          ? { kind: "waiting", accepted: true }
          : { kind: "undone", accepted: true };
      tellings.current++;
      setTold({ base: doc.revision, outside });
    },
    [isAccepted],
  );

  /** 反映を選ばれて、読みに行っている数 */
  const reading = useRef(0);
  /**
   * 利用者が反映を選んだので、裏でたずねるのと違い、保存と同じように読みに行く。だめなら、選んだことを取り消し、
   * 理由を伝えて、選び直せるようにする。その間にやり直しの先が変わっていたら、もう伝えない
   */
  const readChosen = useCallback(
    async (doc: Doc): Promise<boolean> => {
      reading.current++;
      try {
        await openModel(doc).catch(orUnreadable);
        return true;
      } catch (e) {
        const now = latest.current;
        if (now?.revision !== doc.revision || now.history.future !== doc.history.future) return false;
        if (isAccepted(now)) {
          accepted.current = undefined;
          tell(now);
        }
        fail.current(e);
        return false;
      } finally {
        reading.current--;
      }
    },
    [latest, tell, isAccepted],
  );

  useEffect(() => {
    let stopped = false;
    let asking = false;
    let failures = 0;
    /** 前の答えにかかった時間 */
    let slow = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** 最後に読んだ中身。版が同じ間は、読み直さない */
    let read: { revision: string; found: Found } | undefined;
    let troubled: number | undefined;
    let waiting: number | undefined;

    /** 裏でたずねて、答えを得られなかった。反映を選ばれていたら、黙って待ち続けない */
    const unanswered = () => {
      const doc = latest.current;
      if (doc && isAccepted(doc) && reading.current === 0) void readChosen(doc);
    };

    /** 次にたずねるまでの長さを返す */
    const look = async (): Promise<number> => {
      const before = latest.current;
      if (!before || isBusy()) return SOON;
      /** 答えを待つ間に、保存か読み込み直しをしていたら、その答えは古い */
      const told = tellings.current;
      const isStale = () =>
        hasChanged(seenIn(before), seenIn(latest.current), "revision") ||
        isBusy() ||
        told !== tellings.current;
      const show = (outside: Outside | undefined) => {
        const next = outside && { base: before.revision, outside };
        // 同じ知らせのままなら、描き直さない
        setTold((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      };

      const began = performance.now();
      const answer = await loadRevision(before).catch(orUnreadable);
      if (!answer) {
        unanswered();
        return EVERY;
      }
      const took = performance.now() - began;
      // 一瞬だけ重くなったときに、反映を遅らせない。大きなファイルや遅いディスクでは、続けて遅くなる
      const next = Math.min(LONGEST, Math.max(EVERY, Math.min(took, slow) * 20));
      slow = took;
      if (stopped || isStale()) return SOON;

      let found: Found;
      if (!("revision" in answer)) found = answer;
      else {
        const { revision } = answer;
        if (revision === before.revision) {
          read = troubled = waiting = accepted.current = undefined;
          show(undefined);
          return next;
        }
        if (revision !== null && read?.revision !== revision) {
          read = undefined;
          const opened = await openModel(before).then((file): Found => ({ file }), orUnreadable);
          if (stopped || isStale()) return SOON;
          // たずねたあとに、また変わっていた
          if ("file" in opened && opened.file.revision !== revision) return SOON;
          read = { revision, found: opened };
        }
        found = revision === null || !read ? { problem: { kind: "gone" } } : read.found;
      }

      const now = performance.now();
      if ("problem" in found) {
        waiting = undefined;
        troubled ??= now;
        if (now - troubled >= SETTLED) show(found.problem);
        return next;
      }
      troubled = undefined;

      const { file } = found;
      const doc = latest.current as Doc;
      const reason = reasonToHold(doc, file);
      if (reason !== undefined && !(reason === "undone" && isAccepted(doc))) show({ kind: reason });
      else if (isOccupied(doc)) {
        waiting ??= now;
        // クリックや短い操作のたびに、知らせが出ては消えないようにする
        if (now - waiting >= EVERY)
          show(isAccepted(doc) ? { kind: "waiting", accepted: true } : { kind: "waiting" });
        return SOON;
      } else {
        read = undefined;
        change.current(file);
        show(undefined);
      }
      waiting = undefined;
      return next;
    };

    const again = (wait: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => void ask(), wait);
    };
    const ask = async () => {
      // 隠れている間は、見えるようになったときに続ける
      if (stopped || asking || document.visibilityState === "hidden") return;
      asking = true;
      let wait: number;
      try {
        wait = await look();
        failures = 0;
      } catch {
        // サーバーが止まっている、起動し直されたなど。理由は、保存するか、反映を選んだときに伝える
        unanswered();
        wait = Math.min(OFFLINE, EVERY * 2 ** ++failures);
      }
      asking = false;
      if (!stopped) again(wait);
    };
    const appear = () => {
      if (document.visibilityState !== "hidden") again(0);
    };
    askNow.current = () => again(0);
    const unwatch = watchHands();
    document.addEventListener("visibilitychange", appear);
    again(EVERY);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", appear);
      unwatch();
    };
  }, [latest, isBusy, isAccepted, readChosen]);

  return {
    outside: told?.base === latest.current?.revision ? told?.outside : undefined,
    /** やり直せる編集をあきらめて、反映する */
    accept: useCallback(async () => {
      const doc = latest.current;
      if (!doc) return;
      // 押す直前に打ちかけの文字が確定して編集になっていたら、やり直しの先はもうない。たずねて、知らせを改める
      if (doc.history.future.length > 0) {
        accepted.current = { base: doc.revision, future: doc.history.future };
        tell(doc);
      }
      askNow.current?.();
      if (await readChosen(doc)) askNow.current?.();
    }, [latest, tell, readChosen]),
    /**
     * ほかで変わっていて保存を断られたとき、file を反映しない理由がやり直せる編集だけで、保存するものもなければ、
     * そのことを知らせて true を返す
     */
    tellUndone: useCallback(
      (file: OpenedFile): boolean => {
        const doc = latest.current;
        // まだ保存していない新しいファイルには、保存するものがある
        if (!doc || doc.revision === null || file.revision === null) return false;
        if (doc.history.present !== doc.saved || file.revision === doc.revision) return false;
        if (reasonToHold(doc, file) !== "undone") return false;
        tell(doc);
        return true;
      },
      [latest, tell],
    ),
  };
}
