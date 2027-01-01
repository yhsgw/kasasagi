// ほかで保存されたファイルとの違いを見せ、どちらを残すかを選んでもらう。自動では混ぜない。
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Ignored, Other } from "../../core/compare/evaluate.ts";
import { type Message, message } from "../../i18n/message.ts";
import { ApiError, type OpenedFile, openModel } from "../api.ts";
import { Dialog } from "../panels/fields.tsx";
import type { Seen } from "../seen.ts";
import { reasonOf, useText } from "../text.tsx";
import type { Doc, Saved } from "../useDocument.ts";
import { CompareResult } from "./CompareResult.tsx";
import { useComparison } from "./useComparison.ts";

const NOTHING_IGNORED: readonly Ignored[] = [];

export function ConflictDialog(props: {
  doc: Doc;
  saving: boolean;
  /** 読めないか、待つ間に編集したら、こちらの編集を残して false を返す */
  onReopen(): Promise<boolean>;
  /** seen は、一覧に出したもの。ファイルを読めなかったときは undefined */
  onOverwrite(seen: Seen | undefined): Promise<Saved>;
  /** どちらも失わずに、こちらの内容を別のファイルに残す */
  onSaveAs(): void;
  onClose(): void;
}) {
  const { doc } = props;
  const t = useText();
  const mine = doc.history.present;
  const { id, place } = doc;
  const [file, setFile] = useState<OpenedFile>();
  const [problem, setProblem] = useState<Message>();
  /** ファイルを読んでいるところか */
  const [reading, setReading] = useState(true);
  const [changed, setChanged] = useState(false);
  const [ignore, setIgnore] = useState(NOTHING_IGNORED);
  const load = useCallback(() => {
    setReading(true);
    openModel({ id, place }).then(
      (found) => {
        setReading(false);
        setFile(found);
        setProblem(found.revision === null ? message("conflict.gone") : undefined);
      },
      (e) => {
        setReading(false);
        setFile(undefined);
        const [issue] = e instanceof ApiError ? e.issues : [];
        const reason = reasonOf(e);
        setProblem(
          issue
            ? message("conflict.unreadableAt", { reason, path: issue.path, issue: issue.message })
            : message("conflict.unreadable", { reason }),
        );
      },
    );
  }, [id, place]);
  useEffect(load, [load]);

  const other = useMemo(
    (): Other | undefined =>
      file && file.revision !== null
        ? { model: file.model, skipped: [], theirs: { kind: "disk", database: file.model.database } }
        : undefined,
    [file],
  );
  const state = useComparison(mine, other, doc, ignore, doc.saved);
  /** 上書きするのは、違いか、違いを出せない理由を見せた版だけ。読む間と比べる間は、まだ見せていない */
  const isShown = !reading && (other === undefined || state.settled);
  const problems = [problem, state.problem].filter((x) => x !== undefined);
  return (
    <Dialog title={t("conflict.title")} onClose={props.onClose} wide>
      <p>{t(changed ? "conflict.again" : "conflict.hint", { file: doc.fileName })}</p>
      {problems.map((text) => (
        <p className="problem" role="alert" key={t.say(text)}>
          {t.say(text)}
        </p>
      ))}
      {state.report ? (
        <section className="conflict" aria-label={t("conflict.label")}>
          <CompareResult
            report={state.report}
            state={state}
            mine={mine}
            ignore={ignore}
            onIgnore={setIgnore}
          />
        </section>
      ) : (
        problems.length === 0 && <p className="hint">{t("compare.running")}</p>
      )}
      <div className="actions">
        <button
          type="button"
          disabled={props.saving}
          onClick={() => {
            setReading(true);
            void props.onReopen().then((done) => done || load());
          }}
        >
          {t("conflict.reopen")}
        </button>
        <button type="button" disabled={props.saving} onClick={props.onSaveAs}>
          {t("conflict.saveAs")}
        </button>
        <button
          type="button"
          className="danger"
          disabled={props.saving || !isShown}
          onClick={() =>
            void props.onOverwrite(file && { revision: file.revision, content: mine }).then((result) => {
              if (result !== "changed") return;
              setChanged(true);
              load();
            })
          }
        >
          {t("conflict.overwrite")}
        </button>
      </div>
    </Dialog>
  );
}
