// 取り入れる操作で出す言葉。
import type { Effect } from "../../core/compare/adopt.ts";
import type { Blocked, Refusal } from "../../core/compare/choose.ts";
import type { Difference } from "../../core/compare/diff.ts";
import type { Report, Target } from "../../core/compare/evaluate.ts";
import { describeDifference, fieldLabel, objectLabel } from "../../core/compare/report.ts";
import { visible } from "../../core/compare/safe-text.ts";
import { type Key, type Message, message, type Text, type Translator } from "../../i18n/message.ts";

/** 取り入れる操作の言葉。前に確認した内容から取り入れるのは、ほかの変更を戻すことなので、「戻す」と書く */
const WORDS = {
  apply: {
    label: "apply.label",
    changed: "apply.changed",
    chosen: "apply.chosen",
    choose: "apply.choose",
    how: "apply.how",
    undecided: "apply.undecided",
    confirm: "apply.confirm",
    confirmHint: "apply.confirmHint",
    select: "apply.select",
    clear: "apply.clear",
    lockedRow: "compare.lockedRow",
  },
  revert: {
    label: "revert.label",
    changed: "revert.changed",
    chosen: "revert.chosen",
    choose: "revert.choose",
    how: "revert.how",
    undecided: "revert.undecidedCount",
    confirm: "revert.confirm",
    confirmHint: "revert.confirmHint",
    select: "revert.select",
    clear: "revert.clear",
    lockedRow: "revert.lockedRow",
  },
} as const;
export const isRevert = ({ kind }: Pick<Target, "kind">): boolean => kind === "checked";
export const wordsOf = (theirs: Pick<Target, "kind">) => WORDS[isRevert(theirs) ? "revert" : "apply"];

const titleOf = (d: Difference, report: Report): Message => {
  const { place, what } = describeDifference(d, report);
  return message("together.item", { place: visible(place), what });
};

export const describeRefusal = ({ reason, because }: Blocked, report: Report): Message => {
  // 前に確認した内容との違いで、選べない理由は、この 3 つだけ
  if (isRevert(report.theirs) && isRevertRefusal(reason))
    return because
      ? message(`revert.${reason}Because`, { what: titleOf(because, report) })
      : message(`revert.${reason}`);
  return because
    ? message(`refusal.${reason}Because`, { what: titleOf(because, report) })
    : message(`refusal.${reason}`);
};
const isRevertRefusal = (reason: Refusal) =>
  reason === "undecided" || reason === "taken" || reason === "inUse";

/** 操作のあとに出す知らせ */
export interface Reply {
  /** なければ、知らせることがない */
  text?: Text;
  /** 取り入れられないという知らせなら、その理由。note は、図にできない定義 */
  refusal?: Blocked | "note";
}
/** その理由を、もう知らせに出しているか */
export function isShown({ refusal }: Reply, wanted: Blocked | "note"): boolean {
  if (refusal === undefined || refusal === "note" || wanted === "note") return refusal === wanted;
  return refusal.reason === wanted.reason && refusal.because?.id === wanted.because?.id;
}

const SHOWN = 3;
/** 一緒に選ばれたか、外れたもの */
export function describeChosen(others: readonly Difference[], on: boolean, report: Report): Reply {
  const count = others.length;
  if (count === 0) return {};
  const items = others.slice(0, SHOWN).map((d) => titleOf(d, report));
  const key =
    count > SHOWN
      ? (["together.clearedMore", "together.selectedMore"] as const)
      : (["together.cleared", "together.selected"] as const);
  const chosen = message(key[on ? 1 : 0], { count, items });
  const gone = on ? others.filter((d) => d.op === "remove").length : 0;
  return { text: gone > 0 ? message("together.deletes", { selected: chosen, count: gone }) : chosen };
}

export const EFFECTS = {
  removed: "effect.removed",
  dropped: "effect.dropped",
  detached: "effect.detached",
  domain: "effect.domain",
  cardinality: "effect.cardinality",
  query: "effect.query",
  columnsOnly: "effect.columnsOnly",
  queryOnly: "effect.queryOnly",
  filled: "effect.filled",
  impact: "effect.impact",
} as const satisfies Record<Effect["kind"], Key>;

export function describeEffect({ kind, name, detail, difference }: Effect, t: Translator): string {
  const what = difference ? `${t.say(objectLabel(difference.object))} ` : "";
  const items = detail === undefined ? [] : typeof detail === "string" ? [detail] : detail;
  const shown = items.map((d) => (kind === "dropped" ? t.say(fieldLabel(d)) : visible(d)));
  return `${what}${visible(name)}${shown.length > 0 ? `: ${t.list(shown)}` : ""}`;
}
