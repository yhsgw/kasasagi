// 開いているファイルがほかで変わったかを繰り返したずね、変わっていれば反映するか、知らせる。
// ファイルの変更の通知は使わない。置き換えて保存されると届かなくなり、コンテナの共有フォルダでも当てにならない。
import { useEffect, useRef, useState } from "react";
import { sameDesign } from "../core/outside.ts";
import type { Text } from "../i18n/message.ts";
import { ApiError, loadRevision, type OpenedFile, openModel } from "./api.ts";
import { isDialogOpen, isMidway, watchHands } from "./hands.ts";
import { hasChanged, seenIn } from "./seen.ts";
import type { Doc } from "./useDocument.ts";

/** 反映していない変更。直るか、読み込み直すか、保存すると消える */
export type Outside =
  /** 保存していない編集があるので、反映しない */
  | { kind: "unsaved" }
  /** 入力や操作が終わるのを待っている */
  | { kind: "waiting" }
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

export function useOutside(
  latest: { readonly current: Doc | undefined },
  /** 保存しているか、開き直しているところか。終わると版が変わるので、その間は反映しない */
  isBusy: () => boolean,
  /** 読めた内容を反映する */
  onChange: (file: OpenedFile) => void,
) {
  /** base は、画面の内容の元になった版。保存か読み込み直しで変われば、知らせも古くなる */
  const [told, setTold] = useState<{ base: string | null; outside: Outside }>();
  const change = useRef(onChange);
  change.current = onChange;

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

    /** 次にたずねるまでの長さを返す */
    const look = async (): Promise<number> => {
      const before = latest.current;
      if (!before || isBusy()) return SOON;
      /** 答えを待つ間に、保存か読み込み直しをしていたら、その答えは古い */
      const isStale = () => hasChanged(seenIn(before), seenIn(latest.current), "revision") || isBusy();
      const show = (outside: Outside | undefined) => {
        const next = outside && { base: before.revision, outside };
        // 同じ知らせのままなら、描き直さない
        setTold((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      };

      const began = performance.now();
      const answer = await loadRevision(before).catch(orUnreadable);
      if (!answer) return EVERY;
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
          read = troubled = waiting = undefined;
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
      const { saved, history } = doc;
      const clean = history.present === saved;
      // まだないファイルを開いていて、何も編集していなければ、できたファイルをそのまま開く
      const isNew = doc.revision === null;
      if (!clean && (isNew || !sameDesign(saved, history.present))) show({ kind: "unsaved" });
      else if (!isNew && file.model.database !== saved.database) show({ kind: "database" });
      else if (isMidway() || (!doc.undecided && isDialogOpen())) {
        waiting ??= now;
        // クリックや短い操作のたびに、知らせが出ては消えないようにする
        if (now - waiting >= EVERY) show({ kind: "waiting" });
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
        // サーバーが止まっている、起動し直されたなど。理由は、保存するときに伝える
        wait = Math.min(OFFLINE, EVERY * 2 ** ++failures);
      }
      asking = false;
      if (!stopped) again(wait);
    };
    const appear = () => {
      if (document.visibilityState !== "hidden") again(0);
    };
    const unwatch = watchHands();
    document.addEventListener("visibilitychange", appear);
    again(EVERY);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", appear);
      unwatch();
    };
  }, [latest, isBusy]);

  return told?.base === latest.current?.revision ? told?.outside : undefined;
}
