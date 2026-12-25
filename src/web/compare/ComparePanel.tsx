// 図の右に出す、比べた結果の欄。
import { useEffect, useMemo, useState } from "react";
import { type Ignored, type Other, refusal } from "../../core/compare/evaluate.ts";
import { type Mark, marksOf } from "../../core/compare/listing.ts";
import { describeTarget } from "../../core/compare/report.ts";
import { visible } from "../../core/compare/safe-text.ts";
import type { Model } from "../../core/model.ts";
import type { Doc } from "../useDocument.ts";
import { AdoptBar } from "./AdoptBar.tsx";
import { CompareResult, copyReport } from "./CompareResult.tsx";
import type { Source } from "./source.ts";
import { useAdoption } from "./useAdoption.ts";
import { useComparison } from "./useComparison.ts";

/** はじめは、カラムの順番だけの違いを隠す。件数は出す */
const FIRST: readonly Ignored[] = ["order"];

export function ComparePanel(props: {
  doc: Doc;
  source: Source;
  onSource(source: Source): void;
  /** 別の相手や、ファイルを選び直す */
  onChoose(kind: Source["kind"]): void;
  /** 図のテーブルに付ける印。閉じると undefined になる */
  onMarks(marks: ReadonlyMap<string, Mark> | undefined): void;
  onPick(table: string, column: string | undefined): void;
  onGo(table: string, column: string | undefined): void;
  /** 選んだ違いを、1 回の編集で取り入れる。断られたら、理由を返す */
  onAdopt(name: string, change: (model: Model) => Model): string | undefined;
  onClose(): void;
}) {
  const { doc, source, onMarks } = props;
  const mine: Model = doc.history.present;
  const past = source.kind === "opened" ? doc.opened : source.kind === "saved" ? doc.saved : undefined;
  const other = useMemo((): Other => {
    if ("other" in source) return source.other;
    const model = past as Model;
    return { model, skipped: [], theirs: { kind: source.kind, database: model.database } };
  }, [source, past]);
  const [ignore, setIgnore] = useState(FIRST);
  const state = useComparison(mine, other, doc.fileName, ignore);
  const { report } = state;
  const adoption = useAdoption(state.plan, report);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();

  const marks = useMemo(() => report && marksOf(report, mine), [report, mine]);
  useEffect(() => onMarks(marks), [marks, onMarks]);
  useEffect(() => () => onMarks(undefined), [onMarks]);
  useEffect(() => {
    if (!message || message.error) return;
    const timer = setTimeout(() => setMessage(undefined), 4000);
    return () => clearTimeout(timer);
  }, [message]);

  const reload = async (read: () => Promise<Other>) => {
    setBusy(true);
    setMessage(undefined);
    try {
      const other = await read();
      const refused = refusal(other);
      if (refused !== undefined) throw new Error(refused);
      state.reloadReviews();
      props.onSource({ kind: "database", other, readAt: new Date(), reload: read });
      setMessage({ text: "読み直しました", error: false });
    } catch (e) {
      setMessage({
        text: `読み直せませんでした。前の結果を出しています: ${(e as Error).message}`,
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };
  const target = describeTarget(other.theirs)
    .map((p) => (typeof p === "string" ? p : visible(p.code)))
    .join("");
  const reread = "reload" in source ? source.reload : undefined;
  return (
    <aside className="compare" aria-label="比べた結果" aria-busy={busy || state.stale}>
      <div className="compare-head">
        <h2>{target} と比べる</h2>
        <button
          type="button"
          aria-label="比べた結果を閉じる"
          title="比べるのをやめる"
          onClick={props.onClose}
        >
          閉じる
        </button>
      </div>
      <div className="compare-tools">
        {"readAt" in source && (
          <span className="hint">
            読んだ時刻{" "}
            <time dateTime={source.readAt.toISOString()}>{source.readAt.toLocaleTimeString("ja-JP")}</time>
          </span>
        )}
        {reread && (
          <button type="button" disabled={busy} onClick={() => void reload(reread)}>
            {busy ? "読んでいます…" : "読み直す"}
          </button>
        )}
        {source.kind === "file" && (
          <button type="button" onClick={() => props.onChoose("file")}>
            読み直す(ファイルを選ぶ)
          </button>
        )}
        <button
          type="button"
          title="一覧を、コメントなどに貼れる markdown でコピーする"
          disabled={!report || state.stale}
          onClick={() => {
            if (!report) return;
            copyReport(report).then(
              () => setMessage({ text: "コピーしました", error: false }),
              () => setMessage({ text: "コピーできませんでした", error: true }),
            );
          }}
        >
          コピー
        </button>
      </div>
      {message && (
        <p className={message.error ? "problem" : "hint"} role={message.error ? "alert" : "status"}>
          {message.text}
        </p>
      )}
      {[state.problem, state.reviewProblem].map(
        (text) =>
          text !== undefined && (
            <p className="problem" role="alert" key={text}>
              {text}
            </p>
          ),
      )}
      {report ? (
        <CompareResult
          report={report}
          state={state}
          mine={mine}
          ignore={ignore}
          onIgnore={setIgnore}
          onPick={props.onPick}
          onGo={props.onGo}
          adoption={adoption}
          footer={
            adoption &&
            ((id, focus) => (
              <AdoptBar
                howId={id}
                adoption={adoption}
                report={report}
                mine={mine}
                waiting={busy || state.stale}
                onAdopt={props.onAdopt}
                onDone={state.renamed}
                onClosed={focus}
              />
            ))
          }
          autoFocus
        />
      ) : (
        state.problem === undefined && <p className="hint">比べています…</p>
      )}
    </aside>
  );
}
