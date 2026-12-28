// 比べた結果を、画面の一覧に並べる形と、図の印にする。
import { type Message, message, paragraph, type Text } from "../../i18n/message.ts";
import { compare, itemsOf, type Model, type Item as ModelItem } from "../model.ts";
import type { Difference, Note } from "./diff.ts";
import { type Item, isHistory, type Report } from "./evaluate.ts";
import type { RenameCandidate } from "./renames.ts";
import { pairOf } from "./report.ts";

export type Row =
  | { type: "head"; key: string; title: Text; name?: string; count: number }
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
  const section = (key: string, title: Text, items: Row[], name?: string) => {
    if (items.length === 0) return;
    rows.push({ type: "head", key, title, count: items.length, ...(name === undefined ? {} : { name }) });
    // 1 件ずつ push する。何万件もあると、引数に広げられない
    for (const row of items) rows.push(row);
  };
  section("head:model", message("heading.model"), groups.get(undefined) ?? []);
  const names = [...groups.keys()].filter((n) => n !== undefined).sort(compare);
  for (const name of names) section(`head:table:${name}`, name, groups.get(name) ?? [], name);
  section("head:notes", message("heading.notes"), notes);
  if (withReviewed) {
    const unused = report.unusedReviews.map((id): Row => ({ type: "unused", key: `unused:${id}`, id }));
    section("head:unused", message("heading.unused"), unused);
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
export function headline(report: Report): Text | undefined {
  const counts = countsOf(report);
  if (counts.sure > 0) return undefined;
  const ignored = Object.values(report.ignored).reduce((a, b) => a + b, 0);
  const others = [
    counts.review > 0 && message("headline.review", { count: counts.review }),
    counts.unreadable > 0 && message("headline.unreadable", { count: counts.unreadable }),
    counts.notCompared > 0 && message("headline.notCompared", { count: counts.notCompared }),
    ignored > 0 && message("headline.ignored", { count: ignored }),
    report.reviewed.length > 0 && message("headline.reviewed", { count: report.reviewed.length }),
  ].filter((x) => x !== false);
  const hidden = report.theirs.partial === true;
  if (others.length === 0 && !hidden)
    return message(isHistory(report.theirs) ? "headline.unchanged" : "headline.same");
  return paragraph(
    message(counts.review + counts.unreadable > 0 ? "headline.noSure" : "headline.noneCompared"),
    ...(others.length > 0 ? [message("headline.others", { items: others })] : []),
    ...(hidden ? [message("headline.hidden")] : []),
  );
}

/** 図のテーブルとビューに付ける印。色だけに頼らないよう、文字で示す */
export interface Mark {
  text: Message;
  /** 図を縮小したときの、枠に収まる短い書き方 */
  short: Message;
}

export function marksOf(report: Report, mine: Model): ReadonlyMap<string, Mark> {
  const items = new Map(itemsOf(mine).map((t): [string, ModelItem] => [t.name, t]));
  const pair = pairOf(report.theirs);
  const marks = new Map<string, Mark>();
  const counts = new Map<string, [sure: number, others: number]>();
  for (const d of report.differences) {
    const name = ownerOf(d);
    if (name === undefined || !items.has(name)) continue;
    const whole = d.object === "table" || d.object === "view";
    // 相手だけにあるものは、図にない。同じ名前が手元にあっても、別のもの
    if (whole && d.op === "add") continue;
    if (whole && d.op === "remove") {
      const text = message(`mark.onlyMine.${pair}`);
      const only = { text, short: pair === "history" ? text : message("mark.onlyMineShort") };
      const unreadable = { text: message("mark.unreadable"), short: message("mark.unreadableShort") };
      marks.set(name, d.certainty === "sure" ? only : unreadable);
      continue;
    }
    const [sure, others] = counts.get(name) ?? [0, 0];
    counts.set(name, d.certainty === "sure" ? [sure + 1, others] : [sure, others + 1]);
  }
  for (const [name, [sure, others]] of counts) {
    if (marks.has(name)) continue;
    const different = message("mark.different", { count: sure });
    const review = message("mark.review", { count: others });
    // 両方あるときは、確かな違いを先に見せる
    if (sure > 0)
      marks.set(name, {
        text: others > 0 ? message("mark.both", { different, review }) : different,
        short: different,
      });
    else marks.set(name, { text: review, short: message("mark.reviewShort", { count: others }) });
  }
  return marks;
}
