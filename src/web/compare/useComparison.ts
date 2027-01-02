// 比べる相手、決めた改名、確認済みの記録を持ち、モデルが変わったら比べ直す。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canAdopt, type Plan, planOf } from "../../core/compare/choose.ts";
import type { Comparison, Renames } from "../../core/compare/diff.ts";
import {
  compareWith,
  type Ignored,
  type Item,
  isHistory,
  itemsIn,
  judge,
  type Other,
  type Report,
} from "../../core/compare/evaluate.ts";
import { renamesBetween, type Same } from "../../core/compare/lineage.ts";
import { candidateKey } from "../../core/compare/listing.ts";
import { type Pairing, pairingsOf, renamesFrom } from "../../core/compare/renames.ts";
import type { Model } from "../../core/model.ts";
import { message, type Text, TextError } from "../../i18n/message.ts";
import { ApiError, loadReviews, putReview, type Reviews, type Target } from "../api.ts";
import { reasonOf } from "../text.tsx";
import { fingerprint } from "./fingerprint.ts";

/** 続けて編集している間は、比べ直さない */
const WAIT = 300;
const NOT_RECORDED: Reviews = { fileName: "", revision: null, reviewed: [] };

/** 相手と比べた結果。画面に出すのは、比べ終わったものだけ */
interface Compared {
  mine: Model;
  other: Other;
  /** 渡された相手。other の内容は、決めた組に合わせて変わることがある */
  asked: Other;
  renames: Renames;
  found: Comparison;
  reviews: Reviews;
  matched: ReadonlySet<string>;
}

export interface ComparisonState {
  report: Report | undefined;
  /** 比べるのに失敗した理由 */
  problem: Text | undefined;
  /** 編集や読み直しのあとで、まだ比べ直していない。report は前のもの */
  stale: boolean;
  /** report か problem が、今の自分と相手を比べたものか */
  settled: boolean;
  /** 選んで取り入れるための表。取り入れられない相手なら undefined */
  plan: Plan | undefined;
  pairings: readonly Pairing[];
  /** 比べるのに使った改名 */
  renames: Renames | undefined;
  /** テーブルの改名を取り入れたので、決めた組と候補を、新しい名前でも引けるようにする */
  renamed(tables: ReadonlyMap<string, string>): void;
  pair(p: Pairing): void;
  unpair(p: Pick<Pairing, "object" | "table" | "mine">): void;
  /** 改名の候補を、別のものとみなす */
  dismiss(key: string): void;
  /** 確認済みの記録を使える相手で、読めているか */
  canRecord: boolean;
  reviewProblem: Text | undefined;
  /** 確認済みにする。できたら true */
  review(item: Item): Promise<boolean>;
  /** 確認済みの記録から外す */
  forget(id: string): Promise<boolean>;
  reloadReviews(): void;
}

/**
 * baseline は、編集の記録から改名を求める、もとのモデル。
 * 相手がほかで保存されたファイルのときは、最後に保存した自分を渡す。
 * joined は、消えたあとに別のものとして現れて組になったものと、決めた組に合わせて相手の内容を変える操作。
 * 変えるのは一部の項目だけで、名前は変えない
 */
export function useComparison(
  mine: Model,
  other: Other | undefined,
  file: Target & { fileName: string },
  ignore: readonly Ignored[],
  baseline?: Model,
  joined?: { same: Same; targetFor(pairings: readonly Pairing[]): Model },
): ComparisonState {
  const { id, place, fileName } = file;
  const target = useMemo(() => ({ id, place }), [id, place]);
  const [pairings, setPairings] = useState<readonly Pairing[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [reviews, setReviews] = useState<Reviews>();
  const [reviewProblem, setReviewProblem] = useState<Text>();
  const [compared, setCompared] = useState<Compared>();
  const [failed, setFailed] = useState<{ mine: Model; asked: Other; reason: Text }>();
  const kind = other?.theirs.kind;
  const recording = kind === "database" || kind === "file" || kind === "model";

  const reloadReviews = useCallback(() => {
    loadReviews(target).then(
      (found) => {
        setReviews(found);
        setReviewProblem(undefined);
      },
      (e) => {
        setReviews(NOT_RECORDED);
        setReviewProblem(message("compare.reviewsUnread", { reason: reasonOf(e) }));
      },
    );
  }, [target]);
  useEffect(() => {
    if (recording) reloadReviews();
  }, [recording, reloadReviews]);
  const records = recording ? reviews : NOT_RECORDED;

  const last = useRef<{ mine: Model; other: Other }>(undefined);
  useEffect(() => {
    if (!other || !records) return;
    // 相手の内容は、自分の編集に合わせて変わることがある。同じ相手かどうかは、theirs で見る
    const editing = last.current?.other.theirs === other.theirs && last.current.mine !== mine;
    let stopped = false;
    const run = async () => {
      try {
        if (other.model.database !== mine.database) throw new TextError(message("compare.databaseChanged"));
        const known = baseline ? pairingsOf(renamesBetween(mine, baseline, joined?.same)) : [];
        const renames = isHistory(other.theirs)
          ? renamesBetween(mine, other.model)
          : renamesFrom([...known, ...pairings], mine, other.model);
        const against = joined ? { ...other, model: joined.targetFor(pairings) } : other;
        const found = compareWith(mine, against, renames);
        const byId = new Map(records.reviewed.map((r) => [r.id, r.fingerprint]));
        const recorded = itemsIn(found).filter((i) => byId.has(i.id));
        const same = await Promise.all(recorded.map(async (i) => (await fingerprint(i)) === byId.get(i.id)));
        if (stopped) return;
        const matched = new Set(recorded.filter((_, i) => same[i]).map((i) => i.id));
        setCompared({ mine, other: against, asked: other, renames, found, reviews: records, matched });
        setFailed(undefined);
        last.current = { mine, other };
      } catch (e) {
        if (stopped) return;
        setCompared(undefined);
        setFailed({ mine, asked: other, reason: reasonOf(e) });
      }
    };
    const timer = setTimeout(() => void run(), editing ? WAIT : 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [mine, other, baseline, joined, records, pairings]);

  const report = useMemo(() => {
    if (!compared) return undefined;
    const { reviews, asked: _, ...rest } = compared;
    const found = judge({
      ...rest,
      file: fileName,
      recorded: new Set(reviews.reviewed.map((r) => r.id)),
      reviewedFile: reviews.fileName,
      ignore,
    });
    const candidates = found.renameCandidates.filter((c) => !dismissed.has(candidateKey(c)));
    return { ...found, renameCandidates: candidates };
  }, [compared, fileName, ignore, dismissed]);

  const plan = useMemo(() => {
    if (!compared || !report || !canAdopt(compared.other.theirs)) return undefined;
    return planOf(compared.mine, compared.other, compared.renames, compared.found, report);
  }, [compared, report]);

  const renamed = useCallback((tables: ReadonlyMap<string, string>) => {
    if (tables.size === 0) return;
    const to = (table: string | undefined) => (table === undefined ? undefined : tables.get(table));
    // 元に戻したときのために、前の名前のものも残す
    setPairings((list) => [
      ...list,
      ...list.flatMap((p) => {
        const table = to(p.table);
        return table === undefined ? [] : [{ ...p, table }];
      }),
    ]);
    setDismissed((keys) => {
      const next = new Set(keys);
      for (const key of keys) {
        const [kind, object, table, ...names] = JSON.parse(key) as string[];
        const name = to(table);
        if (name !== undefined) next.add(JSON.stringify([kind, object, name, ...names]));
      }
      return next;
    });
  }, []);

  const record = useCallback(
    async (id: string, print: string | null): Promise<boolean> => {
      if (!reviews) return false;
      try {
        setReviews(await putReview(target, id, print, reviews.revision));
        setReviewProblem(undefined);
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          setReviews(await loadReviews(target).catch(() => reviews));
          setReviewProblem(message("compare.reviewsChanged"));
        } else setReviewProblem(message("compare.reviewsFailed", { reason: reasonOf(e) }));
        return false;
      }
    },
    [target, reviews],
  );

  const answer = compared ?? failed;
  return {
    report,
    problem: failed?.reason,
    stale: compared !== undefined && (compared.mine !== mine || compared.asked !== other),
    settled: answer !== undefined && answer.mine === mine && answer.asked === other,
    plan,
    pairings,
    renames: compared?.renames,
    renamed,
    pair: useCallback((p) => setPairings((list) => [...list.filter((x) => !samePair(x, p)), p]), []),
    unpair: useCallback((p) => setPairings((list) => list.filter((x) => !samePair(x, p))), []),
    dismiss: useCallback((key) => setDismissed((d) => new Set(d).add(key)), []),
    canRecord: recording && reviews !== undefined && reviews !== NOT_RECORDED,
    reviewProblem,
    review: useCallback(async (item) => record(item.id, await fingerprint(item)), [record]),
    forget: useCallback((id) => record(id, null), [record]),
    reloadReviews,
  };
}

type Which = Pick<Pairing, "object" | "table" | "mine">;
const samePair = (a: Which, b: Which): boolean =>
  a.object === b.object && a.table === b.table && a.mine === b.mine;
