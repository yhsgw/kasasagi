// ほかで保存されたファイルとの違いを見せ、どちらを残すかを選んでもらう。自動では混ぜない。
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Ignored, Other } from "../../core/compare/evaluate.ts";
import { ApiError, type OpenedFile, openModel } from "../api.ts";
import { Dialog } from "../panels/fields.tsx";
import type { Doc, Saved } from "../useDocument.ts";
import { CompareResult } from "./CompareResult.tsx";
import { useComparison } from "./useComparison.ts";

const NOTHING_IGNORED: readonly Ignored[] = [];

export function ConflictDialog(props: {
  doc: Doc;
  saving: boolean;
  onReopen(): void;
  /** seen は、一覧に出したファイルの版。読めなかったときは undefined */
  onOverwrite(seen: string | null | undefined): Promise<Saved>;
  /** どちらも失わずに、こちらの内容を別のファイルに残す */
  onSaveAs(): void;
  onClose(): void;
}) {
  const { doc } = props;
  const mine = doc.history.present;
  const { id, place } = doc;
  const [file, setFile] = useState<OpenedFile>();
  const [problem, setProblem] = useState<string>();
  const [changed, setChanged] = useState(false);
  const [ignore, setIgnore] = useState(NOTHING_IGNORED);
  const load = useCallback(() => {
    openModel({ id, place }).then(
      (found) => {
        setFile(found);
        setProblem(found.revision === null ? "ファイルがなくなっています" : undefined);
      },
      (e: ApiError) => {
        setFile(undefined);
        const [issue] = e instanceof ApiError ? e.issues : [];
        setProblem(
          `ほかで保存された内容を読めないので、違いを出せません: ${e.message}${issue ? `(${issue.path}: ${issue.message})` : ""}`,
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
  const problems = [problem, state.problem].filter((x) => x !== undefined);
  return (
    <Dialog title="ファイルが他で変更されています" onClose={props.onClose} wide>
      <p>
        開いたあとに、{doc.fileName} が別のところで変更されました。まだ上書きしていません。
        {changed && "一覧を出したあとにも変更されたので、読み直しました。もう一度確かめてください。"}
      </p>
      {problems.map((text) => (
        <p className="problem" role="alert" key={text}>
          {text}
        </p>
      ))}
      {state.report ? (
        <section className="conflict" aria-label="こちらの編集と、ほかで保存された内容の違い">
          <CompareResult
            report={state.report}
            state={state}
            mine={mine}
            ignore={ignore}
            onIgnore={setIgnore}
          />
        </section>
      ) : (
        problems.length === 0 && <p className="hint">比べています…</p>
      )}
      <div className="actions">
        <button type="button" onClick={props.onReopen}>
          こちらの編集を捨てて、読み込み直す
        </button>
        <button type="button" disabled={props.saving} onClick={props.onSaveAs}>
          こちらの内容を別名で保存する…
        </button>
        <button
          type="button"
          className="danger"
          disabled={props.saving || (!file && problem === undefined)}
          onClick={() =>
            void props.onOverwrite(file?.revision).then((result) => {
              if (result !== "changed") return;
              setChanged(true);
              load();
            })
          }
        >
          こちらの内容で上書きする
        </button>
      </div>
    </Dialog>
  );
}
