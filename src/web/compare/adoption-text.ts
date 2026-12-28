// 取り入れる操作で出す言葉。
import type { Effect } from "../../core/compare/adopt.ts";
import type { Blocked, Refusal } from "../../core/compare/choose.ts";
import type { Difference } from "../../core/compare/diff.ts";
import type { Report } from "../../core/compare/evaluate.ts";
import { describeDifference, fieldLabel, objectLabel } from "../../core/compare/report.ts";
import { visible } from "../../core/compare/safe-text.ts";

const REFUSALS: Record<Refusal, string> = {
  hidden:
    "DB の利用者の権限が足りず、見えていないだけかもしれないので、取り入れられません。取り入れると、DB にあるものがモデルから消えるおそれがあります。",
  unreadable: "相手から読めず、比べられないので、取り入れられません。",
  undecided: "改名として扱うかどうかを決めると、取り入れられます。",
  reviewed: "確認済みなので、取り入れられません。確認済みを取り消すと、選べます。",
  unlisted: "一覧に出していないので、取り入れられません。",
  taken: "同じ名前を、モデルに残るほかのものが使っているので、取り入れられません。",
  inUse: "モデルに残るほかのものが使っているので、取り入れられません。",
};
const CAUSES: Record<Refusal, string> = {
  hidden: "見えていないだけかもしれない",
  unreadable: "相手から読めない",
  undecided: "改名かどうかが決まっていない",
  reviewed: "確認済みになっている",
  unlisted: "一覧に出ていない",
  taken: "ほかのものと名前が重なる",
  inUse: "モデルに残るほかのものに使われている",
};

const titleOf = (d: Difference, report: Report): string => {
  const { place, what } = describeDifference(d, report);
  return `「${visible(place)} ${what}」`;
};

export const describeRefusal = ({ reason, because }: Blocked, report: Report): string =>
  because
    ? `一緒に取り入れる ${titleOf(because, report)} が${CAUSES[reason]}ので、取り入れられません。`
    : REFUSALS[reason];

/** 操作のあとに出す知らせ */
export interface Message {
  text: string;
  /** 取り入れられないという知らせなら、その理由。note は、図にできない定義 */
  refusal?: Blocked | "note";
}
/** その理由を、もう知らせに出しているか */
export function isShown({ refusal }: Message, wanted: Blocked | "note"): boolean {
  if (refusal === undefined || refusal === "note" || wanted === "note") return refusal === wanted;
  return refusal.reason === wanted.reason && refusal.because?.id === wanted.because?.id;
}

const SHOWN = 3;
/** 一緒に選ばれたか、外れたもの。なければ空 */
export function describeChosen(others: readonly Difference[], on: boolean, report: Report): string {
  if (others.length === 0) return "";
  const names = others.slice(0, SHOWN).map((d) => titleOf(d, report));
  const more = others.length > SHOWN ? "など" : "";
  const gone = on ? others.filter((d) => d.op === "remove").length : 0;
  return (
    `ほかに ${others.length} 件も、一緒に${on ? "選び" : "外し"}ました: ${names.join("、")}${more}` +
    (gone > 0 ? `(モデルから消えるもの ${gone} 件を含む)` : "")
  );
}

export const EFFECTS: Record<Effect["kind"], string> = {
  removed: "モデルから消えるもの",
  dropped: "ビューの種類が変わるので、外れる指定",
  detached: "型ドメインから外れるカラム",
  domain: "型が変わる型ドメイン(使っているカラムが、すべて同じ型に変わるため)",
  cardinality: "多重度の上限が変わるリレーション(ユニーク制約に合わせるため)",
  query: "SELECT 文を DB のものに置き換えるビュー(書いたときのコメントと改行は残りません)",
  columnsOnly: "カラムの一覧だけを変え、SELECT 文はモデルのまま残すビュー",
  queryOnly: "SELECT 文だけを変え、カラムの一覧はモデルのまま残すビュー",
  filled: "インデックスなどに要るので、カラムの一覧も入れるビュー",
  impact: "SELECT 文に、なくなる名前か古い名前が残るビュー(書き換えません)",
};

export function describeEffect({ kind, name, detail, difference }: Effect): string {
  const what = difference ? `${objectLabel(difference.object)} ` : "";
  const more = detail === undefined ? "" : `: ${kind === "dropped" ? fieldLabel(detail) : visible(detail)}`;
  return `${what}${visible(name)}${more}`;
}
