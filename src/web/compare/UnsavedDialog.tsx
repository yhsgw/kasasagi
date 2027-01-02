// 前に保存しないまま閉じた編集が残っているときに、今のファイルとの違いを見せ、戻すか、捨てるかを選んでもらう。
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Ignored, Other } from "../../core/compare/evaluate.ts";
import { visible } from "../../core/compare/safe-text.ts";
import { placeAdded } from "../../core/layout.ts";
import type { Model } from "../../core/model.ts";
import { reuse } from "../../core/outside.ts";
import { type Message, message, type Text } from "../../i18n/message.ts";
import { ApiError, dropUnsaved, type KeptEdits, type Leftover, readUnsaved } from "../api.ts";
import { DiscardDialog } from "../panels/DiscardDialog.tsx";
import { Dialog } from "../panels/fields.tsx";
import { reasonOf, useText } from "../text.tsx";
import type { Doc } from "../useDocument.ts";
import { CompareResult } from "./CompareResult.tsx";
import { useComparison } from "./useComparison.ts";

type Readable = Exclude<KeptEdits, { problem: unknown }>;
const NOTHING_IGNORED: readonly Ignored[] = [];

export function UnsavedDialog(props: {
  doc: Doc;
  /** 新しい順 */
  edits: readonly Leftover[];
  /** 図に出す。できなければ、理由を投げる */
  onRestore(edit: string, kept: Readable): Promise<void>;
  /** 戻さずに終わった */
  onDone(): void;
}) {
  const { doc, edits, onDone } = props;
  const t = useText();
  const [at, setAt] = useState(0);
  const [kept, setKept] = useState<KeptEdits>();
  const [problem, setProblem] = useState<Text>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const now = edits[at];
  const { id, place, saved } = doc;

  const next = useCallback(() => {
    setKept(undefined);
    setProblem(undefined);
    setConfirming(false);
    if (at + 1 < edits.length) setAt(at + 1);
    else onDone();
  }, [at, edits.length, onDone]);

  const isNew = doc.revision === null;
  useEffect(() => {
    if (!now) return;
    let stopped = false;
    const load = async () => {
      try {
        const found = await readUnsaved({ id, place }, now.edit);
        if (stopped) return;
        // 保存した直後に止まったときなど。尋ねることがない。取り込めなかった定義の記録だけが変わるなら、尋ねる
        if (
          !("problem" in found) &&
          !found.notImported?.set &&
          !isNew &&
          reuse(saved, placeAdded(found.model)) === saved
        ) {
          await dropUnsaved({ id, place }, now.edit, found.version).catch(() => undefined);
          if (!stopped) next();
          return;
        }
        setKept(found);
      } catch (e) {
        if (stopped) return;
        // ほかのタブで、戻したか捨てた
        if (e instanceof ApiError && e.code === "moved") next();
        else setProblem(reasonOf(e));
      }
    };
    void load();
    return () => {
      stopped = true;
    };
  }, [id, place, saved, isNew, now, next]);

  /** 戻すか捨てる。だめなら、理由を出して、選び直せるようにする */
  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    work()
      .catch((e) => setProblem(reasonOf(e)))
      .finally(() => setBusy(false));
  };

  const readable = kept && !("problem" in kept) ? kept : undefined;
  const unreadable = kept && "problem" in kept ? kept.problem : undefined;
  return (
    <Dialog title={t("unsaved.title")} onClose={next} isBusy={busy} wide>
      {readable && (
        <p>{t.say(explain(doc, readable, now?.recent === true, t.dateTime(new Date(readable.editedAt))))}</p>
      )}
      {unreadable && <p>{t(unreadable === "newer" ? "unsaved.newer" : "unsaved.broken")}</p>}
      {problem !== undefined && (
        <p className="problem" role="alert">
          {t.say(problem)}
        </p>
      )}
      {readable?.notImported?.set && <p>{t("unsaved.record")}</p>}
      {readable && !isNew && <Differences key={now?.edit} doc={doc} kept={readable} />}
      {!kept && problem === undefined && <p className="hint">{t("common.reading")}</p>}
      <div className="actions">
        {kept && unreadable !== "newer" && (
          <button type="button" className="danger" disabled={busy} onClick={() => setConfirming(true)}>
            {t("unsaved.discard")}
          </button>
        )}
        <button type="button" disabled={busy} onClick={next}>
          {t("unsaved.later")}
        </button>
        {readable && now && (
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => act(() => props.onRestore(now.edit, readable))}
          >
            {t("unsaved.restore")}
          </button>
        )}
      </div>
      {confirming && kept && now && (
        <DiscardDialog
          onClose={() => setConfirming(false)}
          onDiscard={() => {
            setConfirming(false);
            act(() => dropUnsaved({ id, place }, now.edit, kept.version).then(next));
          }}
        />
      )}
    </Dialog>
  );
}

const both = (before: Message, after: Message): Message => message("common.paragraph", { before, after });

function explain(doc: Doc, kept: Readable, isRecent: boolean, time: string): Message {
  const names = { file: visible(doc.fileName), time };
  const { revision } = kept.base;
  if (doc.revision === null && revision !== null) return message("unsaved.gone", names);
  const left = message("unsaved.left", names);
  const first = isRecent ? both(left, message("unsaved.recent")) : left;
  // まだ保存していない新しいモデルには、比べるファイルがない
  if (doc.revision === null) return first;
  return both(first, message(doc.revision === revision ? "unsaved.list" : "unsaved.changed"));
}

function Differences({ doc, kept }: { doc: Doc; kept: Readable }) {
  const t = useText();
  const [ignore, setIgnore] = useState(NOTHING_IGNORED);
  const mine: Model = useMemo(() => placeAdded(kept.model), [kept]);
  const other = useMemo(
    (): Other => ({
      model: doc.saved,
      skipped: [],
      theirs: { kind: "leftover", database: doc.saved.database },
    }),
    [doc.saved],
  );
  const state = useComparison(mine, other, doc, ignore);
  if (state.problem) {
    return (
      <p className="problem" role="alert">
        {t.say(state.problem)}
      </p>
    );
  }
  if (!state.report) return <p className="hint">{t("compare.running")}</p>;
  return (
    <section className="conflict" aria-label={t("unsaved.label")}>
      <CompareResult report={state.report} state={state} mine={mine} ignore={ignore} onIgnore={setIgnore} />
    </section>
  );
}
