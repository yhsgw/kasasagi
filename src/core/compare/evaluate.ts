// 比べた結果から、出すもの、除くもの、全体の判定を決める。画面とコマンドが同じ結果になるように、ここだけで決める。
import { type Message, message } from "../../i18n/message.ts";
import type { Skipped } from "../dialects/dialect.ts";
import type { NoteCode } from "../dialects/notes.ts";
import { compare, type Database, itemsOf, type Model } from "../model.ts";
import { type Comparison, compareModels, type Difference, type Note, type Renames } from "./diff.ts";
import { fingerprintText } from "./fingerprint-text.ts";
import { type RenameCandidate, renameCandidates } from "./renames.ts";

/** 比べる相手 */
export interface Target {
  /**
   * database は DB、file は DB から書き出した定義、model は別のモデルのファイル。
   * opened と saved は、開いたときと最後に保存したときの自分。disk は、ほかで保存された同じファイル。
   * checked は、ほかの変更を反映する前の、人が最後に確認した自分。
   * leftover は、前に保存しないまま閉じた編集と比べる、今のファイル
   */
  kind: "database" | "file" | "model" | "opened" | "saved" | "disk" | "checked" | "leftover";
  database: Database;
  schema?: string;
  file?: string;
  /** file のほかに、一緒に選んだファイルの数 */
  moreFiles?: number;
  /** 権限が足りず、見えていないものがあるかもしれない */
  partial?: true;
}

export interface Other {
  model: Model;
  skipped: readonly Skipped[];
  partial?: true;
  /** partial でなくても、見えていないものがあるかもしれない種類。取り込めなかったものの記録にだけ使う */
  unsure?: readonly NoteCode[];
  theirs: Target;
  /** model が、ほかの変更を戻す相手で、人の編集を残したものなら、確認したときの内容そのまま */
  checked?: Model;
}

/** 見ないことにできる違い。definition は、画面で一時的に隠すときだけに使う */
export type Ignored = "definition" | "description" | "order";
const groupOf = (d: Difference): Ignored => (d.group === "modelOnly" ? "definition" : d.group);

/** 確認済みにできるもの */
export type Item = Difference | Note;

export interface Report {
  result: "same" | "different" | "review";
  mine: { file: string };
  theirs: Target;
  /** 確認済みのものと、見ないことにしたものを除いた違い */
  differences: Difference[];
  renameCandidates: RenameCandidate[];
  notCompared: Note[];
  /** 版の注意など、確認を求めない知らせ */
  information: Note[];
  /** 確認済みなので除いたもの */
  reviewed: Item[];
  /** 確認したあとで内容が変わったものの id */
  changed: ReadonlySet<string>;
  /** 当てはまる違いのない記録の id */
  unusedReviews: string[];
  ignored: Partial<Record<Ignored, number>>;
  moved: number;
  reviewedFile: string;
}

export const NO_RENAMES: Renames = { tables: new Map(), columns: new Map() };

/** 相手が、開いている間の自分か。改名は編集の記録から分かり、確認済みの記録は使わない */
export const isHistory = ({ kind }: Pick<Target, "kind">): boolean => kind === "opened" || kind === "saved";
/** 相手が、手元の前の内容か。checked からの改名は、ほかで行われたものなら編集の記録がなく、候補として出す */
export const isPast = (theirs: Pick<Target, "kind">): boolean =>
  isHistory(theirs) || theirs.kind === "checked";

/** 相手が、DB の定義から作ったものか */
const fromDatabase = ({ kind }: Target): boolean => kind === "database" || kind === "file";

/** 比べても意味のない相手なら、その理由 */
export function refusal(other: Other): Message | undefined {
  if (!fromDatabase(other.theirs) || itemsOf(other.model).length > 0) return undefined;
  return message("compare.nothingVisible");
}

export const compareWith = (mine: Model, other: Other, renames: Renames): Comparison =>
  compareModels(mine, other.model, {
    from: fromDatabase(other.theirs) ? "database" : "model",
    skipped: other.skipped,
    partial: other.partial ?? false,
    renames,
    history: isPast(other.theirs),
  });

/** 人に見せるもの。知らせるだけのものは含まない */
export const itemsIn = (found: Comparison): Item[] => [
  ...found.differences,
  ...found.notes.filter((n) => n.review),
];

/** 権限が足りずに見えていないものは、確認済みにできない。本当に消えたときに気づけなくなるため */
export const canReview = (item: Item): boolean => !("hidden" in item);

/** 説明の中に、つないだデータベースの名前が入るもの。環境が違うと変わるので、指紋に入れない */
const NAMES_DATABASE: readonly NoteCode[] = ["viewDefinition", "viewDatabaseName"];
const detailOf = (n: Note | undefined) =>
  n && !NAMES_DATABASE.includes(n.code) ? n.details.map(fingerprintText).join("\n") : null;

/** 確認済みの記録に入れる指紋のもと。両側の内容が変わらなければ、同じ文字列になる */
export function contentOf(item: Item): string {
  const content =
    "op" in item
      ? [item.op, item.mine ?? null, item.theirs ?? null, item.because?.code ?? null, detailOf(item.because)]
      : [item.code, detailOf(item)];
  return JSON.stringify(content, sortedKeys);
}

/** 項目の順番が違っても、同じ内容なら同じ文字列にする */
const sortedKeys = (_: string, value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => compare(a, b)))
    : value;

export interface Judging {
  mine: Model;
  file: string;
  other: Other;
  renames: Renames;
  found: Comparison;
  /** 記録にある id */
  recorded: ReadonlySet<string>;
  /** そのうち、今の内容と指紋が合うもの */
  matched: ReadonlySet<string>;
  reviewedFile: string;
  /** 見ないことにする違い */
  ignore: readonly Ignored[];
}

export function judge(j: Judging): Report {
  const { found, other, renames, recorded } = j;
  const isReviewed = (i: Item) => canReview(i) && j.matched.has(i.id);
  const items = itemsIn(found);
  const ignored: Report["ignored"] = {};
  const open = found.differences.filter((d) => {
    if (isReviewed(d)) return false;
    const group = j.ignore.find((i) => i === groupOf(d));
    if (group) ignored[group] = (ignored[group] ?? 0) + 1;
    return !group;
  });
  const openNotes = found.notes.filter((n) => n.review && !isReviewed(n));
  const sure = open.some((d) => d.certainty === "sure");
  const ids = new Set(items.map((i) => i.id));
  return {
    result: sure ? "different" : open.length + openNotes.length > 0 || other.partial ? "review" : "same",
    mine: { file: j.file },
    theirs: { ...other.theirs, ...(other.partial ? { partial: true } : {}) },
    differences: open,
    // 確認済みにしたものは、もう改名の候補にしない
    renameCandidates: isHistory(other.theirs)
      ? []
      : renameCandidates(j.mine, other.model, { ...found, differences: open }, renames),
    notCompared: openNotes,
    information: found.notes.filter((n) => !n.review),
    reviewed: items.filter(isReviewed),
    changed: new Set(items.filter((i) => recorded.has(i.id) && !isReviewed(i)).map((i) => i.id)),
    unusedReviews: [...recorded].filter((id) => !ids.has(id)),
    ignored,
    moved: found.moved,
    reviewedFile: j.reviewedFile,
  };
}
