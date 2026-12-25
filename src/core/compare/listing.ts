// 比べた結果を、画面の一覧に並べる形と、図の印にする。
import { compare, itemsOf, type Model, type Item as ModelItem } from "../model.ts";
import type { Difference, Note } from "./diff.ts";
import { type Item, isHistory, type Report } from "./evaluate.ts";
import type { RenameCandidate } from "./renames.ts";
import { sidesOf } from "./report.ts";

export type Row =
  | { type: "head"; key: string; title: string; name?: string; count: number }
  | { type: "difference"; key: string; item: Difference; reviewed: boolean }
  | { type: "candidate"; key: string; candidate: RenameCandidate }
  | { type: "note"; key: string; item: Note; reviewed: boolean }
  /** 当てはまる違いのない、確認済みの記録 */
  | { type: "unused"; key: string; id: string };

/** 違いのあるテーブルかビューの名前。モデル全体のものなら undefined */
export function ownerOf(d: Difference): string | undefined {
  if (d.object === "model" || d.object === "domain") return undefined;
  return d.table ?? d.name;
}

export const candidateKey = (c: RenameCandidate): string =>
  JSON.stringify(["rename", c.object, c.table ?? "", c.mine, c.theirs]);

/** テーブルごとにまとめ、名前の順に並べる。withReviewed なら、確認済みのものと、使っていない記録も入れる */
export function listRows(report: Report, withReviewed: boolean): Row[] {
  const groups = new Map<string | undefined, Row[]>();
  const put = (owner: string | undefined, row: Row) => {
    const rows = groups.get(owner);
    if (rows) rows.push(row);
    else groups.set(owner, [row]);
  };
  const notes: Row[] = [];
  const add = (item: Item, reviewed: boolean) => {
    if ("op" in item) put(ownerOf(item), { type: "difference", key: item.id, item, reviewed });
    else notes.push({ type: "note", key: item.id, item, reviewed });
  };
  for (const c of report.renameCandidates)
    put(c.table ?? c.mine, { type: "candidate", key: candidateKey(c), candidate: c });
  for (const d of [...report.differences, ...report.notCompared]) add(d, false);
  if (withReviewed) for (const d of report.reviewed) add(d, true);

  const rows: Row[] = [];
  const section = (key: string, title: string, items: Row[], name?: string) => {
    if (items.length === 0) return;
    rows.push({ type: "head", key, title, count: items.length, ...(name === undefined ? {} : { name }) });
    // 1 件ずつ push する。何万件もあると、引数に広げられない
    for (const row of items) rows.push(row);
  };
  section("head:model", "モデル全体", groups.get(undefined) ?? []);
  const names = [...groups.keys()].filter((n) => n !== undefined).sort(compare);
  for (const name of names) section(`head:table:${name}`, name, groups.get(name) ?? [], name);
  section("head:notes", "比べていないもの(図にできない定義)", notes);
  if (withReviewed) {
    const unused = report.unusedReviews.map((id): Row => ({ type: "unused", key: `unused:${id}`, id }));
    section("head:unused", "使っていない確認済みの記録", unused);
  }
  return rows;
}

export interface Counts {
  sure: number;
  candidates: number;
  review: number;
  unreadable: number;
  notCompared: number;
}

export function countsOf(report: Report): Counts {
  const of = (certainty: Difference["certainty"]) =>
    report.differences.filter((d) => d.certainty === certainty).length;
  return {
    sure: of("sure"),
    candidates: report.renameCandidates.length,
    review: of("review"),
    unreadable: of("unreadable"),
    notCompared: report.notCompared.length,
  };
}

/** 確かな違いがないときに、一覧の上に書く文。確かめきれていないことがあれば、「違いはありません」とは書かない */
export function headline(report: Report): string | undefined {
  const counts = countsOf(report);
  if (counts.sure > 0) return undefined;
  const ignored = Object.values(report.ignored).reduce((a, b) => a + b, 0);
  const others = [
    counts.review > 0 && `要確認が ${counts.review} 件`,
    counts.unreadable > 0 && `比べられないものが ${counts.unreadable} 件`,
    counts.notCompared > 0 && `比べていないものが ${counts.notCompared} 件`,
    ignored > 0 && `表示していない違いが ${ignored} 件`,
    report.reviewed.length > 0 && `確認済みのものが ${report.reviewed.length} 件`,
  ].filter((x) => x !== false);
  const hidden = report.theirs.partial === true;
  if (others.length === 0 && !hidden)
    return isHistory(report.theirs) ? "変えたところはありません。" : "違いはありません。";
  return [
    counts.review + counts.unreadable > 0 ? "確かな違いはありません。" : "比べたところに違いはありません。",
    others.length > 0 ? `ほかに、${others.join("、")}あります。` : "",
    hidden ? "見えていないものがあるかもしれません。" : "",
  ].join("");
}

/** 図のテーブルとビューに付ける印。色だけに頼らないよう、文字で示す */
export interface Mark {
  text: string;
  /** 図を縮小したときの、枠に収まる短い書き方 */
  short: string;
}

export function marksOf(report: Report, mine: Model): ReadonlyMap<string, Mark> {
  const items = new Map(itemsOf(mine).map((t): [string, ModelItem] => [t.name, t]));
  const [side] = sidesOf(report.theirs);
  const marks = new Map<string, Mark>();
  const counts = new Map<string, [sure: number, others: number]>();
  for (const d of report.differences) {
    const name = ownerOf(d);
    if (name === undefined || !items.has(name)) continue;
    const whole = d.object === "table" || d.object === "view";
    // 相手だけにあるものは、図にない。同じ名前が手元にあっても、別のもの
    if (whole && d.op === "add") continue;
    if (whole && d.op === "remove") {
      const only = isHistory(report.theirs)
        ? { text: "追加", short: "追加" }
        : { text: `${side}だけ`, short: "片方" };
      marks.set(name, d.certainty === "sure" ? only : { text: "比べられない", short: "不明" });
      continue;
    }
    const [sure, others] = counts.get(name) ?? [0, 0];
    counts.set(name, d.certainty === "sure" ? [sure + 1, others] : [sure, others + 1]);
  }
  for (const [name, [sure, others]] of counts) {
    if (marks.has(name)) continue;
    const texts = [sure > 0 && `違い ${sure}`, others > 0 && `要確認 ${others}`].filter((x) => x !== false);
    // 両方あるときは、確かな違いを先に見せる
    marks.set(name, { text: texts.join("、"), short: sure > 0 ? `違い ${sure}` : `確認 ${others}` });
  }
  return marks;
}
