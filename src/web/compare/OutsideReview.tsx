// 反映したほかの変更のうち、まだ確認していないものの印と一覧。印は、一覧を閉じていても付けておく。
import { useEffect, useMemo } from "react";
import { countItems } from "../../core/changes.ts";
import type { Ignored, Other } from "../../core/compare/evaluate.ts";
import { type Mark, marksOf } from "../../core/compare/listing.ts";
import type { Pairing } from "../../core/compare/renames.ts";
import type { Model } from "../../core/model.ts";
import { placeReturned, type Remaining, remainingOf, returnMoved } from "../../core/outside.ts";
import { type Message, message, type Text } from "../../i18n/message.ts";
import { useText } from "../text.tsx";
import type { Doc } from "../useDocument.ts";
import { AdoptBar } from "./AdoptBar.tsx";
import { CompareResult } from "./CompareResult.tsx";
import { useAdoption } from "./useAdoption.ts";
import { useComparison } from "./useComparison.ts";

/** 見落とさないよう、隠せるものを作らない */
const NOTHING_IGNORED: readonly Ignored[] = [];

export function OutsideReview(props: {
  doc: Doc;
  unchecked: Remaining;
  /** 一覧を開いているか。閉じている間も、選んだものは残る */
  open: boolean;
  onMarks(marks: ReadonlyMap<string, Mark> | undefined): void;
  onPick(table: string, column: string | undefined): void;
  onGo(table: string, column: string | undefined): void;
  /** 選んだ違いを、1 回の編集で戻す。断られたら、理由を返す */
  onRevert(name: Message, done: Message, change: (model: Model) => Model): Text | undefined;
  onCheck(): void;
  onClose(): void;
}) {
  const t = useText();
  const { doc, unchecked, onMarks } = props;
  const { moved, target } = unchecked;
  const { base } = unchecked.left;
  const mine = doc.history.present;
  const theirs = useMemo((): Other["theirs"] => ({ kind: "checked", database: base.database }), [base]);
  const other = useMemo(
    (): Other => ({ model: target, skipped: [], theirs, checked: base }),
    [target, theirs, base],
  );
  const { left } = unchecked;
  // 改名と決めた組があれば、組にしたものの中でも、ほかの変更と自分の編集を分ける
  const joined = useMemo(
    () => ({
      same: left.same,
      targetFor: (pairs: readonly Pairing[]) =>
        pairs.length === 0 ? target : (remainingOf(left, mine, pairs)?.target ?? target),
    }),
    [left, mine, target],
  );
  const state = useComparison(mine, other, doc, NOTHING_IGNORED, base, joined);
  const { report } = state;
  const adoption = useAdoption(state.plan, report);

  const marks = useMemo(() => report && marksOf(report, mine), [report, mine]);
  useEffect(() => onMarks(marks), [marks, onMarks]);
  useEffect(() => () => onMarks(undefined), [onMarks]);

  if (!props.open) return null;
  /** 名前まで戻してから、場所を決める */
  const revert = (name: Message, done: Message, change: (model: Model) => Model) => {
    const renames = state.plan?.renames;
    return props.onRevert(name, done, (m) =>
      placeReturned(change(m), base, mine, renames && { left, renames }),
    );
  };
  const returnPlaces = () => {
    const count = moved.length;
    props.onRevert(message("revert.placesName", { count }), message("revert.placesDone", { count }), (m) =>
      returnMoved(m, unchecked),
    );
  };
  return (
    <aside className="compare review" aria-label={t("review.title")} aria-busy={state.stale}>
      <div className="compare-head">
        <h2>{t("review.title")}</h2>
        <button type="button" aria-label={t("review.close")} onClick={props.onClose}>
          {t("common.close")}
        </button>
      </div>
      <p className="hint">{t("review.hint")}</p>
      <div className="compare-tools">
        <button type="button" onClick={props.onCheck}>
          {t("outside.check")}
        </button>
        <span className="hint">{t("review.checkHint")}</span>
      </div>
      {moved.length > 0 && (
        <div className="compare-tools">
          <span>{t("outside.moved", { what: countItems(moved.map(({ item }) => item)) })}</span>
          <button type="button" onClick={returnPlaces}>
            {t("revert.places")}
          </button>
        </div>
      )}
      {state.problem !== undefined && (
        <p className="problem" role="alert">
          {t.say(state.problem)}
        </p>
      )}
      {report ? (
        <CompareResult
          report={report}
          state={state}
          mine={mine}
          ignore={NOTHING_IGNORED}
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
                waiting={state.stale}
                onAdopt={revert}
                place={(m) => m}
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
