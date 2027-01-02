// 図の右に出す、比べた結果の欄。
import { useEffect, useMemo, useState } from "react";
import type { Plan } from "../../core/compare/choose.ts";
import { type Ignored, type Other, refusal } from "../../core/compare/evaluate.ts";
import { type Mark, marksOf, ownerOf } from "../../core/compare/listing.ts";
import { describeTarget } from "../../core/compare/report.ts";
import { visible } from "../../core/compare/safe-text.ts";
import type { Model } from "../../core/model.ts";
import { isUnread } from "../../core/not-imported.ts";
import { isFromDatabase } from "../../core/not-imported-fit.ts";
import { type Message, message as say, type Text, TextError } from "../../i18n/message.ts";
import { recordAdoption } from "../record-change.ts";
import { Rich, reasonOf, useText } from "../text.tsx";
import type { Doc, Taken } from "../useDocument.ts";
import { useRecord } from "../useRecord.ts";
import { AdoptBar } from "./AdoptBar.tsx";
import { CompareResult, copyReport } from "./CompareResult.tsx";
import { RecordFit } from "./RecordFit.tsx";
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
  onAdopt(name: Message, done: Message, change: (model: Model) => Model, taken?: Taken): Text | undefined;
  onClose(): void;
  /** 確認していないほかの変更の一覧を、代わりに出している。読んだ内容と選んだものは残す */
  hidden: boolean;
}) {
  const t = useText();
  const { doc, source, onMarks } = props;
  const mine: Model = doc.history.present;
  const past = source.kind === "opened" ? doc.opened : source.kind === "saved" ? doc.saved : undefined;
  const other = useMemo((): Other => {
    if ("other" in source) return source.other;
    const model = past as Model;
    return { model, skipped: [], theirs: { kind: source.kind, database: model.database } };
  }, [source, past]);
  const [ignore, setIgnore] = useState(FIRST);
  const state = useComparison(mine, other, doc, ignore);
  const { report } = state;
  const isDatabase = isFromDatabase(other);
  const record = useRecord(doc, isDatabase);
  const adoption = useAdoption(state.plan, report);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: Message; error: boolean }>();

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
      if (refused !== undefined) throw new TextError(refused);
      state.reloadReviews();
      record.reload();
      props.onSource({ kind: "database", other, readAt: new Date(), reload: read });
      setMessage({ text: say("compare.reloaded"), error: false });
    } catch (e) {
      setMessage({
        text: say("compare.reloadFailed", { reason: reasonOf(e) }),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };
  const target = visible(t.say(describeTarget(other.theirs)));
  const reread = "reload" in source ? source.reload : undefined;
  return (
    <aside
      className="compare"
      aria-label={t("compare.result")}
      aria-busy={busy || state.stale}
      hidden={props.hidden}
    >
      <div className="compare-head">
        <h2>{t("compare.title", { target })}</h2>
        <button
          type="button"
          aria-label={t("compare.closeResult")}
          title={t("compare.stop")}
          onClick={props.onClose}
        >
          {t("common.close")}
        </button>
      </div>
      <div className="compare-tools">
        {"readAt" in source && (
          <span className="hint">
            <Rich
              text="compare.readAt"
              time={<time dateTime={source.readAt.toISOString()}>{t.time(source.readAt)}</time>}
            />
          </span>
        )}
        {reread && (
          <button type="button" disabled={busy} onClick={() => void reload(reread)}>
            {t(busy ? "common.reading" : "compare.reload")}
          </button>
        )}
        {source.kind === "file" && (
          <button type="button" onClick={() => props.onChoose("file")}>
            {t("compare.reloadFile")}
          </button>
        )}
        <button
          type="button"
          title={t("compare.copyHint")}
          disabled={!report || state.stale}
          onClick={() => {
            if (!report) return;
            copyReport(report, t.language).then(
              () => setMessage({ text: say("common.copied"), error: false }),
              () => setMessage({ text: say("compare.copyFailed"), error: true }),
            );
          }}
        >
          {t("common.copy")}
        </button>
      </div>
      {message && (
        <p className={message.error ? "problem" : "hint"} role={message.error ? "alert" : "status"}>
          {t.say(message.text)}
        </p>
      )}
      {[state.problem, state.reviewProblem].map(
        (text) =>
          text !== undefined && (
            <p className="problem" role="alert" key={t.say(text)}>
              {t.say(text)}
            </p>
          ),
      )}
      {isDatabase && report && state.renames && (
        <RecordFit
          record={record}
          mine={mine}
          other={other}
          renames={state.renames}
          unsaved={mine !== doc.saved || doc.revision === null}
          waiting={busy || !state.settled}
        />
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
                waiting={busy || state.stale || (isDatabase && !record.loaded)}
                onAdopt={(name, done, change, adopted) =>
                  props.onAdopt(name, done, change, (step) => {
                    const { tables, owners } = ownersAfter(adopted);
                    // 保存していない改名は recordAdoption が当てるので、ファイルのとおりのものを渡す
                    const file = record.file?.found;
                    const found = file && !isUnread(file) ? file : undefined;
                    recordAdoption({ ...step, found }, other, tables, owners);
                  })
                }
                onDone={state.renamed}
                onClosed={focus}
              />
            ))
          }
          autoFocus
        />
      ) : (
        state.problem === undefined && <p className="hint">{t("compare.running")}</p>
      )}
    </aside>
  );
}

/** 取り入れた違いのあるテーブルとビューの、取り入れたあとの名前と、そのときの改名の組 */
function ownersAfter({ plan, ids }: { plan: Plan; ids: ReadonlySet<string> }) {
  const tables = new Map(plan.renames.tables);
  const after = new Map<string, string>();
  const chosen = [...ids].flatMap((id) => plan.differences.get(id) ?? []);
  for (const d of chosen) {
    if (d.op !== "rename" || (d.object !== "table" && d.object !== "view")) continue;
    after.set(d.name, String(d.theirs));
    tables.delete(d.name);
  }
  const owners = chosen.flatMap((d) => {
    const owner = ownerOf(d);
    return owner === undefined ? [] : [after.get(owner) ?? owner];
  });
  return { tables, owners: new Set(owners) };
}
