// 取り込めなかった定義の記録を読み、印を付けるなど、すぐに書き換える。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeUnread, isUnread, type NotImported } from "../core/not-imported.ts";
import { message, type Text } from "../i18n/message.ts";
import { ApiError, loadRecord, putRecord, type RecordFile } from "./api.ts";
import { changeFor, recordAfter, recordWritten } from "./record-change.ts";
import { reasonOf } from "./text.tsx";
import type { Doc } from "./useDocument.ts";

type Change = Parameters<typeof putRecord>[2];

export interface RecordState {
  /** 今の版のものを読み終えたか。終わるまでは、抜けている定義があるかが分からない */
  loaded: boolean;
  /** ファイルのとおりの記録。なければ undefined */
  file: RecordFile | undefined;
  /** 保存していない取り込みと改名を当てた、今の図の一覧。なければ undefined */
  found: NotImported | undefined;
  /** 保存していない取り込みがある。その分はファイルにないので、印を付けられない */
  pending: boolean;
  /** 記録を読めない理由 */
  unread: Text | undefined;
  /** 書き換えられなかった理由 */
  problem: Text | undefined;
  busy: boolean;
  /** すぐに書き換える。できたら true */
  change(change: Change): Promise<boolean>;
  reload(): void;
}

/** enabled が false の間は、読まない */
export function useRecord(doc: Doc, enabled = true): RecordState {
  const { id, place, revision, saved } = doc;
  const present = doc.history.present;
  const target = useMemo(() => ({ id, place }), [id, place]);
  const [file, setFile] = useState<RecordFile>();
  const [failed, setFailed] = useState<Text>();
  /** 読み終えた記録に対応する、モデルの版 */
  const [loadedFor, setLoadedFor] = useState<string | null>();
  const [problem, setProblem] = useState<Text>();
  const [busy, setBusy] = useState(false);
  /** 最後に頼んだもの。遅れて届いた前の答えは使わない */
  const asked = useRef(0);
  const latest = useRef(doc);
  latest.current = doc;
  /** version は、頼んだときの、モデルの版 */
  const settle = useCallback((found: RecordFile, version: string | null) => {
    setFile(found);
    setFailed(undefined);
    setLoadedFor(version);
  }, []);

  const load = useCallback(async () => {
    const mine = ++asked.current;
    const version = latest.current.revision;
    try {
      const found = await loadRecord(target);
      if (mine === asked.current) settle(found, version);
    } catch (e) {
      if (mine !== asked.current) return;
      setFile(undefined);
      setFailed(reasonOf(e));
      setLoadedFor(version);
    }
  }, [target, settle]);
  // 保存すると、記録も変わることがある
  // biome-ignore lint/correctness/useExhaustiveDependencies: 保存したときに読み直すため
  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load, revision]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 記録を書き換えると、覚えている一覧も変わる
  const pendingChange = useMemo(() => changeFor(saved, present), [saved, present, file]);
  const after = useMemo(() => recordAfter(file?.found, pendingChange), [file, pendingChange]);
  const unread =
    failed !== undefined
      ? message("notImported.failed", { reason: failed })
      : file && after && isUnread(after)
        ? describeUnread(file.fileName, after)
        : undefined;

  const change = async (wanted: Change): Promise<boolean> => {
    if (!file) return false;
    setBusy(true);
    const mine = ++asked.current;
    try {
      const next = await putRecord(target, file.revision, wanted);
      if (mine === asked.current) {
        settle(next, revision);
        // 保存している間は、どちらの版のものかが分からない
        const { saved, history } = latest.current;
        if (latest.current.revision === revision && history.present === saved)
          recordWritten(saved, next.found);
      }
      setProblem(undefined);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setProblem(message("notImported.changed"));
        await load();
      } else {
        setProblem(message("notImported.changeFailed", { reason: reasonOf(e) }));
        if (loadedFor !== revision) await load();
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    loaded: loadedFor === revision,
    file,
    found: after && !isUnread(after) ? after : undefined,
    pending: pendingChange?.set !== undefined,
    unread,
    ...{ problem, busy, change },
    reload: useCallback(() => void load(), [load]),
  };
}
